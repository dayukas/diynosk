/**
 * Binary container format `YORU-ENC` (`.yoru`).
 *
 * Layout:
 * [8 bytes]  Magic ASCII: "YORUENC1"
 * [4 bytes]  Uint32LE format version (1)
 * [4 bytes]  Uint32LE metadata JSON length in bytes
 * [N bytes]  UTF-8 JSON header metadata (wrapped key, chunk index, sizes, format)
 * [Chunks*]  Repeated framed records:
 *   [4 bytes]  Uint32LE chunk index
 *   [1 byte]   IV length (always 12)
 *   [12 bytes] Random AES-GCM IV
 *   [4 bytes]  Uint32LE ciphertext byte length
 *   [M bytes]  AES-256-GCM ciphertext (+ 16-byte authentication tag)
 *
 * External media players cannot decode this container because no plaintext MP4
 * header or frames exist anywhere inside the file.
 */

import {
  YORU_CONTAINER_EXTENSION,
  YORU_CONTAINER_MAGIC,
  YORU_CONTAINER_VERSION,
  type YoruChunkKind,
  type YoruStreamFormat,
  type YoruWrappedKey,
} from './types';

export interface YoruContainerChunkDescriptor {
  index: number;
  kind: YoruChunkKind;
  key: string;
  contentType: string;
  byteStart?: number;
  byteEnd?: number;
  plainBytes: number;
  cipherBytes: number;
  sha256: string;
}

export interface YoruContainerMetadata {
  format: 'YORU-ENC';
  version: number;
  videoId: string;
  mediaKey: string;
  title: string;
  kind: 'Film' | 'Series' | 'Anime';
  season: number;
  episode: number;
  episodeLabel: string;
  streamFormat: YoruStreamFormat;
  mimeType: string;
  quality: string;
  totalPlainBytes: number;
  chunkSize: number;
  durationSeconds: number;
  createdAt: number;
  wrappedKey: YoruWrappedKey;
  masterManifestKey?: string;
  chunks: YoruContainerChunkDescriptor[];
}

export interface YoruParsedContainerHeader {
  version: number;
  metadata: YoruContainerMetadata;
  chunksOffset: number;
}

export interface YoruContainerChunkFrame {
  index: number;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
}

const MAGIC_BYTES = new TextEncoder().encode(YORU_CONTAINER_MAGIC);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const MAX_HEADER_BYTES = 16 * 1024 * 1024;
const MAX_FRAME_BYTES = 64 * 1024 * 1024;

export function sanitizeYoruFilename(rawTitle: string): string {
  const safe = String(rawTitle || 'video')
    .replace(/[\r\n\0"\\/:*?<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96);
  const base = safe || 'yoru-offline-video';
  return base.toLowerCase().endsWith(YORU_CONTAINER_EXTENSION)
    ? base
    : `${base}${YORU_CONTAINER_EXTENSION}`;
}

export function packYoruContainerHeader(metadata: YoruContainerMetadata): Uint8Array {
  const jsonBytes = textEncoder.encode(JSON.stringify(metadata));
  if (jsonBytes.byteLength > MAX_HEADER_BYTES) {
    throw new Error('YORU-ENC container header exceeds safe size limit.');
  }
  const out = new Uint8Array(16 + jsonBytes.byteLength);
  out.set(MAGIC_BYTES, 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, YORU_CONTAINER_VERSION, true);
  view.setUint32(12, jsonBytes.byteLength, true);
  out.set(jsonBytes, 16);
  return out;
}

export function encodeYoruChunkFrame(
  index: number,
  iv: Uint8Array,
  ciphertext: ArrayBuffer
): Uint8Array {
  if (iv.byteLength !== 12) {
    throw new Error('YORU-ENC frame requires a 12-byte AES-GCM IV.');
  }
  if (ciphertext.byteLength > MAX_FRAME_BYTES) {
    throw new Error('YORU-ENC encrypted frame exceeds safe limit.');
  }
  const frame = new Uint8Array(4 + 1 + 12 + 4 + ciphertext.byteLength);
  const view = new DataView(frame.buffer);
  view.setUint32(0, index >>> 0, true);
  frame[4] = 12;
  frame.set(iv, 5);
  view.setUint32(17, ciphertext.byteLength, true);
  frame.set(new Uint8Array(ciphertext), 21);
  return frame;
}

export function parseYoruContainerHeaderFromBytes(bytes: Uint8Array): YoruParsedContainerHeader {
  if (bytes.byteLength < 16) {
    throw new Error('File is too small to be a valid YORU-ENC container.');
  }
  for (let i = 0; i < MAGIC_BYTES.byteLength; i++) {
    if (bytes[i] !== MAGIC_BYTES[i]) {
      throw new Error('Invalid YORU-ENC magic header.');
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(8, true);
  if (version !== YORU_CONTAINER_VERSION) {
    throw new Error(`Unsupported YORU-ENC container version (${version}).`);
  }
  const metaLen = view.getUint32(12, true);
  if (metaLen < 2 || metaLen > MAX_HEADER_BYTES || 16 + metaLen > bytes.byteLength) {
    throw new Error('YORU-ENC container metadata is truncated or corrupted.');
  }
  const metaText = textDecoder.decode(bytes.subarray(16, 16 + metaLen));
  const metadata = JSON.parse(metaText) as YoruContainerMetadata;
  if (metadata?.format !== 'YORU-ENC' || !metadata.videoId || !metadata.wrappedKey || !Array.isArray(metadata.chunks)) {
    throw new Error('YORU-ENC container metadata is missing required fields.');
  }
  return {
    version,
    metadata,
    chunksOffset: 16 + metaLen,
  };
}

export function readYoruChunkFramesFromBytes(
  bytes: Uint8Array,
  startOffset: number
): YoruContainerChunkFrame[] {
  const frames: YoruContainerChunkFrame[] = [];
  let cursor = startOffset;
  while (cursor < bytes.byteLength) {
    if (cursor + 21 > bytes.byteLength) {
      throw new Error('YORU-ENC container ended prematurely inside chunk header.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const index = view.getUint32(cursor, true);
    const ivLen = bytes[cursor + 4];
    if (ivLen !== 12) {
      throw new Error('YORU-ENC chunk frame has an invalid IV length.');
    }
    const iv = new Uint8Array(12);
    iv.set(bytes.subarray(cursor + 5, cursor + 17));
    const cipherLen = view.getUint32(cursor + 17, true);
    if (cipherLen < 16 || cipherLen > MAX_FRAME_BYTES || cursor + 21 + cipherLen > bytes.byteLength) {
      throw new Error('YORU-ENC chunk payload is truncated or corrupted.');
    }
    const payloadSlice = bytes.slice(cursor + 21, cursor + 21 + cipherLen);
    frames.push({
      index,
      iv,
      ciphertext: payloadSlice.buffer,
    });
    cursor += 21 + cipherLen;
  }
  return frames;
}

export function packYoruContainer(
  metadata: YoruContainerMetadata,
  frames: Array<{ index: number; iv: Uint8Array; ciphertext: ArrayBuffer }>
): Uint8Array {
  const header = packYoruContainerHeader(metadata);
  const encodedFrames = frames.map((f) => encodeYoruChunkFrame(f.index, f.iv, f.ciphertext));
  const totalLen = header.byteLength + encodedFrames.reduce((sum, f) => sum + f.byteLength, 0);
  const combined = new Uint8Array(totalLen);
  combined.set(header, 0);
  let offset = header.byteLength;
  for (const frame of encodedFrames) {
    combined.set(frame, offset);
    offset += frame.byteLength;
  }
  return combined;
}
