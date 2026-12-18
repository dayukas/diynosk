import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeZokoAnimePayload,
  decryptVidRockStreamToken,
  handleDirectStreamsRequest,
} from './directProviders.ts';

function bytesToBase64Url(bytes: Uint8Array): string {
  const b64 = Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

test('decryptVidRockStreamToken round-trips AES-GCM stream tokens cleanly', async () => {
  const keyHex = '7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f';
  const keyBytes = new Uint8Array(keyHex.length / 2);
  for (let i = 0; i < keyBytes.length; i++) {
    keyBytes[i] = parseInt(keyHex.slice(i * 2, i * 2 + 2), 16);
  }
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = new Uint8Array(12).fill(7);
  const plain = new TextEncoder().encode('https://cdn.example.com/stream/master.m3u8');
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  const combined = new Uint8Array(iv.length + cipherBuf.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(cipherBuf), iv.length);

  const token = bytesToBase64Url(combined);
  const decoded = await decryptVidRockStreamToken(token);
  assert.equal(decoded, 'https://cdn.example.com/stream/master.m3u8');
});

test('decodeZokoAnimePayload decodes XOR obfuscated JSON payloads safely', () => {
  const key = new TextEncoder().encode('otaku-embed-v1');
  const payload = JSON.stringify({
    src: 'https://cdn.zoko.example/ep1/master.m3u8',
    skip: { intro: [85, 175], outro: [1290, 1380] },
    subtitles: [{ lang: 'en', label: 'English', src: 'https://sub.zoko.example/en.vtt' }],
  });
  const plainBytes = new TextEncoder().encode(payload);
  const encoded = new Uint8Array(plainBytes.length);
  for (let i = 0; i < plainBytes.length; i++) {
    encoded[i] = plainBytes[i] ^ key[i % key.length];
  }

  const parsed = decodeZokoAnimePayload(bytesToBase64Url(encoded));
  assert.ok(parsed);
  assert.equal(parsed?.src, 'https://cdn.zoko.example/ep1/master.m3u8');
  assert.deepEqual(parsed?.skip?.intro, [85, 175]);
  assert.equal(decodeZokoAnimePayload('not-valid-base64!!!'), null);
});

test('handleDirectStreamsRequest validates tmdbId and malId inputs', async () => {
  const badTmdb = await handleDirectStreamsRequest(
    new URL('http://127.0.0.1:3000/api/streams/direct?kind=Film&tmdbId=abc')
  );
  assert.equal(badTmdb.status, 400);
  assert.equal(badTmdb.headers.get('Access-Control-Allow-Origin'), '*');

  const badMal = await handleDirectStreamsRequest(
    new URL('http://127.0.0.1:3000/api/streams/direct?kind=Anime&malId=xyz123')
  );
  assert.equal(badMal.status, 400);
  assert.equal(badMal.headers.get('Access-Control-Allow-Origin'), '*');

  const missingTmdb = await handleDirectStreamsRequest(
    new URL('http://127.0.0.1:3000/api/streams/direct?kind=Film')
  );
  assert.equal(missingTmdb.status, 200);
  const body = (await missingTmdb.json()) as { available: boolean };
  assert.equal(body.available, false);
});

test('decodeZokoAnimePayload rejects malformed or inverted skip timestamp pairs', () => {
  const key = new TextEncoder().encode('otaku-embed-v1');
  const payload = JSON.stringify({
    src: 'https://cdn.zoko.example/ep2/master.m3u8',
    skip: { intro: [120, 60], outro: [-5, 30] },
  });
  const plainBytes = new TextEncoder().encode(payload);
  const encoded = new Uint8Array(plainBytes.length);
  for (let i = 0; i < plainBytes.length; i++) {
    encoded[i] = plainBytes[i] ^ key[i % key.length];
  }

  const parsed = decodeZokoAnimePayload(bytesToBase64Url(encoded));
  assert.ok(parsed);
  assert.equal(parsed?.src, 'https://cdn.zoko.example/ep2/master.m3u8');
  assert.equal(parsed?.skip?.intro, undefined);
  assert.equal(parsed?.skip?.outro, undefined);
});
