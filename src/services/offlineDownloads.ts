import { useEffect, useState } from 'react';
import type { MediaKind } from '../types/media';

export type OfflineDownloadStatus = 'downloading' | 'completed' | 'failed';
export type OfflineStreamFormat = 'mp4' | 'hls';

export interface OfflineSubtitleCue {
  start: number;
  end: number;
  text: string;
}

export interface OfflineVideoRecord {
  id: string;
  watchIdentity: string;
  title: string;
  kind: MediaKind;
  format?: string;
  season: number;
  episode: number;
  episodeLabel: string;
  poster: string;
  year: string;
  genres: string[];
  quality: string;
  streamFormat: OfflineStreamFormat;
  sourceLabel: string;
  status: OfflineDownloadStatus;
  bytesDownloaded: number;
  totalBytes: number;
  progressPercent: number;
  durationSeconds: number;
  subtitleCues?: OfflineSubtitleCue[];
  createdAt: number;
  completedAt?: number;
  error?: string;
}

export interface OfflineStorageEstimate {
  usageBytes: number;
  quotaBytes: number;
  downloadsBytes: number;
}

const DB_NAME = 'diynosk-offline-db';
const DB_VERSION = 1;
const STORE_NAME = 'downloads';
export const OFFLINE_CACHE_NAME = 'diynosk-offline-videos-v1';

const activeControllers = new Map<string, AbortController>();
const listeners = new Set<(records: OfflineVideoRecord[]) => void>();
let cachedRecords: OfflineVideoRecord[] = [];
let dbInitPromise: Promise<IDBDatabase | null> | null = null;

export function buildOfflineDownloadId(
  watchIdentity: string,
  season: number,
  episode: number
): string {
  const s = Math.max(1, Math.floor(Number(season) || 1));
  const e = Math.max(1, Math.floor(Number(episode) || 1));
  return `${watchIdentity}::${s}:${e}`;
}

export function offlineCacheBasePath(downloadId: string): string {
  return `/offline-media/v1/${encodeURIComponent(downloadId)}`;
}

