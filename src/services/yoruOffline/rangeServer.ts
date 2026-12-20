/**
 * Virtual HTTP Range & manifest decryption server for `/__yoru_offline__/media/<VIDEO_ID>/...`.
 *
 * Called directly by the Service Worker (`src/sw.ts`) AND directly testable in Node.js.
 *
 * Features:
 * - Full HTTP `206 Partial Content` support (`Content-Range`, `Content-Length`,
 *   `Accept-Ranges: bytes`, `Content-Type`) for progressive encrypted MP4/WebM.
 * - Handles ranges inside a single chunk, spanning multiple encrypted chunks,
 *   open-ended ranges (`bytes=start-`), suffix ranges (`bytes=-N`), and `416`.
 * - Decrypts ONLY the encrypted chunks covering the requested byte range so
 *   seeking/scrubbing never loads the whole video into RAM.
 * - Serves local encrypted HLS playlists/segments and DASH MPD/init/media/audio
 *   segments with zero network requests.
 */

import { restoreYoruCipherContext, type YoruCipherContext } from './crypto';
import { getYoruStorageDriver, type YoruStorageDriver } from './storage';
import {
  YORU_OFFLINE_ROUTE_PREFIX,
  type YoruChunkRecord,
  type YoruVideoRecord,
} from './types';

export interface ParsedByteRange {
  start: number;
  end: number;
}

export function parseHttpRangeHeader(
  rangeHeader: string | null,
  totalSize: number
): ParsedByteRange | 'unsatisfiable' | null {
  if (!rangeHeader || !rangeHeader.trim()) return null;
  if (totalSize <= 0) return 'unsatisfiable';
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return 'unsatisfiable';

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'unsatisfiable';

  // Suffix range: bytes=-N (last N bytes)
  if (!rawStart && rawEnd) {
    const suffixLen = Number(rawEnd);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return 'unsatisfiable';
    const start = Math.max(0, totalSize - suffixLen);
    return { start, end: totalSize - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) {
    return 'unsatisfiable';
  }

  if (!rawEnd) {
    return { start, end: totalSize - 1 };
  }

  const end = Number(rawEnd);
  if (!Number.isFinite(end) || end < start) return 'unsatisfiable';
  return { start, end: Math.min(end, totalSize - 1) };
}

export function parseYoruVirtualPath(
  pathname: string
): { videoId: string; entryKey: string } | null {
  if (!pathname.startsWith(YORU_OFFLINE_ROUTE_PREFIX)) return null;
  const rest = pathname.slice(YORU_OFFLINE_ROUTE_PREFIX.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0) {
    const videoId = decodeURIComponent(rest);
    return videoId ? { videoId, entryKey: 'video' } : null;
  }
  const videoId = decodeURIComponent(rest.slice(0, slashIdx));
  const entryKey = rest.slice(slashIdx + 1).replace(/^\/+/, '');
  if (!videoId) return null;
  return { videoId, entryKey: entryKey || 'video' };
}

interface CipherCacheEntry {
  wrappedKeyB64: string;
  cipher: YoruCipherContext;
}

const cipherCache = new Map<string, CipherCacheEntry>();

export function evictYoruCipherCache(videoId?: string): void {
  if (videoId) cipherCache.delete(videoId);
  else cipherCache.clear();
}

async function getCipherForVideo(video: YoruVideoRecord): Promise<YoruCipherContext> {
  if (!video.wrappedKey) {
    throw new Error('Missing encryption key metadata for this offline video.');
  }
  const cached = cipherCache.get(video.id);
  if (cached && cached.wrappedKeyB64 === video.wrappedKey.wrappedKeyB64) {
    return cached.cipher;
  }
  const cipher = await restoreYoruCipherContext(video.id, video.wrappedKey, video.containerVersion || 1);
  cipherCache.set(video.id, { wrappedKeyB64: video.wrappedKey.wrappedKeyB64, cipher });
  return cipher;
}

function buildSortedVideoChunks(chunks: YoruChunkRecord[]): Array<YoruChunkRecord & { byteStart: number; byteEnd: number }> {
  const videoChunks = chunks
    .filter((c) => c.kind === 'video-chunk')
    .sort((a, b) => a.index - b.index);

  let cursor = 0;
  return videoChunks.map((c) => {
    const start = typeof c.byteStart === 'number' ? c.byteStart : cursor;
    const end = typeof c.byteEnd === 'number' ? c.byteEnd : start + c.plainBytes - 1;
    cursor = end + 1;
    return { ...c, byteStart: start, byteEnd: end };
  });
}

async function serveProgressiveRange(params: {
  driver: YoruStorageDriver;
  video: YoruVideoRecord;
  request: Request;
  allowUnverified?: boolean;
}): Promise<Response> {
  const { driver, video, request } = params;
  const allChunks = await driver.listChunkMetas(video.id);
  const videoChunks = buildSortedVideoChunks(allChunks);
  if (!videoChunks.length) {
    return new Response('Offline video chunks are missing.', { status: 404 });
  }

  const totalBytes = videoChunks[videoChunks.length - 1].byteEnd + 1;
  const contentType = video.mimeType || (video.streamFormat === 'webm' ? 'video/webm' : 'video/mp4');
  const baseHeaders: Record<string, string> = {
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
    'Cache-Control': 'no-store, private',
    'X-Yoru-Offline': 'YORU-ENC',
  };

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Length': String(totalBytes),
      },
    });
  }

  const rangeHeader = request.headers.get('range');
  const parsedRange = parseHttpRangeHeader(rangeHeader, totalBytes);

  if (parsedRange === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes */${totalBytes}`,
      },
    });
  }

  const start = parsedRange ? parsedRange.start : 0;
  const end = parsedRange ? parsedRange.end : totalBytes - 1;
  const responseLen = end - start + 1;
  const cipher = await getCipherForVideo(video);

  const coveringChunks = videoChunks.filter((c) => c.byteEnd >= start && c.byteStart <= end);
  if (!coveringChunks.length) {
    return new Response('Requested range missing from encrypted store.', { status: 500 });
  }

  // Stream chunks one-by-one so large full-file 200 responses stay low-memory
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const chunk of coveringChunks) {
          const ciphertext = await driver.readChunkCiphertext(chunk);
          if (!ciphertext) {
            throw new Error(`Missing encrypted chunk ${chunk.key}`);
          }
          const plaintext = await cipher.decryptChunk(chunk.key, chunk.iv, ciphertext, chunk.sha256);
          const sliceStart = Math.max(0, start - chunk.byteStart);
          const sliceEnd = Math.min(plaintext.byteLength, end - chunk.byteStart + 1);
          if (sliceEnd > sliceStart) {
            // Emit exact copy so downstream buffers never alias detached memory
            const out = new Uint8Array(sliceEnd - sliceStart);
            out.set(plaintext.subarray(sliceStart, sliceEnd));
            controller.enqueue(out);
          }
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });

  if (parsedRange) {
    return new Response(stream, {
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${totalBytes}`,
        'Content-Length': String(responseLen),
      },
    });
  }

  return new Response(stream, {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': String(totalBytes),
    },
  });
}

