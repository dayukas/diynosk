import type { TransmuxedSegment } from 'mux.js';
import type { MediaKind } from '../types/media';
import {
  buildProxiedMediaUrl,
  fetchStreamWithFallback,
  isHlsStreamUrl,
  OFFLINE_CACHE_NAME,
  offlineCacheBasePath,
  parseHlsPlaylistText,
  pickPreferredHlsAudioRendition,
  type OfflineVideoRecord,
} from './offlineDownloads';
import {
  createDecryptedVaultPlayback,
  decryptVaultMp4ToBlob,
  vaultGetRecord,
  type ManagedOfflinePlayback,
} from './offline';

export function sanitizeMp4Filename(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/[\r\n\0"\\/:*?<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96)
    .trim();
  if (!cleaned) return 'DIYNOSK-Video.mp4';
  return cleaned.toLowerCase().endsWith('.mp4') ? cleaned : `${cleaned}.mp4`;
}

export function buildEpisodeDownloadFilename(params: {
  title: string;
  kind: MediaKind;
  season?: number;
  episode?: number;
}): string {
  const title = String(params.title || 'DIYNOSK').trim();
  const s = Math.max(1, Math.floor(Number(params.season) || 1));
  const e = Math.max(1, Math.floor(Number(params.episode) || 1));
  const suffix =
    params.kind === 'Series'
      ? ` S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`
      : params.kind === 'Anime'
        ? ` Ep ${String(e).padStart(2, '0')}`
        : '';
  return sanitizeMp4Filename(`${title}${suffix}.mp4`);
}

function triggerAnchorDownload(href: string, filename: string, revokeAfterMs = 0): void {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (revokeAfterMs > 0) {
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(href);
      } catch {
        // ignore revoke error
      }
    }, revokeAfterMs);
  }
}

