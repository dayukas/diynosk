/**
 * Custom App-Only Offline Container Format (.diynosk)
 *
 * Binary layout:
 *   [0..7]                  ASCII magic header: "DIYNV1\0\0" (8 bytes)
 *   [8..11]                 uint32 BE format version (1)
 *   [12..15]                uint32 BE JSON metadata length (headerLen)
 *   [16..16+headerLen-1]    UTF-8 JSON metadata (mediaId, title, chunkCount, chunkMeta, wrappedKey)
 *   [16+headerLen..]        Sequential encrypted chunk frames:
 *                             [0..3]    uint32 BE ciphertext byte length (includes 16-byte GCM tag)
 *                             [4..15]   12-byte random AES-GCM IV
 *                             [16..]    AES-GCM ciphertext payload
 *
 * Notes:
 * - Chunk frames are framed independently so both packing and unpacking can stream
 *   with Blob.slice() / fixed-size buffers without holding multi-GB videos in RAM.
 * - Magic header + version + per-chunk IVs + AAD-bound AES-GCM tags guarantee that
 *   corrupted, truncated, or tampered files are rejected before playback.
 */

export const CONTAINER_MAGIC = 'DIYNV1\0\0';
export const CONTAINER_VERSION = 1;
export const CONTAINER_EXTENSION = '.diynosk';
export const CONTAINER_MIME_TYPE = 'application/vnd.diynosk.offline-container';
export const CONTAINER_HEADER_PREFIX_BYTES = 16;
export const CONTAINER_IV_BYTES = 12;
export const MAX_CONTAINER_HEADER_BYTES = 8 * 1024 * 1024; // 8 MiB safety guard

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

export type OfflineChunkKind =
  | 'mp4'
  | 'hls-manifest'
  | 'hls-init'
  | 'hls-seg'
  | 'hls-aud-init'
  | 'hls-aud-seg';

export interface OfflineContainerChunkMeta {
  index: number;
  kind: OfflineChunkKind;
  key: string;
  contentType: string;
  plainBytes: number;
  cipherBytes: number;
  ivB64: string;
  sha256?: string;
}

export interface OfflineContainerMetadata {
  format: 'diynosk-offline-container';
  version: number;
  mediaId: string;
  downloadId: string;
  title: string;
  kind: 'Film' | 'Series' | 'Anime';
  season: number;
  episode: number;
  episodeLabel: string;
  quality: string;
  streamFormat: 'mp4' | 'hls';
  mimeType: string;
  chunkSize: number;
  chunkCount: number;
  totalPlainBytes: number;
  totalCipherBytes: number;
  keyScopeId: string;
  wrappedKeyB64: string;
  wrapIvB64: string;
  year?: string;
  genres?: string[];
  durationSeconds?: number;
  integrityHash?: string;
  createdAt: number;
  chunks: OfflineContainerChunkMeta[];
}

