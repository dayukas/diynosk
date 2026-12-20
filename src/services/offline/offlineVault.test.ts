import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONTAINER_MAGIC,
  CONTAINER_VERSION,
  encodeContainerChunkFrame,
  isValidContainerMagic,
  packContainerHeader,
  packOfflineContainerBlob,
  parseContainerHeader,
  parseContainerHeaderFromBlob,
  readContainerFramesFromBlob,
  sanitizeContainerFilename,
  type OfflineContainerChunkMeta,
  type OfflineContainerMetadata,
} from './container';
import {
  bytesToBase64,
  createAssetCipherContext,
  restoreAssetCipherContext,
  setOfflineKeyScope,
  sha256Hex,
} from './crypto';
import {
  hasMp4BoxSignature,
  hasMpegTsSync,
  hasWebmEbmlSignature,
  isDisallowedResponseContentType,
  looksLikeTextErrorPage,
  parseContentRangeHeader,
  validateHlsManifestPayload,
  validateHlsSegmentPayload,
  validateProgressiveVideoStart,
} from './mediaValidation';

test('AES-GCM chunk encryption roundtrips, binds AAD, and rejects wrong scope', async () => {
  setOfflineKeyScope('user-alpha');
  const cipher = await createAssetCipherContext('media-123', 'user-alpha', CONTAINER_VERSION);
  const sample = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

  const { iv, ciphertext } = await cipher.encryptChunk('chunk-0', sample);
  assert.equal(iv.byteLength, 12);
  assert.ok(ciphertext.byteLength > sample.byteLength);

  // Same scope restores cleanly
  const restored = await restoreAssetCipherContext('media-123', cipher.wrappedKey, CONTAINER_VERSION);
  const plain = await restored.decryptChunk('chunk-0', iv, ciphertext);
  assert.deepEqual(plain, sample);

  // Different chunk key (reordering/AAD tampering) MUST reject
  await assert.rejects(() => restored.decryptChunk('chunk-1', iv, ciphertext));

  // Different mediaId (swap attack) MUST reject
  const wrongMedia = await restoreAssetCipherContext('media-999', cipher.wrappedKey, CONTAINER_VERSION);
  await assert.rejects(() => wrongMedia.decryptChunk('chunk-0', iv, ciphertext));

  // Wrong user scope MUST fail to unwrap content key
  await assert.rejects(() =>
    restoreAssetCipherContext(
      'media-123',
      { ...cipher.wrappedKey, keyScopeId: 'user-beta' },
      CONTAINER_VERSION
    )
  );
});

