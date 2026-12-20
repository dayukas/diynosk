import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpfsChunkFilename,
  getActiveStorageBackend,
  resetOpfsProbeCache,
  sanitizeOpfsSegment,
} from './opfsStore.ts';

test('sanitizeOpfsSegment strips path traversal and unsafe characters', () => {
  assert.equal(sanitizeOpfsSegment('../../etc/passwd'), '____etc_passwd');
  assert.equal(sanitizeOpfsSegment('anime:123::1:5'), 'anime_123__1_5');
  assert.equal(sanitizeOpfsSegment(''), 'item');
  assert.equal(buildOpfsChunkFilename('chunk-0'), 'chunk-0.bin');
  assert.equal(buildOpfsChunkFilename('a/b..c'), 'a_b_c.bin');
});

test('getActiveStorageBackend gracefully falls back to indexeddb when OPFS is absent', async () => {
  resetOpfsProbeCache();
  const backend = await getActiveStorageBackend();
  assert.equal(backend, 'indexeddb');
});
