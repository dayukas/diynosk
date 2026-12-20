import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildLocalDashMpd,
  buildLocalHlsMasterPlaylist,
  buildLocalHlsMediaPlaylist,
  buildYoruVideoId,
  clearYoruMemoryKeyCache,
  createMemoryYoruStorageDriver,
  createYoruCipherContext,
  detectSourceFromResponse,
  getYoruVirtualPaths,
  handleYoruOfflineRequest,
  packYoruContainer,
  parseHttpRangeHeader,
  parseYoruContainerHeaderFromBytes,
  parseYoruDashManifest,
  parseYoruHlsManifest,
  readYoruChunkFramesFromBytes,
  restoreYoruCipherContext,
  setYoruKeyScope,
  setYoruStorageDriver,
  YoruDownloadManager,
} from './index';

function makeFakeMp4(size: number): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(new ArrayBuffer(size));
  // Valid ftyp box header
  const header = [0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d];
  buf.set(header, 0);
  for (let i = header.length; i < size; i++) {
    buf[i] = (i * 31 + 17) & 0xff;
  }
  return buf;
}

function makeFakeWebm(size: number): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(new ArrayBuffer(size));
  buf.set([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81], 0);
  for (let i = 8; i < size; i++) buf[i] = (i * 13) & 0xff;
  return buf;
}

function makeMockMp4Fetch(mp4Bytes: Uint8Array, options?: { supportRange?: boolean; failOnce?: number }) {
  let hits = 0;
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    hits++;
    if (options?.failOnce && hits === options.failOnce) {
      return new Response('Expired', { status: 403 });
    }
    const headers = new Headers(init?.headers);
    const range = headers.get('Range');
    if (options?.supportRange !== false && range) {
      const parsed = parseHttpRangeHeader(range, mp4Bytes.byteLength);
      if (parsed === 'unsatisfiable') {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${mp4Bytes.byteLength}` } });
      }
      if (parsed) {
        const slice = mp4Bytes.slice(parsed.start, parsed.end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            'Content-Type': 'video/mp4',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${parsed.start}-${parsed.end}/${mp4Bytes.byteLength}`,
            'Content-Length': String(slice.byteLength),
          },
        });
      }
    }
    return new Response(mp4Bytes.slice(0), {
      status: 200,
      headers: {
        'Content-Type': 'video/mp4',
        'Accept-Ranges': options?.supportRange === false ? 'none' : 'bytes',
        'Content-Length': String(mp4Bytes.byteLength),
      },
    });
  };
}