export function isHlsStreamUrl(url: string): boolean {
  const clean = String(url || '').trim();
  if (!clean) return false;
  if (/\.m3u8(\?|#|$)/i.test(clean)) return true;
  const qIdx = clean.indexOf('?');
  if (qIdx !== -1) {
    try {
      const qs = new URLSearchParams(clean.slice(qIdx + 1));
      if (qs.get('fmt') === 'hls') return true;
      const target = qs.get('url');
      if (target && /\.m3u8(\?|#|$)/i.test(target)) return true;
    } catch {
      // ignore query parse error
    }
  }
  return false;
}

export function buildProxiedMediaUrl(url: string): string {
  const clean = String(url || '').trim();
  if (!clean) return '';
  if (
    clean.startsWith('/api/media/proxy') ||
    clean.startsWith('/offline-media/') ||
    clean.startsWith('blob:')
  ) {
    return clean;
  }
  if (typeof window !== 'undefined' && clean.startsWith(`${window.location.origin}/api/media/proxy`)) {
    return clean.slice(window.location.origin.length);
  }
  return `/api/media/proxy?url=${encodeURIComponent(clean)}`;
}

export function formatBytesCompact(bytes: number): string {
  const val = Math.max(0, Number(bytes) || 0);
  if (val < 1024) return `${val} B`;
  if (val < 1024 * 1024) return `${(val / 1024).toFixed(0)} KB`;
  if (val < 1024 * 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(1)} MB`;
  return `${(val / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export interface HlsVariantChoice {
  url: string;
  bandwidth: number;
  height: number;
  label: string;
  audioGroupId?: string;
}

export interface HlsAudioRendition {
  groupId: string;
  name: string;
  language: string;
  isDefault: boolean;
  autoselect: boolean;
  uri: string;
  lineIndex: number;
}

export interface ParsedHlsPlaylist {
  isMaster: boolean;
  variants: HlsVariantChoice[];
  audioRenditions: HlsAudioRendition[];
  initSegmentUrl: string | null;
  segments: Array<{ url: string; lineIndex: number }>;
  lines: string[];
}

function resolveHlsUri(rawUri: string, baseUrl: string): string {
  const trimmed = String(rawUri || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/media/proxy') || trimmed.startsWith('/offline-media/')) {
    return trimmed;
  }
  const syntheticOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://diynosk.local';
  const normalizedBase = /^https?:\/\//i.test(baseUrl)
    ? baseUrl
    : new URL(baseUrl, syntheticOrigin).href;
  const resolved = new URL(trimmed, normalizedBase).href;
  if (resolved.startsWith(`${syntheticOrigin}/api/media/proxy`)) {
    return resolved.slice(syntheticOrigin.length);
  }
  if (resolved.startsWith(`${syntheticOrigin}/offline-media/`)) {
    return resolved.slice(syntheticOrigin.length);
  }
  return resolved;
}

function parseHlsAttr(line: string, key: string): string {
  const quoted = line.match(new RegExp(`${key}="([^"]*)"`, 'i'));
  if (quoted) return quoted[1];
  const bare = line.match(new RegExp(`${key}=([^,\\s]+)`, 'i'));
  return bare ? bare[1] : '';
}

export function pickPreferredHlsAudioRendition(
  renditions: HlsAudioRendition[],
  preferredTrack: 'sub' | 'dub' = 'sub',
  audioGroupId?: string
): HlsAudioRendition | null {
  const withUri = renditions.filter((r) => Boolean(r.uri));
  if (!withUri.length) return null;
  const scoped = audioGroupId ? withUri.filter((r) => !r.groupId || r.groupId === audioGroupId) : withUri;
  const pool = scoped.length ? scoped : withUri;

  if (preferredTrack === 'dub') {
    const en = pool.find((r) => /^(en|eng|english)/i.test(r.language) || /\benglish\b/i.test(r.name));
    if (en) return en;
  } else {
    const ja = pool.find(
      (r) =>
        /^(ja|jp|jpn|japanese|orig|original)/i.test(r.language) ||
        /\b(japanese|original|sub)\b/i.test(r.name)
    );
    if (ja) return ja;
  }

  return pool.find((r) => r.isDefault) || pool.find((r) => r.autoselect) || pool[0];
}

export function parseHlsPlaylistText(text: string, baseUrl: string): ParsedHlsPlaylist {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const variants: HlsVariantChoice[] = [];
  const audioRenditions: HlsAudioRendition[] = [];
  const segments: Array<{ url: string; lineIndex: number }> = [];
  let initSegmentUrl: string | null = null;
  let isMaster = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-MEDIA:')) {
      const mediaType = parseHlsAttr(line, 'TYPE').toUpperCase();
      if (mediaType === 'AUDIO') {
        const rawUri = parseHlsAttr(line, 'URI');
        if (rawUri) {
          try {
            const uri = resolveHlsUri(rawUri, baseUrl);
            audioRenditions.push({
              groupId: parseHlsAttr(line, 'GROUP-ID'),
              name: parseHlsAttr(line, 'NAME') || 'Audio',
              language: parseHlsAttr(line, 'LANGUAGE').toLowerCase(),
              isDefault: parseHlsAttr(line, 'DEFAULT').toUpperCase() === 'YES',
              autoselect: parseHlsAttr(line, 'AUTOSELECT').toUpperCase() === 'YES',
              uri,
              lineIndex: i,
            });
          } catch {
            // skip malformed audio URI
          }
        }
      }
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      isMaster = true;
      const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
      const resMatch = line.match(/RESOLUTION=\d+x(\d+)/i);
      const bandwidth = bwMatch ? Number(bwMatch[1]) : 0;
      const height = resMatch ? Number(resMatch[1]) : 0;
      const audioGroupId = parseHlsAttr(line, 'AUDIO') || undefined;
      const nextLine = lines[i + 1]?.trim();
      if (nextLine && !nextLine.startsWith('#')) {
        try {
          const resolved = resolveHlsUri(nextLine, baseUrl);
          variants.push({
            url: resolved,
            bandwidth,
            height,
            label: height ? `${height}p` : `${Math.round(bandwidth / 1000)}k`,
            ...(audioGroupId ? { audioGroupId } : {}),
          });
        } catch {
          // skip invalid variant URL
        }
      }
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const uriMatch = line.match(/URI="([^"]+)"/i);
      if (uriMatch?.[1]) {
        try {
          initSegmentUrl = resolveHlsUri(uriMatch[1], baseUrl);
        } catch {
          // ignore
        }
      }
      continue;
    }

    if (!line.startsWith('#')) {
      if (!isMaster) {
        try {
          segments.push({ url: resolveHlsUri(line, baseUrl), lineIndex: i });
        } catch {
          // skip invalid segment URL
        }
      }
    }
  }

  variants.sort((a, b) => (b.height || b.bandwidth) - (a.height || a.bandwidth));
  return { isMaster, variants, audioRenditions, initSegmentUrl, segments, lines };
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbInitPromise) return dbInitPromise;
  dbInitPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbInitPromise;
}

async function readAllRecordsFromDb(): Promise<OfflineVideoRecord[]> {
  const db = await openOfflineDb();
  if (!db) return cachedRecords;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const list = Array.isArray(req.result) ? (req.result as OfflineVideoRecord[]) : [];
        list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        cachedRecords = list;
        resolve(list);
      };
      req.onerror = () => resolve(cachedRecords);
    } catch {
      resolve(cachedRecords);
    }
  });
}

