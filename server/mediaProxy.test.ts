import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleMediaProxyRequest,
  inferRefererPresetFromUrl,
  isAllowedMediaContentType,
  isSafeMediaProxyUrl,
  looksLikeHtmlOrJsonErrorPayload,
  normalizeRefererPreset,
  rewriteHlsPlaylistUrls,
  sanitizeDownloadFilename,
  stripDisguisedImageWrapper,
} from './mediaProxy.ts';

test('isSafeMediaProxyUrl allows public HTTPS video URLs and rejects private/loopback/non-HTTPS targets', () => {
  assert.equal(isSafeMediaProxyUrl('https://cdn.example.com/anime/ep1.mp4'), true);
  assert.equal(isSafeMediaProxyUrl('https://archive.org/download/sample/video.mp4'), true);

  assert.equal(isSafeMediaProxyUrl('http://cdn.example.com/ep1.mp4'), false);
  assert.equal(isSafeMediaProxyUrl('file:///etc/passwd'), false);
  assert.equal(isSafeMediaProxyUrl('https://localhost/video.mp4'), false);
  assert.equal(isSafeMediaProxyUrl('https://127.0.0.1/video.mp4'), false);
  assert.equal(isSafeMediaProxyUrl('https://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafeMediaProxyUrl('https://10.0.0.5/video.mp4'), false);
  assert.equal(isSafeMediaProxyUrl('https://172.16.0.10/video.mp4'), false);
  assert.equal(isSafeMediaProxyUrl('https://192.168.1.20/video.mp4'), false);
  assert.equal(isSafeMediaProxyUrl('https://[::1]/video.mp4'), false);
  assert.equal(isSafeMediaProxyUrl('https://[fe80::1]/video.mp4'), false);
  assert.equal(isSafeMediaProxyUrl('https://user:pass@cdn.example.com/ep1.mp4'), false);
});

test('isAllowedMediaContentType blocks HTML error pages and permits video/HLS types and disguised segments', () => {
  assert.equal(isAllowedMediaContentType('video/mp4', 'https://cdn.example.com/a.mp4'), true);
  assert.equal(isAllowedMediaContentType('application/mp4', 'https://cdn.example.com/stream'), true);
  assert.equal(isAllowedMediaContentType('application/vnd.apple.mpegurl', 'https://cdn.example.com/master.m3u8'), true);
  assert.equal(isAllowedMediaContentType('application/octet-stream', 'https://cdn.example.com/seg0.ts'), true);
  assert.equal(isAllowedMediaContentType('image/png', 'https://cdn.example.com/seg-1.png', 'vidrock'), true);
  assert.equal(isAllowedMediaContentType('image/jpeg', 'https://cdn.example.com/seg1.ts.jpg', 'zokoanime'), true);
  assert.equal(isAllowedMediaContentType('image/png', 'https://cdn.example.com/poster.png', ''), false);
  assert.equal(isAllowedMediaContentType('text/html; charset=utf-8', 'https://cdn.example.com/a.mp4'), false);
  assert.equal(isAllowedMediaContentType(null, 'https://cdn.example.com/a.mp4'), true);
  assert.equal(isAllowedMediaContentType(null, 'https://cdn.example.com/page'), false);
});

test('normalizeRefererPreset enforces allowlist and rejects arbitrary URLs', () => {
  assert.equal(normalizeRefererPreset('VidRock'), 'vidrock');
  assert.equal(normalizeRefererPreset('zokoanime'), 'zokoanime');
  assert.equal(normalizeRefererPreset('mp4upload'), 'mp4upload');
  assert.equal(normalizeRefererPreset('https://evil.example/'), '');
  assert.equal(normalizeRefererPreset('unknown'), '');
});

test('sanitizeDownloadFilename strips control chars, quotes, and path separators', () => {
  assert.equal(
    sanitizeDownloadFilename('Fight Club\r\n"../evil:name?.mp4'),
    'Fight Club .. evil name .mp4'
  );
  assert.equal(sanitizeDownloadFilename('Breaking Bad S01E01'), 'Breaking Bad S01E01.mp4');
  assert.equal(sanitizeDownloadFilename(''), 'DIYNOSK-Video.mp4');
});

test('stripDisguisedImageWrapper detects PNG header prepended before 188-byte MPEG-TS packets', () => {
  const payload = new Uint8Array(64 + 188 * 3);
  // Fake PNG magic bytes
  payload.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // 0x47 sync bytes every 188 bytes starting at offset 64
  payload[64] = 0x47;
  payload[64 + 188] = 0x47;
  payload[64 + 376] = 0x47;

  const stripped = stripDisguisedImageWrapper(payload);
  assert.equal(stripped.isMpegTs, true);
  assert.equal(stripped.data.byteLength, 188 * 3);
  assert.equal(stripped.data[0], 0x47);

  const nonTs = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  assert.equal(stripDisguisedImageWrapper(nonTs).isMpegTs, false);
});

test('rewriteHlsPlaylistUrls rewrites relative segment, audio track, and key URIs through proxy safely', () => {
  const manifest = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Japanese",URI="aud/jp/index.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,AUDIO="aud"',
    '720/index.m3u8',
    '#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example.com/k.key"',
    'seg-1.ts.jpg',
    'http://insecure.example.com/bad.ts',
  ].join('\n');

  const rewritten = rewriteHlsPlaylistUrls(manifest, 'https://cdn.example.com/hls/master.m3u8', 'zokoanime');
  assert.ok(rewritten.includes('URI="/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Faud%2Fjp%2Findex.m3u8&ref=zokoanime"'));
  assert.ok(rewritten.includes('/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fhls%2F720%2Findex.m3u8&ref=zokoanime'));
  assert.ok(rewritten.includes('URI="/api/media/proxy?url=https%3A%2F%2Fkeys.example.com%2Fk.key&ref=zokoanime"'));
  assert.ok(rewritten.includes('/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fseg-1.ts.jpg&ref=zokoanime'));
  assert.ok(!rewritten.includes('/api/media/proxy?url=http%3A%2F%2Finsecure.example.com'));
});

test('inferRefererPresetFromUrl matches known video hosts and leaves unknown hosts blank', () => {
  assert.equal(inferRefererPresetFromUrl('https://cdn.vidrock.net/hls/1/master.m3u8'), 'vidrock');
  assert.equal(inferRefererPresetFromUrl('https://s3.mp4upload.com/d/abc/video.mp4'), 'mp4upload');
  assert.equal(inferRefererPresetFromUrl('https://node.zokoanime.video/ep1.m3u8'), 'zokoanime');
  assert.equal(inferRefererPresetFromUrl('https://example.org/file.mp4'), '');
});

test('looksLikeHtmlOrJsonErrorPayload detects HTML, XML, and JSON errors while allowing MP4 bytes', () => {
  const enc = new TextEncoder();
  assert.equal(looksLikeHtmlOrJsonErrorPayload(enc.encode('<!DOCTYPE html><html>blocked</html>')), true);
  assert.equal(looksLikeHtmlOrJsonErrorPayload(enc.encode('  <html><title>403</title></html>')), true);
  assert.equal(looksLikeHtmlOrJsonErrorPayload(enc.encode('{"error":"Token expired"}')), true);
  const mp4Start = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  assert.equal(looksLikeHtmlOrJsonErrorPayload(mp4Start), false);
});

test('handleMediaProxyRequest rejects disguised HTML 200 OK, retries on 403, and exposes diagnostics', async () => {
  const origFetch = globalThis.fetch;
  try {
    // 1. Disguised HTML error page returned with 200 OK application/octet-stream
    globalThis.fetch = async () =>
      new Response('<!DOCTYPE html><html><body>Cloudflare Challenge</body></html>', {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      });

    const htmlRes = await handleMediaProxyRequest(
      new URL('https://app.test/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fep1.mp4')
    );
    assert.equal(htmlRes.status, 502);
    assert.ok(htmlRes.headers.get('x-diynosk-proxy-reason')?.includes('HTML/JSON'));

    // 2. Always-403 upstream tries multiple header profiles and sets diagnostic header
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      return new Response('Forbidden', { status: 403 });
    };
    const blockedRes = await handleMediaProxyRequest(
      new URL('https://app.test/api/media/proxy?url=https%3A%2F%2Fcdn.vidrock.net%2Fep1.mp4')
    );
    assert.equal(blockedRes.status, 403);
    assert.ok(attempts >= 4);
    const body = (await blockedRes.json()) as { code?: string; attempts?: number };
    assert.equal(body.code, 'upstream_hotlink_blocked');
    assert.equal(body.attempts, attempts);
    assert.ok(blockedRes.headers.get('x-diynosk-proxy-reason')?.includes('403'));

    // 3. SSRF block on loopback target
    const ssrfRes = await handleMediaProxyRequest(
      new URL('https://app.test/api/media/proxy?url=https%3A%2F%2F127.0.0.1%2Fsecret')
    );
    assert.equal(ssrfRes.status, 400);
  } finally {
    globalThis.fetch = origFetch;
  }
});