describe('YORU-ENC Crypto & Container', () => {
  it('wraps per-video DEK with non-exportable master key, enforces unique IVs, and rejects tampering', async () => {
    clearYoruMemoryKeyCache();
    setYoruKeyScope('test-scope');
    const driver = createMemoryYoruStorageDriver({ backend: 'opfs' });
    setYoruStorageDriver(driver);

    const ctx = await createYoruCipherContext('vid-crypto-1');
    const plain = makeFakeMp4(4096);
    const c1 = await ctx.encryptChunk('chunk-0', plain);
    const c2 = await ctx.encryptChunk('chunk-0', plain);

    assert.equal(c1.iv.byteLength, 12);
    assert.equal(c2.iv.byteLength, 12);
    assert.notDeepEqual(c1.iv, c2.iv, 'Each chunk must receive a unique random 12-byte IV');

    // Ciphertext must not contain plaintext MP4 ftyp magic
    const rawCipher = new Uint8Array(c1.ciphertext);
    assert.notEqual(String.fromCharCode(rawCipher[4], rawCipher[5], rawCipher[6], rawCipher[7]), 'ftyp');

    const restored = await restoreYoruCipherContext('vid-crypto-1', ctx.wrappedKey);
    const out = await restored.decryptChunk('chunk-0', c1.iv, c1.ciphertext, c1.sha256);
    assert.deepEqual(out, plain);

    // Master key stored must be non-exportable
    const masterKey = await driver.getMasterKey('test-scope');
    assert.ok(masterKey);
    assert.equal(masterKey.extractable, false);

    // Flip 1 byte in ciphertext -> must reject
    const tampered = rawCipher.slice(0);
    tampered[0] ^= 0xff;
    await assert.rejects(
      () => restored.decryptChunk('chunk-0', c1.iv, tampered.buffer, c1.sha256),
      /authentication failed/i
    );

    // Wrong chunk key AAD -> must reject
    await assert.rejects(
      () => restored.decryptChunk('chunk-99', c1.iv, c1.ciphertext, c1.sha256),
      /authentication failed/i
    );

    // Wrong SHA-256 hash -> must reject
    await assert.rejects(
      () => restored.decryptChunk('chunk-0', c1.iv, c1.ciphertext, 'deadbeef'),
      /integrity hash mismatch/i
    );
  });

  it('packs and parses YORU-ENC binary container header & frames cleanly', async () => {
    const driver = createMemoryYoruStorageDriver();
    setYoruStorageDriver(driver);
    const ctx = await createYoruCipherContext('vid-pack');
    const chunk0 = await ctx.encryptChunk('chunk-0', makeFakeMp4(512));

    const packed = packYoruContainer(
      {
        format: 'YORU-ENC',
        version: 1,
        videoId: 'vid-pack',
        mediaKey: 'media::1:1',
        title: 'Test Movie',
        kind: 'Film',
        season: 1,
        episode: 1,
        episodeLabel: 'Movie',
        streamFormat: 'mp4',
        mimeType: 'video/mp4',
        quality: '720p',
        totalPlainBytes: 512,
        chunkSize: 512,
        durationSeconds: 120,
        createdAt: Date.now(),
        wrappedKey: ctx.wrappedKey,
        chunks: [
          {
            index: 0,
            kind: 'video-chunk',
            key: 'chunk-0',
            contentType: 'video/mp4',
            byteStart: 0,
            byteEnd: 511,
            plainBytes: 512,
            cipherBytes: chunk0.cipherBytes,
            sha256: chunk0.sha256,
          },
        ],
      },
      [{ index: 0, iv: chunk0.iv, ciphertext: chunk0.ciphertext }]
    );

    const parsedHeader = parseYoruContainerHeaderFromBytes(packed);
    assert.equal(parsedHeader.metadata.format, 'YORU-ENC');
    assert.equal(parsedHeader.metadata.title, 'Test Movie');

    const frames = readYoruChunkFramesFromBytes(packed, parsedHeader.chunksOffset);
    assert.equal(frames.length, 1);
    const decrypted = await ctx.decryptChunk('chunk-0', frames[0].iv, frames[0].ciphertext, chunk0.sha256);
    assert.equal(decrypted.byteLength, 512);

    // Invalid magic must fail
    const bad = packed.slice(0);
    bad[0] = 0x58;
    assert.throws(() => parseYoruContainerHeaderFromBytes(bad), /magic header/i);
  });
});