async function putRecordInDb(record: OfflineVideoRecord): Promise<void> {
  const nextList = [record, ...cachedRecords.filter((r) => r.id !== record.id)].sort(
    (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
  );
  cachedRecords = nextList;
  for (const fn of listeners) fn(nextList);

  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function removeRecordFromDb(id: string): Promise<void> {
  const nextList = cachedRecords.filter((r) => r.id !== id);
  cachedRecords = nextList;
  for (const fn of listeners) fn(nextList);

  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function deleteCachedFilesForId(downloadId: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    const prefix = offlineCacheBasePath(downloadId);
    const keys = await cache.keys();
    await Promise.all(
      keys
        .filter((req) => {
          try {
            return new URL(req.url).pathname.startsWith(prefix);
          } catch {
            return false;
          }
        })
        .map((req) => cache.delete(req))
    );
  } catch {
    // ignore cache cleanup error
  }
}

export async function listOfflineDownloads(): Promise<OfflineVideoRecord[]> {
  const list = await readAllRecordsFromDb();
  let changed = false;
  // Clean up orphaned 'downloading' records from previous closed sessions
  for (const rec of list) {
    if (rec.status === 'downloading' && !activeControllers.has(rec.id)) {
      rec.status = 'failed';
      rec.error = 'Download interrupted when app closed.';
      changed = true;
      void putRecordInDb(rec);
    }
  }
  if (!changed) {
    for (const fn of listeners) fn(list);
  }
  return list;
}

export function subscribeOfflineDownloads(
  listener: (records: OfflineVideoRecord[]) => void
): () => void {
  listeners.add(listener);
  listener(cachedRecords);
  void listOfflineDownloads();
  return () => {
    listeners.delete(listener);
  };
}

export function useOfflineDownloads(): OfflineVideoRecord[] {
  const [records, setRecords] = useState<OfflineVideoRecord[]>(cachedRecords);
  useEffect(() => {
    return subscribeOfflineDownloads(setRecords);
  }, []);
  return records;
}

export async function deleteOfflineDownload(id: string): Promise<void> {
  const ctrl = activeControllers.get(id);
  if (ctrl) {
    ctrl.abort();
    activeControllers.delete(id);
  }
  await Promise.all([removeRecordFromDb(id), deleteCachedFilesForId(id)]);
}

export async function cancelOfflineDownload(id: string): Promise<void> {
  await deleteOfflineDownload(id);
}

export async function clearAllOfflineDownloads(): Promise<void> {
  for (const ctrl of activeControllers.values()) {
    ctrl.abort();
  }
  activeControllers.clear();
  cachedRecords = [];
  for (const fn of listeners) fn([]);

  const db = await openOfflineDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  if (typeof caches !== 'undefined') {
    await caches.delete(OFFLINE_CACHE_NAME).catch(() => {});
  }
}

export async function getOfflineStorageEstimate(): Promise<OfflineStorageEstimate> {
  const records = await readAllRecordsFromDb();
  const downloadsBytes = records
    .filter((r) => r.status === 'completed')
    .reduce((sum, r) => sum + Math.max(0, Number(r.bytesDownloaded) || 0), 0);

  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      return {
        usageBytes: Number(est.usage || downloadsBytes),
        quotaBytes: Number(est.quota || 0),
        downloadsBytes,
      };
    } catch {
      // ignore storage estimate error
    }
  }
  return {
    usageBytes: downloadsBytes,
    quotaBytes: 0,
    downloadsBytes,
  };
}