test('container packs DIYNV1 header, streams encrypted frames, and rejects truncation/tampering', async () => {
  setOfflineKeyScope('user-pack');
  const cipher = await createAssetCipherContext('dl-1', 'user-pack', CONTAINER_VERSION);
  const chunkA = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 1, 2, 3, 4, 5, 6, 7, 8]);
  const chunkB = new Uint8Array([9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);

  const encA = await cipher.encryptChunk('chunk-0', chunkA);
  const encB = await cipher.encryptChunk('chunk-1', chunkB);

  const chunksMeta: OfflineContainerChunkMeta[] = [
    {
      index: 0,
      kind: 'mp4',
      key: 'chunk-0',
      contentType: 'video/mp4',
      plainBytes: chunkA.byteLength,
      cipherBytes: encA.ciphertext.byteLength,
      ivB64: bytesToBase64(encA.iv),
      sha256: await sha256Hex(chunkA),
    },
    {
      index: 1,
      kind: 'mp4',
      key: 'chunk-1',
      contentType: 'video/mp4',
      plainBytes: chunkB.byteLength,
      cipherBytes: encB.ciphertext.byteLength,
      ivB64: bytesToBase64(encB.iv),
      sha256: await sha256Hex(chunkB),
    },
  ];

  const meta: OfflineContainerMetadata = {
    format: 'diynosk-offline-container',
    version: CONTAINER_VERSION,
    mediaId: 'diynosk:TMDB:101',
    downloadId: 'dl-1',
    title: 'Sample Film',
    kind: 'Film',
    season: 1,
    episode: 1,
    episodeLabel: 'Feature film',
    quality: '1080p',
    streamFormat: 'mp4',
    mimeType: 'video/mp4',
    chunkSize: 2 * 1024 * 1024,
    chunkCount: 2,
    totalPlainBytes: chunkA.byteLength + chunkB.byteLength,
    totalCipherBytes: encA.ciphertext.byteLength + encB.ciphertext.byteLength,
    keyScopeId: cipher.wrappedKey.keyScopeId,
    wrappedKeyB64: cipher.wrappedKey.wrappedKeyB64,
    wrapIvB64: cipher.wrappedKey.wrapIvB64,
    createdAt: Date.now(),
    chunks: chunksMeta,
  };

  const frames = [
    encodeContainerChunkFrame(encA.iv, encA.ciphertext),
    encodeContainerChunkFrame(encB.iv, encB.ciphertext),
  ];
  const blob = packOfflineContainerBlob(meta, frames);

  const headerBytes = packContainerHeader(meta);
  assert.equal(isValidContainerMagic(headerBytes), true);
  assert.equal(isValidContainerMagic(new TextEncoder().encode('BADMAGIC')), false);
  assert.equal(
    CONTAINER_MAGIC,
    'DIYNV1\0\0'
  );
  assert.equal(sanitizeContainerFilename('Movie: Test? / 2025'), 'Movie Test 2025.diynosk');

  const parsedBuf = parseContainerHeader(headerBytes.buffer.slice(0) as ArrayBuffer);
  assert.equal(parsedBuf.meta.chunkCount, 2);

  const { meta: blobMeta, payloadOffset } = await parseContainerHeaderFromBlob(blob);
  assert.equal(blobMeta.title, 'Sample Film');

  const decryptedOut: Uint8Array[] = [];
  await readContainerFramesFromBlob(blob, payloadOffset, blobMeta.chunks, async (cm, iv, ct) => {
    decryptedOut.push(await cipher.decryptChunk(cm.key, iv, ct));
  });
  assert.deepEqual(decryptedOut, [chunkA, chunkB]);

  // Truncated file MUST throw
  const truncated = blob.slice(0, blob.size - 5);
  await assert.rejects(() =>
    readContainerFramesFromBlob(truncated, payloadOffset, blobMeta.chunks, async () => {})
  );

  // Trailing garbage bytes MUST throw
  const trailing = new Blob([blob, new Uint8Array([1, 2, 3])]);
  await assert.rejects(() =>
    readContainerFramesFromBlob(trailing, payloadOffset, blobMeta.chunks, async () => {})
  );
});

test('mediaValidation catches bad Content-Type, HTML/JSON error pages, Range mismatches, and bad containers', () => {
  assert.deepEqual(parseContentRangeHeader('bytes 2048-4095/8192'), {
    start: 2048,
    end: 4095,
    total: 8192,
  });
  assert.deepEqual(parseContentRangeHeader('bytes 0-99/*'), {
    start: 0,
    end: 99,
    total: null,
  });
  assert.equal(parseContentRangeHeader('bytes 500-100/1000'), null);
  assert.equal(parseContentRangeHeader('invalid'), null);

  assert.equal(isDisallowedResponseContentType('text/html; charset=utf-8'), true);
  assert.equal(isDisallowedResponseContentType('application/json'), true);
  assert.equal(isDisallowedResponseContentType('video/mp4'), false);

  const html = new TextEncoder().encode('<!DOCTYPE html><html><body>Expired</body></html>');
  const json = new TextEncoder().encode('{"error":"link expired"}');
  assert.equal(looksLikeTextErrorPage(html), true);
  assert.equal(looksLikeTextErrorPage(json), true);
  assert.equal(validateProgressiveVideoStart(html, 'video/mp4').ok, false);
  assert.equal(validateProgressiveVideoStart(new Uint8Array(0), 'video/mp4').ok, false);

  const mp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  assert.equal(hasMp4BoxSignature(mp4), true);
  assert.equal(validateProgressiveVideoStart(mp4, 'application/octet-stream').mimeType, 'video/mp4');

  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00]);
  assert.equal(hasWebmEbmlSignature(webm), true);

  const ts = new Uint8Array(400);
  ts[0] = 0x47;
  ts[188] = 0x47;
  ts[376] = 0x47;
  assert.equal(hasMpegTsSync(ts), true);
  assert.equal(validateHlsSegmentPayload(ts, 'video/mp2t').ok, true);
  assert.equal(validateHlsSegmentPayload(html, 'video/mp2t').ok, false);
  assert.equal(validateHlsSegmentPayload(new Uint8Array(4), 'video/mp2t').ok, false);

  assert.equal(validateHlsManifestPayload('#EXTM3U\n#EXTINF:6,\nseg-0.ts').ok, true);
  assert.equal(validateHlsManifestPayload('<html>403</html>').ok, false);
  assert.equal(validateHlsManifestPayload('').ok, false);
});
