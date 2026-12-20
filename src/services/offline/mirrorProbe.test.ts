import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyProbeHttpStatus,
  isRetryableMirrorError,
  pickNextWorkingMirror,
  probeOfflineServerAvailability,
  type MirrorProbeDeps,
  type OfflineDownloadServer,
} from './mirrorProbe';
import { parseHlsQualitiesFromManifest } from '../offlineDownloads';

function makeServer(overrides: Partial<OfflineDownloadServer>): OfflineDownloadServer {
  return {
    id: overrides.id || 'srv-1',
    label: overrides.label || 'Mirror 1',
    streamUrl: overrides.streamUrl || 'https://cdn.example.com/video.mp4',
    isHls: overrides.isHls ?? false,
    status: overrides.status || 'checking',
    options: overrides.options || [],
    ...overrides,
  };
}

test('classifyProbeHttpStatus classifies 403/401/429 as blocked and 404/5xx as error', () => {
  assert.deepEqual(classifyProbeHttpStatus(403), { status: 'blocked', reason: 'Blocked (403)' });
  assert.deepEqual(classifyProbeHttpStatus(401), { status: 'blocked', reason: 'Blocked (401)' });
  assert.deepEqual(classifyProbeHttpStatus(429), { status: 'blocked', reason: 'Rate limited (429)' });
  assert.deepEqual(classifyProbeHttpStatus(404), { status: 'error', reason: 'Expired (404)' });
  assert.deepEqual(classifyProbeHttpStatus(502), { status: 'error', reason: 'Server error (502)' });
});

test('isRetryableMirrorError retries mirror/network failures but never quota or user aborts', () => {
  assert.equal(isRetryableMirrorError(new Error('This server blocked offline downloads (403).')), true);
  assert.equal(isRetryableMirrorError(new Error('Failed to fetch')), true);
  assert.equal(isRetryableMirrorError(new Error('Server returned a web page or JSON error')), true);
  assert.equal(isRetryableMirrorError(new Error('Not enough device storage space.')), false);
  assert.equal(isRetryableMirrorError(new Error('QuotaExceededError')), false);
  assert.equal(isRetryableMirrorError(new DOMException('Cancelled', 'AbortError')), false);
});

test('pickNextWorkingMirror skips excluded/blocked servers and prefers lowest latency', () => {
  const servers: OfflineDownloadServer[] = [
    makeServer({ id: 'a', status: 'blocked', latencyMs: 50 }),
    makeServer({ id: 'b', status: 'ready', latencyMs: 320 }),
    makeServer({ id: 'c', status: 'ready', latencyMs: 110 }),
    makeServer({ id: 'd', status: 'error', latencyMs: 10 }),
  ];

  assert.equal(pickNextWorkingMirror(servers, new Set(['a']))?.id, 'c');
  assert.equal(pickNextWorkingMirror(servers, new Set(['a', 'c']))?.id, 'b');
  assert.equal(pickNextWorkingMirror(servers, new Set(['a', 'b', 'c'])), null);
});

test('probeOfflineServerAvailability handles MP4 HEAD ok, 403 blocked, Range fallback, and HTML rejection', async () => {
  // 1. HEAD 200 OK
  const depsHeadOk: MirrorProbeDeps = {
    fetchWithFallback: async (_url, init) => {
      assert.equal(init?.method, 'HEAD');
      return {
        resolvedUrl: _url,
        response: new Response(null, {
          status: 200,
          headers: {
            'content-type': 'video/mp4',
            'content-length': '52428800',
            'accept-ranges': 'bytes',
          },
        }),
      };
    },
    parseHlsQualities: parseHlsQualitiesFromManifest,
  };
  const r1 = await probeOfflineServerAvailability(makeServer({ qualityHint: '720p' }), depsHeadOk);
  assert.equal(r1.status, 'ready');
  assert.equal(r1.supportsRange, true);
  assert.equal(r1.contentLength, 52428800);
  assert.equal(r1.options[0]?.estimatedBytes, 52428800);

  // 2. HEAD 403 Blocked
  const deps403: MirrorProbeDeps = {
    fetchWithFallback: async (_url) => ({
      resolvedUrl: _url,
      response: new Response(null, { status: 403 }),
    }),
    parseHlsQualities: parseHlsQualitiesFromManifest,
  };
  const r2 = await probeOfflineServerAvailability(makeServer({}), deps403);
  assert.equal(r2.status, 'blocked');
  assert.equal(r2.statusCode, 403);
  assert.equal(r2.reason, 'Blocked (403)');

  // 3. HEAD 405 -> falls back to Range GET 206
  const seenMethods: string[] = [];
  const depsRangeFallback: MirrorProbeDeps = {
    fetchWithFallback: async (_url, init) => {
      seenMethods.push(init?.method || 'GET');
      if (init?.method === 'HEAD') {
        return { resolvedUrl: _url, response: new Response(null, { status: 405 }) };
      }
      assert.equal((init?.headers as Record<string, string>)?.Range, 'bytes=0-1');
      return {
        resolvedUrl: _url,
        response: new Response(new Uint8Array([0, 0]), {
          status: 206,
          headers: {
            'content-type': 'video/mp4',
            'content-range': 'bytes 0-1/104857600',
          },
        }),
      };
    },
    parseHlsQualities: parseHlsQualitiesFromManifest,
  };
  const r3 = await probeOfflineServerAvailability(makeServer({}), depsRangeFallback);
  assert.deepEqual(seenMethods, ['HEAD', 'GET']);
  assert.equal(r3.status, 'ready');
  assert.equal(r3.supportsRange, true);
  assert.equal(r3.contentLength, 104857600);

  // 4. CORS / TypeError -> error badge
  const depsCors: MirrorProbeDeps = {
    fetchWithFallback: async () => {
      throw new TypeError('Failed to fetch');
    },
    parseHlsQualities: parseHlsQualitiesFromManifest,
  };
  const r4 = await probeOfflineServerAvailability(makeServer({}), depsCors);
  assert.equal(r4.status, 'error');
  assert.equal(r4.reason, 'CORS or proxy error');
});

test('probeOfflineServerAvailability validates HLS manifests and extracts qualities', async () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080',
    '1080.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720',
    '720.m3u8',
  ].join('\n');

  const depsOk: MirrorProbeDeps = {
    fetchWithFallback: async (url) => ({
      resolvedUrl: url,
      response: new Response(master, {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      }),
    }),
    parseHlsQualities: parseHlsQualitiesFromManifest,
  };
  const res = await probeOfflineServerAvailability(
    makeServer({ isHls: true, streamUrl: 'https://cdn.example.com/master.m3u8', label: 'HLS Mirror' }),
    depsOk,
    { durationSeconds: 1200 }
  );
  assert.equal(res.status, 'ready');
  assert.deepEqual(
    res.options.map((o) => o.label),
    ['1080p', '720p']
  );

  // Disguised HTML error page on HLS URL MUST be blocked
  const depsHtml: MirrorProbeDeps = {
    fetchWithFallback: async (url) => ({
      resolvedUrl: url,
      response: new Response('<html>403 Forbidden</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    }),
    parseHlsQualities: parseHlsQualitiesFromManifest,
  };
  const htmlRes = await probeOfflineServerAvailability(
    makeServer({ isHls: true, streamUrl: 'https://cdn.example.com/bad.m3u8' }),
    depsHtml
  );
  assert.equal(htmlRes.status, 'blocked');
});