async function serveSingleEncryptedEntry(params: {
  driver: YoruStorageDriver;
  video: YoruVideoRecord;
  entryKey: string;
  request: Request;
}): Promise<Response> {
  const { driver, video, entryKey, request } = params;
  const meta = await driver.getChunkMeta(video.id, entryKey);
  if (!meta) {
    return new Response('Encrypted offline asset not found.', { status: 404 });
  }

  const baseHeaders: Record<string, string> = {
    'Content-Type': meta.contentType || 'application/octet-stream',
    'Cache-Control': 'no-store, private',
    'Accept-Ranges': 'bytes',
    'X-Yoru-Offline': 'YORU-ENC',
  };

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(meta.plainBytes) },
    });
  }

  const ciphertext = await driver.readChunkCiphertext(meta);
  if (!ciphertext) {
    return new Response('Encrypted asset payload is missing.', { status: 404 });
  }

  const cipher = await getCipherForVideo(video);
  const plaintext = await cipher.decryptChunk(meta.key, meta.iv, ciphertext, meta.sha256);

  const rangeHeader = request.headers.get('range');
  const parsedRange = parseHttpRangeHeader(rangeHeader, plaintext.byteLength);
  if (parsedRange === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...baseHeaders, 'Content-Range': `bytes */${plaintext.byteLength}` },
    });
  }

  if (parsedRange) {
    const slice = plaintext.slice(parsedRange.start, parsedRange.end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes ${parsedRange.start}-${parsedRange.end}/${plaintext.byteLength}`,
        'Content-Length': String(slice.byteLength),
      },
    });
  }

  const body = new Uint8Array(plaintext.byteLength);
  body.set(plaintext);
  return new Response(body, {
    status: 200,
    headers: { ...baseHeaders, 'Content-Length': String(body.byteLength) },
  });
}

export async function handleYoruOfflineRequest(
  request: Request,
  options?: { driver?: YoruStorageDriver; allowUnverified?: boolean }
): Promise<Response> {
  const driver = options?.driver || getYoruStorageDriver();
  let pathname = '';
  try {
    pathname = new URL(request.url, 'http://localhost').pathname;
  } catch {
    return new Response('Invalid offline URL.', { status: 400 });
  }

  const parsed = parseYoruVirtualPath(pathname);
  if (!parsed) {
    return new Response('Not found.', { status: 404 });
  }

  const video = await driver.getVideo(parsed.videoId);
  if (!video) {
    return new Response('Offline video not found.', { status: 404 });
  }

  // Allow poster preview even while downloading/paused
  if (parsed.entryKey === 'poster') {
    return serveSingleEncryptedEntry({ driver, video, entryKey: 'poster', request });
  }

  // Strict completion gate: never play incomplete or unverified downloads
  if (!options?.allowUnverified && video.status !== 'completed') {
    return new Response('Offline video is not verified as completed.', { status: 409 });
  }

  try {
    if (
      (video.streamFormat === 'mp4' || video.streamFormat === 'webm') &&
      (parsed.entryKey === 'video' || parsed.entryKey === video.masterManifestKey)
    ) {
      return await serveProgressiveRange({
        driver,
        video,
        request,
        allowUnverified: options?.allowUnverified,
      });
    }

    return await serveSingleEncryptedEntry({
      driver,
      video,
      entryKey: parsed.entryKey,
      request,
    });
  } catch (err: any) {
    return new Response(err?.message || 'Failed to decrypt offline media.', {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}