export function sanitizeContainerFilename(rawTitle: string): string {
  const cleaned = String(rawTitle || '')
    .replace(/[\r\n\0"\\/:*?<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 92)
    .trim();
  const base = cleaned || 'DIYNOSK-Offline';
  return base.toLowerCase().endsWith(CONTAINER_EXTENSION)
    ? base
    : `${base}${CONTAINER_EXTENSION}`;
}

export function isValidContainerMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < CONTAINER_MAGIC.length) return false;
  for (let i = 0; i < CONTAINER_MAGIC.length; i++) {
    if (bytes[i] !== CONTAINER_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

export function packContainerHeader(meta: OfflineContainerMetadata): Uint8Array {
  const jsonBytes = encoder.encode(JSON.stringify(meta));
  if (jsonBytes.byteLength > MAX_CONTAINER_HEADER_BYTES) {
    throw new Error('Offline container metadata exceeds maximum allowed size.');
  }
  const header = new Uint8Array(CONTAINER_HEADER_PREFIX_BYTES + jsonBytes.byteLength);
  for (let i = 0; i < CONTAINER_MAGIC.length; i++) {
    header[i] = CONTAINER_MAGIC.charCodeAt(i);
  }
  const view = new DataView(header.buffer);
  view.setUint32(8, CONTAINER_VERSION, false);
  view.setUint32(12, jsonBytes.byteLength, false);
  header.set(jsonBytes, CONTAINER_HEADER_PREFIX_BYTES);
  return header;
}

export function encodeContainerChunkFrame(
  iv: Uint8Array,
  ciphertext: ArrayBuffer | Uint8Array
): Uint8Array {
  if (iv.byteLength !== CONTAINER_IV_BYTES) {
    throw new Error(`Expected ${CONTAINER_IV_BYTES}-byte IV for container frame.`);
  }
  const cipherBytes = ciphertext instanceof Uint8Array ? ciphertext : new Uint8Array(ciphertext);
  const frame = new Uint8Array(4 + CONTAINER_IV_BYTES + cipherBytes.byteLength);
  const view = new DataView(frame.buffer);
  view.setUint32(0, cipherBytes.byteLength, false);
  frame.set(iv, 4);
  frame.set(cipherBytes, 4 + CONTAINER_IV_BYTES);
  return frame;
}

export function parseContainerHeader(buffer: ArrayBuffer): {
  meta: OfflineContainerMetadata;
  payloadOffset: number;
} {
  if (buffer.byteLength < CONTAINER_HEADER_PREFIX_BYTES) {
    throw new Error('Invalid offline container: file is too short.');
  }
  const prefix = new Uint8Array(buffer, 0, CONTAINER_HEADER_PREFIX_BYTES);
  if (!isValidContainerMagic(prefix)) {
    throw new Error('Invalid offline container: unrecognized file header.');
  }
  const view = new DataView(buffer);
  const version = view.getUint32(8, false);
  if (version !== CONTAINER_VERSION) {
    throw new Error(`Unsupported offline container version (${version}).`);
  }
  const headerLen = view.getUint32(12, false);
  if (headerLen <= 0 || headerLen > MAX_CONTAINER_HEADER_BYTES) {
    throw new Error('Invalid offline container: corrupted metadata length.');
  }
  const payloadOffset = CONTAINER_HEADER_PREFIX_BYTES + headerLen;
  if (buffer.byteLength < payloadOffset) {
    throw new Error('Invalid offline container: truncated metadata header.');
  }

  let parsed: OfflineContainerMetadata;
  try {
    const jsonText = decoder.decode(new Uint8Array(buffer, CONTAINER_HEADER_PREFIX_BYTES, headerLen));
    parsed = JSON.parse(jsonText) as OfflineContainerMetadata;
  } catch {
    throw new Error('Invalid offline container: metadata could not be parsed.');
  }

  if (
    parsed.format !== 'diynosk-offline-container' ||
    parsed.version !== CONTAINER_VERSION ||
    !parsed.mediaId ||
    !parsed.wrappedKeyB64 ||
    !parsed.wrapIvB64 ||
    !Array.isArray(parsed.chunks) ||
    parsed.chunks.length !== parsed.chunkCount ||
    parsed.chunkCount <= 0
  ) {
    throw new Error('Invalid offline container: missing required metadata fields.');
  }

  return { meta: parsed, payloadOffset };
}

/**
 * Parse header directly from a File/Blob without reading the whole payload into RAM.
 */
export async function parseContainerHeaderFromBlob(blob: Blob): Promise<{
  meta: OfflineContainerMetadata;
  payloadOffset: number;
}> {
  if (blob.size < CONTAINER_HEADER_PREFIX_BYTES) {
    throw new Error('Invalid offline container: file is empty or truncated.');
  }
  const prefixBuf = await blob.slice(0, CONTAINER_HEADER_PREFIX_BYTES).arrayBuffer();
  const prefix = new Uint8Array(prefixBuf);
  if (!isValidContainerMagic(prefix)) {
    throw new Error('Invalid offline container: unrecognized magic header.');
  }
  const view = new DataView(prefixBuf);
  const version = view.getUint32(8, false);
  if (version !== CONTAINER_VERSION) {
    throw new Error(`Unsupported offline container version (${version}).`);
  }
  const headerLen = view.getUint32(12, false);
  if (headerLen <= 0 || headerLen > MAX_CONTAINER_HEADER_BYTES) {
    throw new Error('Invalid offline container: corrupted header length.');
  }
  const payloadOffset = CONTAINER_HEADER_PREFIX_BYTES + headerLen;
  if (blob.size < payloadOffset) {
    throw new Error('Invalid offline container: truncated metadata header.');
  }
  const fullHeaderBuf = await blob.slice(0, payloadOffset).arrayBuffer();
  return parseContainerHeader(fullHeaderBuf);
}

/**
 * Stream chunk frames out of a Blob/File one frame at a time so mobile RAM
 * stays bounded while unpacking/importing large videos.
 */
export async function readContainerFramesFromBlob(
  blob: Blob,
  payloadOffset: number,
  expectedChunks: OfflineContainerChunkMeta[],
  onFrame: (
    meta: OfflineContainerChunkMeta,
    iv: Uint8Array,
    ciphertext: ArrayBuffer
  ) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  let cursor = payloadOffset;
  for (let i = 0; i < expectedChunks.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const chunkMeta = expectedChunks[i];
    if (cursor + 4 + CONTAINER_IV_BYTES > blob.size) {
      throw new Error(`Offline container is truncated at chunk ${i + 1}.`);
    }
    const frameHeadBuf = await blob.slice(cursor, cursor + 4 + CONTAINER_IV_BYTES).arrayBuffer();
    const frameHeadView = new DataView(frameHeadBuf);
    const cipherLen = frameHeadView.getUint32(0, false);
    if (cipherLen <= 16 || cipherLen !== chunkMeta.cipherBytes) {
      throw new Error(`Offline container chunk ${i + 1} failed size verification.`);
    }
    const iv = new Uint8Array(frameHeadBuf.slice(4, 4 + CONTAINER_IV_BYTES));
    const dataStart = cursor + 4 + CONTAINER_IV_BYTES;
    const dataEnd = dataStart + cipherLen;
    if (dataEnd > blob.size) {
      throw new Error(`Offline container is truncated inside chunk ${i + 1}.`);
    }
    const ciphertext = await blob.slice(dataStart, dataEnd).arrayBuffer();
    await onFrame(chunkMeta, iv, ciphertext);
    cursor = dataEnd;
  }
  if (cursor !== blob.size) {
    throw new Error('Offline container has unexpected trailing bytes.');
  }
}

export function packOfflineContainerBlob(
  meta: OfflineContainerMetadata,
  chunkFrames: Uint8Array[]
): Blob {
  if (chunkFrames.length !== meta.chunkCount) {
    throw new Error('Container chunk count does not match encoded frame count.');
  }
  const header = packContainerHeader(meta);
  const parts: BlobPart[] = [
    header as BlobPart,
    ...chunkFrames.map((f) => f as BlobPart),
  ];
  return new Blob(parts, { type: CONTAINER_MIME_TYPE });
}