async function fetchBufferWithRetry(
  url: string,
  signal?: AbortSignal,
  cache?: Cache | null,
  decryptEntry?: (virtualPath: string) => Promise<ArrayBuffer | null>
): Promise<Uint8Array> {
  if (url.startsWith('/offline-media/')) {
    if (decryptEntry) {
      const decrypted = await decryptEntry(url);
      if (decrypted) return new Uint8Array(decrypted);
      throw new Error('Encrypted offline segment missing or unreadable.');
    }
    if (cache) {
      const cached = await cache.match(url);
      if (cached) {
        return new Uint8Array(await cached.arrayBuffer());
      }
    }
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { response: res } = await fetchStreamWithFallback(url, { signal });
      if (!res.ok) throw new Error(`Segment fetch failed (${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (err: any) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Failed to fetch video segment');
}

function looksLikeMp4InitOrFragment(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const tag = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  return tag === 'ftyp' || tag === 'styp' || tag === 'moof' || tag === 'moov';
}

export interface ExportMp4Options {
  streamUrl: string;
  downloadProxyUrl?: string;
  filename: string;
  preferredTrack?: 'sub' | 'dub';
  offlineId?: string;
  onProgress?: (percent: number, stage: string) => void;
  signal?: AbortSignal;
}

export async function exportStreamAsMp4(
  opts: ExportMp4Options
): Promise<{ mode: 'direct' | 'remux'; bytes: number }> {
  const safeName = sanitizeMp4Filename(opts.filename);

  // Fast path 1: already-saved offline copy (encrypted vault or legacy Cache API)
  let vaultPlayback: ManagedOfflinePlayback | null = null;
  if (opts.offlineId) {
    const vaultRec =
      typeof indexedDB !== 'undefined'
        ? await vaultGetRecord<OfflineVideoRecord>(opts.offlineId).catch(() => null)
        : null;
    if (vaultRec && vaultRec.encrypted && vaultRec.wrappedKeyB64 && vaultRec.keyScopeId && vaultRec.wrapIvB64) {
      if (vaultRec.streamFormat === 'mp4') {
        const blob = await decryptVaultMp4ToBlob(vaultRec, opts.onProgress, opts.signal);
        if (blob.size < 1024) {
          throw new Error('Decrypted MP4 is empty or corrupted.');
        }
        const url = URL.createObjectURL(blob);
        triggerAnchorDownload(url, safeName, 60_000);
        opts.onProgress?.(100, 'Saved MP4');
        return { mode: 'direct', bytes: blob.size };
      }
      vaultPlayback = await createDecryptedVaultPlayback(
        vaultRec,
        offlineCacheBasePath(opts.offlineId)
      );
    } else if (typeof caches !== 'undefined') {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      const base = offlineCacheBasePath(opts.offlineId);
      const offlineMp4 = await cache.match(`${base}/video`);
      if (offlineMp4) {
        opts.onProgress?.(100, 'Saving MP4');
        const blob = await offlineMp4.blob();
        const url = URL.createObjectURL(blob);
        triggerAnchorDownload(url, safeName, 60_000);
        return { mode: 'direct', bytes: blob.size };
      }
    }
  }

  const isDash =
    /\.mpd(\?|#|$)/i.test(opts.streamUrl) || /fmt=(?:dash|mpd)/i.test(opts.streamUrl);
  if (isDash) {
    throw new Error(
      'This source is a DASH (.mpd) stream and cannot be exported as a plain .mp4 file. Use Download Offline (YORU-ENC) instead.'
    );
  }
  const isWebm =
    /\.webm(\?|#|$)/i.test(opts.streamUrl) || /fmt=webm/i.test(opts.streamUrl);
  if (isWebm) {
    throw new Error(
      'This source is a WebM video and will not be renamed as .mp4. Use Download Offline (YORU-ENC) instead.'
    );
  }

  const isHls =
    Boolean(vaultPlayback) ||
    (!opts.downloadProxyUrl &&
      (isHlsStreamUrl(opts.streamUrl) || /\/api\/media\/proxy\?.*m3u8/i.test(opts.streamUrl)));

  // Fast path 2: progressive MP4 via Content-Disposition attachment proxy (zero browser memory overhead)
  if (!isHls) {
    const targetHref =
      opts.downloadProxyUrl ||
      (() => {
        const baseProxy = buildProxiedMediaUrl(opts.streamUrl);
        if (baseProxy.startsWith('/api/media/proxy')) {
          const sep = baseProxy.includes('?') ? '&' : '?';
          return `${baseProxy}${sep}download=1&filename=${encodeURIComponent(safeName)}`;
        }
        return baseProxy;
      })();

    opts.onProgress?.(100, 'Starting download');
    triggerAnchorDownload(targetHref, safeName);
    return { mode: 'direct', bytes: 0 };
  }

  try {
    // HLS path: transmux segments via mux.js into a single playable .mp4 Blob
    opts.onProgress?.(2, 'Reading stream playlist…');
    const cache =
      !vaultPlayback && opts.offlineId && typeof caches !== 'undefined'
        ? await caches.open(OFFLINE_CACHE_NAME)
        : null;
    const decryptEntry = vaultPlayback?.decryptEntry;

    const readPlaylistText = async (url: string): Promise<string> => {
      if (url.startsWith('/offline-media/')) {
        if (decryptEntry) {
          const buf = await decryptEntry(url);
          if (!buf) throw new Error('Encrypted offline playlist missing.');
          return new TextDecoder('utf-8').decode(buf);
        }
        if (cache) {
          const m = await cache.match(url);
          if (m) return m.text();
        }
      }
      const { response: res } = await fetchStreamWithFallback(url, { signal: opts.signal });
      if (!res.ok) {
        if (res.status === 403 || res.status === 401) {
          throw new Error('This server blocked downloads (403). Try another server or mirror.');
        }
        throw new Error(`Could not fetch stream manifest (${res.status})`);
      }
      return res.text();
    };

    let manifestUrl = opts.offlineId
      ? `${offlineCacheBasePath(opts.offlineId)}/index.m3u8`
      : opts.streamUrl;
    let parsed = parseHlsPlaylistText(await readPlaylistText(manifestUrl), manifestUrl);
    let parsedAudio: ReturnType<typeof parseHlsPlaylistText> | null = null;

    if (parsed.isMaster && parsed.variants.length > 0) {
      const pickedVariant =
        parsed.variants.find((v) => v.height > 0 && v.height <= 1080) || parsed.variants[0];
      const pickedAudio = pickPreferredHlsAudioRendition(
        parsed.audioRenditions,
        opts.preferredTrack || 'sub',
        pickedVariant.audioGroupId
      );
      manifestUrl = pickedVariant.url;
      const [varText, audText] = await Promise.all([
        readPlaylistText(manifestUrl),
        pickedAudio ? readPlaylistText(pickedAudio.uri) : Promise.resolve(''),
      ]);
      parsed = parseHlsPlaylistText(varText, manifestUrl);
      if (audText && pickedAudio) {
        parsedAudio = parseHlsPlaylistText(audText, pickedAudio.uri);
      }
    }

    const videoSegs = parsed.segments;
    if (!videoSegs.length) {
      throw new Error('This stream did not expose downloadable segments.');
    }

    const audioSegs = parsedAudio?.segments || [];

    // Probe first segment or #EXT-X-MAP to see if already fMP4
    if (parsed.initSegmentUrl) {
      const parts: BlobPart[] = [];
      const initBuf = await fetchBufferWithRetry(parsed.initSegmentUrl, opts.signal, cache, decryptEntry);
      parts.push(initBuf as BlobPart);
      let totalBytes = initBuf.byteLength;
      const batchSize = 4;
      for (let start = 0; start < videoSegs.length; start += batchSize) {
        if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const batch = videoSegs.slice(start, start + batchSize);
        const bufs = await Promise.all(
          batch.map((seg) => fetchBufferWithRetry(seg.url, opts.signal, cache, decryptEntry))
        );
        for (const b of bufs) {
          parts.push(b as BlobPart);
          totalBytes += b.byteLength;
        }
        opts.onProgress?.(
          Math.min(98, Math.round(((start + batch.length) / videoSegs.length) * 100)),
          `Downloading ${start + batch.length}/${videoSegs.length}`
        );
      }
      const blob = new Blob(parts, { type: 'video/mp4' });
      triggerAnchorDownload(URL.createObjectURL(blob), safeName, 60_000);
      opts.onProgress?.(100, 'Saved MP4');
      return { mode: 'direct', bytes: totalBytes };
    }

    // Standard MPEG-TS HLS -> MP4 transmuxing via mux.js
    const muxMod = await import('mux.js');
    const muxjs = (muxMod as any).default || muxMod;
    const transmuxer = new muxjs.mp4.Transmuxer({ remux: true });
    const mp4Chunks: BlobPart[] = [];
    let wroteInit = false;
    let totalMp4Bytes = 0;

    transmuxer.on('data', (segment: TransmuxedSegment) => {
      if (!wroteInit && segment.initSegment?.byteLength) {
        const copy = new Uint8Array(segment.initSegment);
        mp4Chunks.push(copy);
        totalMp4Bytes += copy.byteLength;
        wroteInit = true;
      }
      if (segment.data?.byteLength) {
        const copy = new Uint8Array(segment.data);
        mp4Chunks.push(copy);
        totalMp4Bytes += copy.byteLength;
      }
    });

    const batchSize = 4;
    for (let start = 0; start < videoSegs.length; start += batchSize) {
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const batchEnd = Math.min(videoSegs.length, start + batchSize);

      const tasks: Array<Promise<{ v: Uint8Array; a?: Uint8Array }>> = [];
      for (let idx = start; idx < batchEnd; idx++) {
        tasks.push(
          (async () => {
            const vPromise = fetchBufferWithRetry(videoSegs[idx].url, opts.signal, cache, decryptEntry);
            const aPromise =
              idx < audioSegs.length
                ? fetchBufferWithRetry(audioSegs[idx].url, opts.signal, cache, decryptEntry)
                : Promise.resolve(undefined);
            const [v, a] = await Promise.all([vPromise, aPromise]);
            return { v, a };
          })()
        );
      }

      const pairs = await Promise.all(tasks);
      for (let j = 0; j < pairs.length; j++) {
        const { v, a } = pairs[j];
        if (start === 0 && j === 0 && looksLikeMp4InitOrFragment(v)) {
          mp4Chunks.push(v as BlobPart);
          totalMp4Bytes += v.byteLength;
          continue;
        }
        transmuxer.push(v);
        if (a) transmuxer.push(a);
      }

      // Flush regularly when combined mux or single mux to avoid holding all uncompressed GOPs in mux.js
      transmuxer.flush();

      const pct = Math.min(97, Math.max(3, Math.round((batchEnd / videoSegs.length) * 97)));
      opts.onProgress?.(pct, `Building MP4 · ${pct}%`);
    }

    transmuxer.flush();

    if (totalMp4Bytes < 1024) {
      throw new Error('Could not build a playable MP4 from this stream.');
    }

    opts.onProgress?.(99, 'Preparing MP4 download…');
    const mp4Blob = new Blob(mp4Chunks, { type: 'video/mp4' });
    const blobUrl = URL.createObjectURL(mp4Blob);
    triggerAnchorDownload(blobUrl, safeName, 60_000);
    opts.onProgress?.(100, 'MP4 saved');
    return { mode: 'remux', bytes: mp4Blob.size };
  } finally {
    vaultPlayback?.revoke();
  }
}