describe('Source Format Detection & DRM Guards', () => {
  it('detects MP4, WebM, HLS, and DASH while rejecting HTML-as-200, blob:, and DRM', () => {
    const mp4 = detectSourceFromResponse({
      url: 'https://cdn.example.com/movie.mp4',
      contentType: 'video/mp4',
      contentLength: 1024,
      acceptRanges: 'bytes',
      headBytes: makeFakeMp4(64),
    });
    assert.equal(mp4.format, 'mp4');
    assert.equal(mp4.supportsRange, true);
    assert.equal(mp4.isDrmProtected, false);

    const webm = detectSourceFromResponse({
      url: 'https://cdn.example.com/clip.webm',
      contentType: 'video/webm',
      headBytes: makeFakeWebm(64),
    });
    assert.equal(webm.format, 'webm');

    const htmlBytes = new TextEncoder().encode('<!doctype html><html><body>Access denied</body></html>');
    assert.throws(
      () => detectSourceFromResponse({ url: 'https://cdn.example.com/video.mp4', contentType: 'video/mp4', headBytes: htmlBytes }),
      /HTML\/JSON error page/i
    );

    assert.throws(
      () => detectSourceFromResponse({ url: 'blob:https://example.com/1234', contentType: 'video/mp4', headBytes: makeFakeMp4(64) }),
      /blob:/i
    );

    const drmHls = new TextEncoder().encode('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="https://lic.example.com"\n');
    const hlsInfo = detectSourceFromResponse({
      url: 'https://cdn.example.com/master.m3u8',
      contentType: 'application/vnd.apple.mpegurl',
      headBytes: drmHls,
    });
    assert.equal(hlsInfo.isDrmProtected, true);

    const drmDash = new TextEncoder().encode('<MPD><Period><AdaptationSet><ContentProtection schemeIdUri="urn:uuid:edef8ba9"/></AdaptationSet></Period></MPD>');
    const dashInfo = detectSourceFromResponse({
      url: 'https://cdn.example.com/stream.mpd',
      contentType: 'application/dash+xml',
      headBytes: drmDash,
    });
    assert.equal(dashInfo.isDrmProtected, true);
  });
});

describe('HLS & DASH Parsers and Rewriters', () => {
  it('parses HLS master, EXT-X-MAP init, separate audio & subtitles, and rewrites locally', () => {
    const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Japanese",LANGUAGE="ja",DEFAULT=YES,URI="audio/index.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Arabic",LANGUAGE="ar",DEFAULT=YES,URI="subs/ar.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,AUDIO="aud",SUBTITLES="subs"
video/720p.m3u8`;
    const parsed = parseYoruHlsManifest(master, 'https://cdn.example.com/anime/master.m3u8');
    assert.equal(parsed.isMaster, true);
    assert.equal(parsed.variants[0].height, 720);
    assert.equal(parsed.audioRenditions[0].uri, 'https://cdn.example.com/anime/audio/index.m3u8');
    assert.equal(parsed.subtitleRenditions[0].uri, 'https://cdn.example.com/anime/subs/ar.m3u8');

    const localMaster = buildLocalHlsMasterPlaylist({
      videoId: 'vid-1',
      variantKey: 'video.m3u8',
      bandwidth: 2500000,
      width: 1280,
      height: 720,
      audioManifestKey: 'audio.m3u8',
      audioLanguage: 'ja',
      subtitleManifestKey: 'subs.m3u8',
      subtitleLanguage: 'ar',
    });
    assert.match(localMaster, /\/__yoru_offline__\/media\/vid-1\/audio\.m3u8/);
    assert.match(localMaster, /\/__yoru_offline__\/media\/vid-1\/video\.m3u8/);

    const localMedia = buildLocalHlsMediaPlaylist({
      videoId: 'vid-1',
      targetDuration: 4,
      initKey: 'init.mp4',
      segments: [{ key: 'seg-0.m4s', duration: 4 }],
    });
    assert.match(localMedia, /EXT-X-MAP:URI="\/__yoru_offline__\/media\/vid-1\/init\.mp4"/);
  });

  it('parses DASH SegmentTemplate + SegmentTimeline with separate video & audio and rewrites MPD locally', () => {
    const mpd = `<?xml version="1.0"?>
<MPD type="static" mediaPresentationDuration="PT12S">
  <Period id="0">
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <Representation id="v720" codecs="avc1.4d401f" bandwidth="2000000" width="1280" height="720">
        <SegmentTemplate timescale="1000" initialization="v/$RepresentationID$-init.mp4" media="v/$RepresentationID$-$Number$.m4s" startNumber="1">
          <SegmentTimeline>
            <S t="0" d="4000" r="2"/>
          </SegmentTimeline>
        </SegmentTemplate>
      </Representation>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4" lang="ja">
      <Representation id="a128" codecs="mp4a.40.2" bandwidth="128000">
        <SegmentTemplate timescale="1000" initialization="a/init.mp4" media="a/seg-$Time$.m4s" startNumber="1">
          <SegmentTimeline>
            <S t="0" d="4000" r="2"/>
          </SegmentTimeline>
        </SegmentTemplate>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
    const parsed = parseYoruDashManifest(mpd, 'https://cdn.example.com/dash/manifest.mpd');
    assert.equal(parsed.isDrmProtected, false);
    assert.equal(parsed.videoRepresentations[0].segments.length, 3);
    assert.equal(parsed.videoRepresentations[0].initUrl, 'https://cdn.example.com/dash/v/v720-init.mp4');
    assert.equal(parsed.audioRepresentations[0].segments.length, 3);
    assert.equal(parsed.audioRepresentations[0].segments[1].url, 'https://cdn.example.com/dash/a/seg-4000.m4s');

    const localMpd = buildLocalDashMpd({
      videoId: 'dash-1',
      durationSeconds: 12,
      video: { mimeType: 'video/mp4', codecs: 'avc1', bandwidth: 2000000, initKey: 'init.mp4', segmentKeys: ['seg-0.m4s'] },
      audio: { mimeType: 'audio/mp4', codecs: 'mp4a.40.2', bandwidth: 128000, initKey: 'ainit.mp4', segmentKeys: ['aseg-0.m4s'] },
    });
    assert.match(localMpd, /\/__yoru_offline__\/media\/dash-1\/seg-0\.m4s/);
    assert.match(localMpd, /\/__yoru_offline__\/media\/dash-1\/aseg-0\.m4s/);
  });
});