export async function startOfflineDownload(params: {
  watchIdentity: string;
  title: string;
  kind: MediaKind;
  format?: string;
  season: number;
  episode: number;
  episodeLabel: string;
  poster: string;
  year: string;
  genres: string[];
  streamUrl: string;
  preferredTrack?: 'sub' | 'dub';
  quality?: string;
  sourceLabel?: string;
  durationSeconds?: number;
  subtitleCues?: OfflineSubtitleCue[];
}): Promise<OfflineVideoRecord> {
  if (typeof caches === 'undefined') {
    throw new Error('Offline storage is unavailable in this browser.');
  }

  const id = buildOfflineDownloadId(params.watchIdentity, params.season, params.episode);
  const existingCtrl = activeControllers.get(id);
  if (existingCtrl) {
    existingCtrl.abort();
  }

  const controller = new AbortController();
  activeControllers.set(id, controller);
  const basePath = offlineCacheBasePath(id);
  const hlsMode = isHlsStreamUrl(params.streamUrl) || /\/api\/media\/proxy\?.*m3u8/i.test(params.streamUrl);

  let record: OfflineVideoRecord = {
    id,
    watchIdentity: params.watchIdentity,
    title: params.title,
    kind: params.kind,
    format: params.format,
    season: Math.max(1, Math.floor(Number(params.season) || 1)),
    episode: Math.max(1, Math.floor(Number(params.episode) || 1)),
    episodeLabel: params.episodeLabel,
    poster: params.poster,
    year: params.year,
    genres: params.genres || [],
    quality: params.quality || 'HD',
    streamFormat: hlsMode ? 'hls' : 'mp4',
    sourceLabel: params.sourceLabel || 'Direct Stream',
    status: 'downloading',
    bytesDownloaded: 0,
    totalBytes: 0,
    progressPercent: 0,
    durationSeconds: Number(params.durationSeconds) || 0,
    subtitleCues: params.subtitleCues?.length ? params.subtitleCues : undefined,
    createdAt: Date.now(),
  };

  await deleteCachedFilesForId(id);
  await putRecordInDb(record);

  const updateRecord = async (patch: Partial<OfflineVideoRecord>) => {
    record = { ...record, ...patch };
    await putRecordInDb(record);
  };

  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);

    // Best-effort cache poster image for offline card display
    if (params.poster) {
      void fetch(params.poster, { signal: controller.signal })
        .then((imgRes) => {
          if (imgRes.ok) {
            return cache.put(`${basePath}/poster`, imgRes.clone());
          }
        })
        .catch(() => {});
    }

    if (hlsMode) {
      let playlistUrl = params.streamUrl;
      const firstRes = await fetch(buildProxiedMediaUrl(playlistUrl), { signal: controller.signal });
      if (!firstRes.ok) throw new Error(`Could not fetch stream manifest (${firstRes.status}).`);
      const playlistText = await firstRes.text();
      let parsed = parseHlsPlaylistText(playlistText, playlistUrl);
      let pickedVariant: HlsVariantChoice | null = null;
      let pickedAudio: HlsAudioRendition | null = null;
      let parsedAudio: ParsedHlsPlaylist | null = null;

      if (parsed.isMaster && parsed.variants.length > 0) {
        pickedVariant =
          parsed.variants.find((v) => v.height > 0 && v.height <= 1080) || parsed.variants[0];
        pickedAudio = pickPreferredHlsAudioRendition(
          parsed.audioRenditions,
          params.preferredTrack || 'sub',
          pickedVariant.audioGroupId
        );
        playlistUrl = pickedVariant.url;
        const [varRes, audioRes] = await Promise.all([
          fetch(buildProxiedMediaUrl(playlistUrl), { signal: controller.signal }),
          pickedAudio
            ? fetch(buildProxiedMediaUrl(pickedAudio.uri), { signal: controller.signal })
            : Promise.resolve(null),
        ]);
        if (!varRes.ok) throw new Error(`Could not fetch quality playlist (${varRes.status}).`);
        const varText = await varRes.text();
        parsed = parseHlsPlaylistText(varText, playlistUrl);
        if (pickedVariant.label && !params.quality) {
          record.quality = pickedVariant.label;
        }
        if (audioRes && audioRes.ok && pickedAudio) {
          const audText = await audioRes.text();
          parsedAudio = parseHlsPlaylistText(audText, pickedAudio.uri);
        }
      }

      if (parsed.segments.length === 0) {
        throw new Error('HLS playlist had no downloadable segments.');
      }

      let totalBytes = 0;
      const cacheMediaPlaylistSegments = async (
        mediaParsed: ParsedHlsPlaylist,
        segPrefix: string,
        initPathSuffix: string,
        progressBase: number,
        progressSpan: number
      ): Promise<string> => {
        const rewrittenLines = [...mediaParsed.lines];

        if (mediaParsed.initSegmentUrl) {
          const initRes = await fetch(buildProxiedMediaUrl(mediaParsed.initSegmentUrl), {
            signal: controller.signal,
          });
          if (!initRes.ok) throw new Error('Failed to fetch stream initialization segment.');
          const initBuf = await initRes.arrayBuffer();
          totalBytes += initBuf.byteLength;
          const initPath = `${basePath}/${initPathSuffix}`;
          await cache.put(
            initPath,
            new Response(initBuf, {
              headers: { 'Content-Type': initRes.headers.get('content-type') || 'video/mp4' },
            })
          );
          for (let i = 0; i < rewrittenLines.length; i++) {
            if (rewrittenLines[i].startsWith('#EXT-X-MAP:')) {
              rewrittenLines[i] = rewrittenLines[i].replace(/URI="[^"]+"/i, `URI="${initPath}"`);
            }
          }
        }

        const batchSize = 4;
        let doneCount = 0;
        const totalSegments = mediaParsed.segments.length;

        for (let start = 0; start < totalSegments; start += batchSize) {
          if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const batch = mediaParsed.segments.slice(start, start + batchSize);
          await Promise.all(
            batch.map(async (seg, offset) => {
              const idx = start + offset;
              const segRes = await fetch(buildProxiedMediaUrl(seg.url), {
                signal: controller.signal,
              });
              if (!segRes.ok) throw new Error(`Segment ${idx + 1} failed (${segRes.status}).`);
              const segBuf = await segRes.arrayBuffer();
              totalBytes += segBuf.byteLength;
              const segPath = `${basePath}/${segPrefix}-${idx}`;
              await cache.put(
                segPath,
                new Response(segBuf, {
                  headers: {
                    'Content-Type': segRes.headers.get('content-type') || 'video/mp2t',
                  },
                })
              );
              rewrittenLines[seg.lineIndex] = segPath;
              doneCount++;
            })
          );

          await updateRecord({
            bytesDownloaded: totalBytes,
            progressPercent: Math.min(
              99,
              Math.round(progressBase + (doneCount / totalSegments) * progressSpan)
            ),
          });
        }

        return rewrittenLines.join('\n');
      };

      if (parsedAudio && parsedAudio.segments.length > 0 && pickedAudio) {
        const videoPlaylistText = await cacheMediaPlaylistSegments(parsed, 'seg', 'init', 0, 75);
        const audioPlaylistText = await cacheMediaPlaylistSegments(
          parsedAudio,
          'aud-seg',
          'aud-init',
          75,
          24
        );
        await cache.put(
          `${basePath}/video.m3u8`,
          new Response(videoPlaylistText, {
            headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
          })
        );
        await cache.put(
          `${basePath}/audio.m3u8`,
          new Response(audioPlaylistText, {
            headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
          })
        );
        const groupId = pickedAudio.groupId || 'aud';
        const bw = pickedVariant?.bandwidth || 1500000;
        const resTag = pickedVariant?.height
          ? `,RESOLUTION=${Math.round((pickedVariant.height * 16) / 9)}x${pickedVariant.height}`
          : '';
        const localMaster = [
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="${groupId}",NAME="${pickedAudio.name || 'Audio'}",LANGUAGE="${pickedAudio.language || 'und'}",DEFAULT=YES,AUTOSELECT=YES,URI="${basePath}/audio.m3u8"`,
          `#EXT-X-STREAM-INF:BANDWIDTH=${bw}${resTag},AUDIO="${groupId}"`,
          `${basePath}/video.m3u8`,
        ].join('\n');
        await cache.put(
          `${basePath}/index.m3u8`,
          new Response(localMaster, {
            headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
          })
        );
      } else {
        const mediaPlaylistText = await cacheMediaPlaylistSegments(parsed, 'seg', 'init', 0, 99);
        await cache.put(
          `${basePath}/index.m3u8`,
          new Response(mediaPlaylistText, {
            headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
          })
        );
      }

      await updateRecord({
        status: 'completed',
        bytesDownloaded: totalBytes,
        totalBytes,
        progressPercent: 100,
        completedAt: Date.now(),
      });
    } else {
      const res = await fetch(buildProxiedMediaUrl(params.streamUrl), {
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Download failed (${res.status}).`);
      const contentType = res.headers.get('content-type') || 'video/mp4';
      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength > 0) {
        await updateRecord({ totalBytes: contentLength });
      }

      let blob: Blob;
      if (res.body) {
        const reader = res.body.getReader();
        const chunks: BlobPart[] = [];
        let loaded = 0;
        let lastUiUpdate = Date.now();

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            loaded += value.byteLength;
            const now = Date.now();
            if (now - lastUiUpdate >= 220) {
              lastUiUpdate = now;
              const pct =
                contentLength > 0
                  ? Math.min(99, Math.round((loaded / contentLength) * 100))
                  : Math.min(95, Math.round(loaded / (1024 * 1024)));
              await updateRecord({
                bytesDownloaded: loaded,
                progressPercent: pct,
              });
            }
          }
        }
        blob = new Blob(chunks, { type: contentType });
      } else {
        blob = await res.blob();
      }

      if (blob.size < 1024) {
        throw new Error('Downloaded file was empty or incomplete.');
      }

      await cache.put(
        `${basePath}/video`,
        new Response(blob, {
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(blob.size),
          },
        })
      );

      await updateRecord({
        status: 'completed',
        bytesDownloaded: blob.size,
        totalBytes: blob.size,
        progressPercent: 100,
        completedAt: Date.now(),
      });
    }

    if (activeControllers.get(id) === controller) {
      activeControllers.delete(id);
    }
    return record;
  } catch (err: any) {
    const isCurrentController = activeControllers.get(id) === controller;
    if (isCurrentController) {
      activeControllers.delete(id);
    }
    if (err?.name === 'AbortError' || controller.signal.aborted) {
      if (isCurrentController) {
        await deleteOfflineDownload(id);
      }
      throw new DOMException('Download cancelled', 'AbortError');
    }
    if (isCurrentController) {
      await deleteCachedFilesForId(id);
      await updateRecord({
        status: 'failed',
        error: err?.message || 'Could not download this video.',
      });
    }
    throw err;
  }
}

export interface OfflinePlaybackResource {
  streamFormat: OfflineStreamFormat;
  url: string;
  revoke?: () => void;
}

export async function loadOfflinePlaybackResource(
  record: OfflineVideoRecord
): Promise<OfflinePlaybackResource | null> {
  if (typeof caches === 'undefined') return null;
  const cache = await caches.open(OFFLINE_CACHE_NAME);
  const basePath = offlineCacheBasePath(record.id);

  if (record.streamFormat === 'hls') {
    const manifestMatch = await cache.match(`${basePath}/index.m3u8`);
    if (!manifestMatch) return null;
    return {
      streamFormat: 'hls',
      url: `${basePath}/index.m3u8`,
    };
  }

  const videoMatch = await cache.match(`${basePath}/video`);
  if (!videoMatch) return null;
  const blob = await videoMatch.blob();
  const objectUrl = URL.createObjectURL(blob);
  return {
    streamFormat: 'mp4',
    url: objectUrl,
    revoke: () => URL.revokeObjectURL(objectUrl),
  };
}