describe('Download Manager + Virtual HTTP 206 Range Server (End-to-End)', () => {
  it('downloads progressive MP4 across multiple encrypted chunks, passes 5-point gate, and serves exact 206 ranges', async () => {
    const driver = createMemoryYoruStorageDriver({ backend: 'opfs' });
    setYoruStorageDriver(driver);
    const rawMp4 = makeFakeMp4(200 * 1024); // ~200 KB split into 64 KB chunks
    const mgr = new YoruDownloadManager({
      chunkSizeBytes: 64 * 1024,
      fetchImpl: makeMockMp4Fetch(rawMp4, { supportRange: true }),
    });

    await mgr.enqueue({
      watchIdentity: 'film:TMDB:101',
      title: 'Range Test Film',
      kind: 'Film',
      season: 1,
      episode: 1,
      episodeLabel: 'Movie',
      poster: '',
      year: '2025',
      genres: [],
      quality: '1080p',
      sourceLabel: 'Test CDN',
      sourceUrl: 'https://cdn.example.com/film.mp4',
      durationSeconds: 60,
    });
    await mgr.waitForIdle();

    const vidId = buildYoruVideoId('film:TMDB:101', 1, 1);
    const rec = await mgr.getVideo(vidId);
    assert.ok(rec);
    assert.equal(rec.status, 'completed');
    assert.equal(rec.progressPercent, 100);
    assert.equal(rec.chunkCount, 4);
    assert.equal(rec.verification?.playbackSelfTestPassed, true);

    // Verify duplicate enqueue returns completed item without duplicating
    const dup = await mgr.enqueue({
      watchIdentity: 'film:TMDB:101',
      title: 'Range Test Film',
      kind: 'Film',
      season: 1,
      episode: 1,
      episodeLabel: 'Movie',
      poster: '',
      year: '2025',
      genres: [],
      quality: '1080p',
      sourceLabel: 'Test CDN',
      sourceUrl: 'https://cdn.example.com/film.mp4',
      durationSeconds: 60,
    });
    assert.equal(dup.id, vidId);

    // Test multi-chunk spanning HTTP 206 Range request (crosses chunk 0 -> chunk 1 boundary)
    const { manifestUrl } = getYoruVirtualPaths(vidId, 'mp4');
    const crossRes = await handleYoruOfflineRequest(
      new Request(`http://localhost${manifestUrl}`, { headers: { Range: 'bytes=60000-70000' } }),
      { driver }
    );
    assert.equal(crossRes.status, 206);
    assert.equal(crossRes.headers.get('Content-Range'), `bytes 60000-70000/${rawMp4.byteLength}`);
    assert.equal(crossRes.headers.get('Accept-Ranges'), 'bytes');
    assert.deepEqual(new Uint8Array(await crossRes.arrayBuffer()), rawMp4.slice(60000, 70001));

    // Test suffix range (last 100 bytes)
    const suffixRes = await handleYoruOfflineRequest(
      new Request(`http://localhost${manifestUrl}`, { headers: { Range: 'bytes=-100' } }),
      { driver }
    );
    assert.equal(suffixRes.status, 206);
    assert.deepEqual(new Uint8Array(await suffixRes.arrayBuffer()), rawMp4.slice(-100));

    // Test out-of-range -> 416
    const oobRes = await handleYoruOfflineRequest(
      new Request(`http://localhost${manifestUrl}`, { headers: { Range: `bytes=${rawMp4.byteLength + 10}-` } }),
      { driver }
    );
    assert.equal(oobRes.status, 416);

    // Delete removes video metadata & all encrypted chunks
    await mgr.delete(vidId);
    assert.equal(await mgr.getVideo(vidId), null);
    assert.equal((await driver.listChunkMetas(vidId)).length, 0);
  });

  it('downloads HLS with separate audio & init segment and serves local playlists offline', async () => {
    const driver = createMemoryYoruStorageDriver({ backend: 'opfs' });
    setYoruStorageDriver(driver);

    const files = new Map<string, { body: Uint8Array | string; type: string }>([
      ['https://cdn.example.com/hls/master.m3u8', {
        type: 'application/vnd.apple.mpegurl',
        body: '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="JP",LANGUAGE="ja",DEFAULT=YES,URI="aud.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,AUDIO="a"\nvid.m3u8',
      }],
      ['https://cdn.example.com/hls/vid.m3u8', {
        type: 'application/vnd.apple.mpegurl',
        body: '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\nseg0.m4s\n#EXT-X-ENDLIST',
      }],
      ['https://cdn.example.com/hls/aud.m3u8', {
        type: 'application/vnd.apple.mpegurl',
        body: '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MAP:URI="ainit.mp4"\n#EXTINF:4,\naseg0.m4s\n#EXT-X-ENDLIST',
      }],
      ['https://cdn.example.com/hls/init.mp4', { type: 'video/mp4', body: makeFakeMp4(512) }],
      ['https://cdn.example.com/hls/seg0.m4s', { type: 'video/mp4', body: makeFakeMp4(1024) }],
      ['https://cdn.example.com/hls/ainit.mp4', { type: 'audio/mp4', body: makeFakeMp4(256) }],
      ['https://cdn.example.com/hls/aseg0.m4s', { type: 'audio/mp4', body: makeFakeMp4(512) }],
    ]);

    const mgr = new YoruDownloadManager({
      fetchImpl: async (url) => {
        const key = String(url);
        const item = files.get(key);
        if (!item) return new Response('Not found', { status: 404 });
        const raw = typeof item.body === 'string' ? new TextEncoder().encode(item.body) : item.body;
        const payload = new Uint8Array(raw.byteLength);
        payload.set(raw);
        return new Response(payload, { status: 200, headers: { 'Content-Type': item.type } });
      },
    });

    await mgr.enqueue({
      watchIdentity: 'anime:AniList:42',
      title: 'HLS Test Anime',
      kind: 'Anime',
      season: 1,
      episode: 1,
      episodeLabel: 'Episode 1',
      poster: '',
      year: '2025',
      genres: [],
      quality: '720p',
      sourceLabel: 'HLS Test',
      sourceUrl: 'https://cdn.example.com/hls/master.m3u8',
      durationSeconds: 4,
    });
    await mgr.waitForIdle();

    const vidId = buildYoruVideoId('anime:AniList:42', 1, 1);
    const rec = await mgr.getVideo(vidId);
    assert.equal(rec?.status, 'completed');
    assert.equal(rec?.streamFormat, 'hls');

    const { manifestUrl } = getYoruVirtualPaths(vidId, 'hls');
    const localMaster = await handleYoruOfflineRequest(new Request(`http://localhost${manifestUrl}`), { driver });
    assert.equal(localMaster.status, 200);
    const masterText = await localMaster.text();
    assert.match(masterText, /audio\.m3u8/);
    assert.match(masterText, /video\.m3u8/);
  });

  it('downloads non-DRM DASH MPD and rejects QuotaExceededError or expired links cleanly', async () => {
    // 1. DASH non-DRM success
    const driver = createMemoryYoruStorageDriver({ backend: 'opfs' });
    setYoruStorageDriver(driver);
    const mpdBody = `<MPD type="static" mediaPresentationDuration="PT4S"><Period id="0"><AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="v1" codecs="avc1" bandwidth="1000000" height="720"><SegmentTemplate timescale="1000" initialization="vinit.mp4" media="v-$Number$.m4s" startNumber="1"><SegmentTimeline><S t="0" d="4000"/></SegmentTimeline></SegmentTemplate></Representation></AdaptationSet></Period></MPD>`;
    const dashMgr = new YoruDownloadManager({
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith('.mpd')) return new Response(mpdBody, { status: 200, headers: { 'Content-Type': 'application/dash+xml' } });
        return new Response(makeFakeMp4(512), { status: 200, headers: { 'Content-Type': 'video/mp4' } });
      },
    });
    await dashMgr.enqueue({
      watchIdentity: 'series:TMDB:7',
      title: 'DASH Show',
      kind: 'Series',
      season: 1,
      episode: 2,
      episodeLabel: 'S1E2',
      poster: '',
      year: '2025',
      genres: [],
      quality: '720p',
      sourceLabel: 'DASH Test',
      sourceUrl: 'https://cdn.example.com/dash/manifest.mpd',
      durationSeconds: 4,
    });
    await dashMgr.waitForIdle();
    const dashId = buildYoruVideoId('series:TMDB:7', 1, 2);
    assert.equal((await dashMgr.getVideo(dashId))?.status, 'completed');

    // 2. Expired signed URL triggers resolveSourceUrl refresh automatically
    let refreshed = false;
    const rawMp4 = makeFakeMp4(80 * 1024);
    const refreshMgr = new YoruDownloadManager({
      chunkSizeBytes: 64 * 1024,
      fetchImpl: makeMockMp4Fetch(rawMp4, { failOnce: 1 }),
    });
    await refreshMgr.enqueue({
      watchIdentity: 'film:TMDB:202',
      title: 'Expired URL Test',
      kind: 'Film',
      season: 1,
      episode: 1,
      episodeLabel: 'Movie',
      poster: '',
      year: '2025',
      genres: [],
      quality: 'HD',
      sourceLabel: 'Signed CDN',
      sourceUrl: 'https://cdn.example.com/expired.mp4',
      durationSeconds: 30,
      resolveSourceUrl: async () => {
        refreshed = true;
        return { url: 'https://cdn.example.com/fresh.mp4' };
      },
    });
    await refreshMgr.waitForIdle();
    assert.equal(refreshed, true);
    assert.equal((await refreshMgr.getVideo(buildYoruVideoId('film:TMDB:202', 1, 1)))?.status, 'completed');

    // 3. QuotaExceededError surfaces clearly as failed with errorCode === 'quota'
    const tinyDriver = createMemoryYoruStorageDriver({ backend: 'opfs', quotaBytes: 100 });
    setYoruStorageDriver(tinyDriver);
    const quotaMgr = new YoruDownloadManager({ fetchImpl: makeMockMp4Fetch(makeFakeMp4(4096)) });
    await quotaMgr.enqueue({
      watchIdentity: 'film:TMDB:303',
      title: 'Quota Film',
      kind: 'Film',
      season: 1,
      episode: 1,
      episodeLabel: 'Movie',
      poster: '',
      year: '2025',
      genres: [],
      quality: 'HD',
      sourceLabel: 'CDN',
      sourceUrl: 'https://cdn.example.com/big.mp4',
      durationSeconds: 60,
    });
    await quotaMgr.waitForIdle();
    const qRec = await quotaMgr.getVideo(buildYoruVideoId('film:TMDB:303', 1, 1));
    assert.equal(qRec?.status, 'failed');
    assert.equal(qRec?.errorCode, 'quota');
  });

  it('recovers interrupted downloads on hydrate() as paused and refuses to play unverified videos', async () => {
    const driver = createMemoryYoruStorageDriver({ backend: 'indexeddb' });
    setYoruStorageDriver(driver);
    const vidId = buildYoruVideoId('film:TMDB:999', 1, 1);
    await driver.putVideo({
      id: vidId,
      mediaKey: 'film:TMDB:999::1:1',
      watchIdentity: 'film:TMDB:999',
      title: 'Interrupted Movie',
      kind: 'Film',
      season: 1,
      episode: 1,
      episodeLabel: 'Movie',
      poster: '',
      year: '2025',
      genres: [],
      quality: 'HD',
      streamFormat: 'mp4',
      mimeType: 'video/mp4',
      sourceLabel: 'CDN',
      sourceUrl: 'https://cdn.example.com/partial.mp4',
      containerFormat: 'YORU-ENC',
      containerVersion: 1,
      status: 'downloading',
      storageBackend: 'indexeddb',
      bytesDownloaded: 1024,
      totalBytes: 4096,
      encryptedBytes: 1040,
      chunkSize: 1024,
      chunkCount: 1,
      completedSegments: 0,
      totalSegments: 0,
      progressPercent: 25,
      speedBytesPerSec: 1000,
      durationSeconds: 60,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const mgr = new YoruDownloadManager();
    await mgr.hydrate();
    const recovered = await mgr.getVideo(vidId);
    assert.equal(recovered?.status, 'paused');

    const { manifestUrl } = getYoruVirtualPaths(vidId, 'mp4');
    const blockedRes = await handleYoruOfflineRequest(new Request(`http://localhost${manifestUrl}`), { driver });
    assert.equal(blockedRes.status, 409, 'Incomplete/unverified video must never be served as playable');
  });

  it('rejects completion when a persisted encrypted chunk is corrupted before verify gate', async () => {
    const driver = createMemoryYoruStorageDriver({ backend: 'opfs' });
    setYoruStorageDriver(driver);
    const origPutChunk = driver.putChunk.bind(driver);
    let corruptedOnce = false;
    driver.putChunk = async (chunk, encryptedBytes) => {
      const buf = encryptedBytes.slice(0);
      if (!corruptedOnce && chunk.kind === 'video-chunk') {
        new Uint8Array(buf)[0] ^= 0xaa;
        corruptedOnce = true;
      }
      return origPutChunk(chunk, buf);
    };

    const mgr = new YoruDownloadManager({
      chunkSizeBytes: 64 * 1024,
      fetchImpl: makeMockMp4Fetch(makeFakeMp4(80 * 1024)),
    });
    await mgr.enqueue({
      watchIdentity: 'film:TMDB:404',
      title: 'Corrupt Chunk Film',
      kind: 'Film',
      season: 1,
      episode: 1,
      episodeLabel: 'Movie',
      poster: '',
      year: '2025',
      genres: [],
      quality: 'HD',
      sourceLabel: 'CDN',
      sourceUrl: 'https://cdn.example.com/corrupt.mp4',
      durationSeconds: 30,
    });
    await mgr.waitForIdle();
    const rec = await mgr.getVideo(buildYoruVideoId('film:TMDB:404', 1, 1));
    assert.equal(rec?.status, 'failed');
    assert.equal(rec?.errorCode, 'integrity');
  });
});
