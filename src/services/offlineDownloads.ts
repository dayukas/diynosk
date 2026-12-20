import { useEffect, useState } from 'react';
import type { MediaKind } from '../types/media';

export type OfflineDownloadStatus = 'downloading' | 'paused' | 'completed' | 'failed';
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
  streamUrl?: string;
  preferredTrack?: 'sub' | 'dub';
  preferredHeight?: number;
  selectedVariantUrl?: string;
  speedBytesPerSec?: number;
  pausedAt?: number;
  createdAt: number;
  completedAt?: number;
  error?: string;
}

export interface OfflineStorageEstimate {
  usageBytes: number;
  quotaBytes: number;
  downloadsBytes: number;
  partialDownloadsBytes: number;
  otherAppBytes: number;
}

const DB_NAME = 'diynosk-offline-db';
const DB_VERSION = 1;
const STORE_NAME = 'downloads';
export const OFFLINE_CACHE_NAME = 'diynosk-offline-videos-v1';

const activeControllers = new Map<string, AbortController>();
const pauseReasons = new Map<string, 'pause' | 'cancel'>();
const listeners = new Set<(records: OfflineVideoRecord[]) => void>();
const lastBroadcastAt = new Map<string, number>();
const lastBroadcastPct = new Map<string, number>();
let cachedRecords: OfflineVideoRecord[] = [];
let dbInitPromise: Promise<IDBDatabase | null> | null = null;
const PROGRESS_THROTTLE_MS = 650;

export interface OfflineQualityOption {
  id: string;
  label: string;
  sublabel?: string;
  height: number;
  bandwidth: number;
  streamUrl: string;
  sourceLabel: string;
  estimatedBytes?: number;
  selectedVariantUrl?: string;
  audioGroupId?: string;
  isHls: boolean;
}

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

export function unwrapProxiedMediaUrl(url: string): string | null {
  const clean = String(url || '').trim();
  if (!clean) return null;
  let proxyPath = clean;
  if (typeof window !== 'undefined' && clean.startsWith(`${window.location.origin}/api/media/proxy`)) {
    proxyPath = clean.slice(window.location.origin.length);
  }
  if (!proxyPath.startsWith('/api/media/proxy')) return null;
  const qIdx = proxyPath.indexOf('?');
  if (qIdx === -1) return null;
  try {
    const target = new URLSearchParams(proxyPath.slice(qIdx + 1)).get('url');
    if (target && /^https:\/\//i.test(target)) return target;
  } catch {
    // ignore malformed query
  }
  return null;
}

export function buildDirectOrProxyCandidates(url: string): string[] {
  const clean = String(url || '').trim();
  if (!clean) return [];
  if (clean.startsWith('/offline-media/') || clean.startsWith('blob:')) return [clean];

  const unwrapped = unwrapProxiedMediaUrl(clean);
  if (unwrapped) {
    const normalizedProxy = buildProxiedMediaUrl(clean);
    return normalizedProxy !== unwrapped ? [normalizedProxy, unwrapped] : [normalizedProxy];
  }

  if (/^https:\/\//i.test(clean)) {
    const proxied = buildProxiedMediaUrl(clean);
    return proxied !== clean ? [clean, proxied] : [clean];
  }

  const proxied = buildProxiedMediaUrl(clean);
  return proxied ? [proxied] : [];
}

export async function fetchStreamWithFallback(
  url: string,
  init?: RequestInit
): Promise<{ response: Response; resolvedUrl: string }> {
  const candidates = buildDirectOrProxyCandidates(url);
  if (!candidates.length) {
    throw new Error('Missing stream URL.');
  }

  let lastResponse: Response | null = null;
  let lastUrl = candidates[0];
  let lastErr: unknown = null;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    lastUrl = candidate;
    try {
      const res = await fetch(candidate, init);
      if (res.ok || res.status === 206) {
        return { response: res, resolvedUrl: candidate };
      }
      lastResponse = res;
      // Retry via alternate path on 403/401/5xx (e.g. proxy IP blocked by CDN or CORS block)
      if (
        i < candidates.length - 1 &&
        (res.status === 403 || res.status === 401 || res.status >= 500)
      ) {
        void res.body?.cancel().catch(() => {});
        continue;
      }
      return { response: res, resolvedUrl: candidate };
    } catch (err: any) {
      if (err?.name === 'AbortError' || init?.signal?.aborted) {
        throw err;
      }
      lastErr = err;
    }
  }

  if (lastResponse) {
    return { response: lastResponse, resolvedUrl: lastUrl };
  }
  throw lastErr instanceof Error ? lastErr : new Error('Could not reach stream server.');
}

export function formatBytesCompact(bytes: number): string {
  const val = Math.max(0, Number(bytes) || 0);
  if (val < 1024) return `${val} B`;
  if (val < 1024 * 1024) return `${(val / 1024).toFixed(0)} KB`;
  if (val < 1024 * 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(1)} MB`;
  return `${(val / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatSpeedCompact(bytesPerSec: number): string {
  const val = Math.max(0, Number(bytesPerSec) || 0);
  if (val <= 0) return '0 KB/s';
  if (val < 1024 * 1024) return `${Math.max(1, Math.round(val / 1024))} KB/s`;
  return `${(val / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function formatEtaCompact(remainingBytes: number, speedBytesPerSec: number): string | null {
  const rem = Math.max(0, Number(remainingBytes) || 0);
  const spd = Math.max(0, Number(speedBytesPerSec) || 0);
  if (!rem || spd < 1024) return null;
  const totalSec = Math.ceil(rem / spd);
  if (totalSec < 5) return 'a few sec';
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export interface OfflineDownloadsSummary {
  total: number;
  activeCount: number;
  pausedCount: number;
  completedCount: number;
  failedCount: number;
  totalSpeedBps: number;
  completedBytes: number;
  partialBytes: number;
  totalStoredBytes: number;
  byKindBytes: Record<MediaKind, number>;
  byKindCount: Record<MediaKind, number>;
}

export function summarizeOfflineDownloads(records: OfflineVideoRecord[]): OfflineDownloadsSummary {
  let activeCount = 0;
  let pausedCount = 0;
  let completedCount = 0;
  let failedCount = 0;
  let totalSpeedBps = 0;
  let completedBytes = 0;
  let partialBytes = 0;
  const byKindBytes: Record<MediaKind, number> = { Film: 0, Series: 0, Anime: 0 };
  const byKindCount: Record<MediaKind, number> = { Film: 0, Series: 0, Anime: 0 };

  for (const r of records) {
    const bytes = Math.max(0, Number(r.bytesDownloaded) || 0);
    if (r.status === 'downloading') {
      activeCount++;
      partialBytes += bytes;
      totalSpeedBps += Math.max(0, Number(r.speedBytesPerSec) || 0);
    } else if (r.status === 'paused') {
      pausedCount++;
      partialBytes += bytes;
    } else if (r.status === 'completed') {
      completedCount++;
      completedBytes += bytes;
      const k: MediaKind = r.kind === 'Series' || r.kind === 'Anime' ? r.kind : 'Film';
      byKindBytes[k] += bytes;
      byKindCount[k] += 1;
    } else if (r.status === 'failed') {
      failedCount++;
    }
  }

  return {
    total: records.length,
    activeCount,
    pausedCount,
    completedCount,
    failedCount,
    totalSpeedBps,
    completedBytes,
    partialBytes,
    totalStoredBytes: completedBytes + partialBytes,
    byKindBytes,
    byKindCount,
  };
}

export interface StorageBreakdownSegment {
  key: 'film' | 'series' | 'anime' | 'partial' | 'other';
  label: string;
  bytes: number;
  percent: number;
}

export function computeStorageBreakdown(
  summary: OfflineDownloadsSummary,
  estimate: OfflineStorageEstimate
): {
  segments: StorageBreakdownSegment[];
  usedPercent: number;
  freeBytes: number;
} {
  const totalUsed = Math.max(estimate.usageBytes, summary.totalStoredBytes);
  const otherBytes = Math.max(0, totalUsed - summary.totalStoredBytes);
  const denominator =
    estimate.quotaBytes > 0 ? Math.max(estimate.quotaBytes, totalUsed) : Math.max(1, totalUsed);

  const makeSeg = (
    key: StorageBreakdownSegment['key'],
    label: string,
    bytes: number
  ): StorageBreakdownSegment => ({
    key,
    label,
    bytes,
    percent: bytes > 0 ? Math.max(1, (bytes / denominator) * 100) : 0,
  });

  const segments: StorageBreakdownSegment[] = [
    makeSeg('film', 'Films', summary.byKindBytes.Film),
    makeSeg('series', 'Series', summary.byKindBytes.Series),
    makeSeg('anime', 'Anime', summary.byKindBytes.Anime),
    makeSeg('partial', 'Active / Paused', summary.partialBytes),
    makeSeg('other', 'App cache', otherBytes),
  ].filter((s) => s.bytes > 0);

  const freeBytes = estimate.quotaBytes > 0 ? Math.max(0, estimate.quotaBytes - totalUsed) : 0;
  const usedPercent =
    estimate.quotaBytes > 0 ? Math.min(100, Math.round((totalUsed / estimate.quotaBytes) * 100)) : totalUsed > 0 ? 100 : 0;

  return { segments, usedPercent, freeBytes };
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

export function pickHlsVariantByHeight(
  variants: HlsVariantChoice[],
  preferredHeight?: number
): HlsVariantChoice | null {
  if (!variants.length) return null;
  const sorted = [...variants].sort((a, b) => (b.height || b.bandwidth) - (a.height || a.bandwidth));
  const target = Math.floor(Number(preferredHeight) || 0);
  if (target <= 0) {
    return sorted.find((v) => v.height > 0 && v.height <= 1080) || sorted[0];
  }
  const exact = sorted.find((v) => v.height === target);
  if (exact) return exact;
  const closestUnder = sorted.find((v) => v.height > 0 && v.height < target);
  if (closestUnder) return closestUnder;
  return sorted[sorted.length - 1] || sorted[0];
}

export function estimateDownloadBytes(bandwidthBps: number, durationSeconds?: number): number {
  const bw = Math.max(0, Number(bandwidthBps) || 0);
  const dur = Math.max(0, Number(durationSeconds) || 0);
  if (!bw || !dur) return 0;
  return Math.round((bw / 8) * dur);
}

function qualitySubtitle(height: number): string {
  if (height >= 2160) return 'Ultra HD · Largest file';
  if (height >= 1440) return 'Quad HD · Crisp detail';
  if (height >= 1080) return 'Full HD · Sharp quality';
  if (height >= 720) return 'HD · Balanced size';
  if (height >= 480) return 'Standard · Light storage';
  if (height > 0) return 'Data saver · Smallest file';
  return 'Best available quality';
}

export async function probeStreamOfflineQualities(params: {
  streamUrl: string;
  sourceLabel?: string;
  qualityHint?: string;
  durationSeconds?: number;
  signal?: AbortSignal;
}): Promise<OfflineQualityOption[]> {
  const url = String(params.streamUrl || '').trim();
  if (!url) return [];
  const sourceLabel = params.sourceLabel || 'Direct Stream';
  const hlsMode = isHlsStreamUrl(url) || /\/api\/media\/proxy\?.*m3u8/i.test(url);

  if (hlsMode) {
    const { response: res } = await fetchStreamWithFallback(url, { signal: params.signal });
    if (!res.ok) throw new Error(`Could not inspect stream (${res.status})`);
    const text = await res.text();
    const parsed = parseHlsPlaylistText(text, url);
    if (parsed.isMaster && parsed.variants.length > 0) {
      const seenHeights = new Set<string>();
      const out: OfflineQualityOption[] = [];
      for (const v of parsed.variants) {
        const key = v.height > 0 ? `${v.height}p` : v.label;
        if (seenHeights.has(key)) continue;
        seenHeights.add(key);
        const est = estimateDownloadBytes(v.bandwidth, params.durationSeconds);
        out.push({
          id: `hls:${encodeURIComponent(sourceLabel)}:${key}`,
          label: v.height > 0 ? `${v.height}p` : v.label,
          sublabel: qualitySubtitle(v.height),
          height: v.height || 0,
          bandwidth: v.bandwidth || 0,
          streamUrl: url,
          sourceLabel,
          selectedVariantUrl: v.url,
          audioGroupId: v.audioGroupId,
          estimatedBytes: est > 0 ? est : undefined,
          isHls: true,
        });
      }
      return out;
    }
    const hintHeight = Number((String(params.qualityHint || '').match(/(\d{3,4})p/i) || [])[1] || 0);
    return [
      {
        id: `hls:${encodeURIComponent(sourceLabel)}:single`,
        label: params.qualityHint || (hintHeight ? `${hintHeight}p` : 'HD'),
        sublabel: qualitySubtitle(hintHeight),
        height: hintHeight,
        bandwidth: 0,
        streamUrl: url,
        sourceLabel,
        isHls: true,
      },
    ];
  }

  // MP4 direct link — try lightweight HEAD for file size
  let contentLength = 0;
  try {
    const { response: headRes } = await fetchStreamWithFallback(url, {
      method: 'HEAD',
      signal: params.signal,
    });
    if (headRes.ok) {
      contentLength = Math.max(0, Number(headRes.headers.get('content-length') || 0));
    }
  } catch {
    // ignore HEAD failure
  }
  const hintHeight = Number((String(params.qualityHint || '').match(/(\d{3,4})p/i) || [])[1] || 0);
  return [
    {
      id: `mp4:${encodeURIComponent(sourceLabel)}:${hintHeight || 'hd'}`,
      label: params.qualityHint || (hintHeight ? `${hintHeight}p` : 'HD'),
      sublabel: qualitySubtitle(hintHeight),
      height: hintHeight,
      bandwidth: 0,
      streamUrl: url,
      sourceLabel,
      estimatedBytes: contentLength > 0 ? contentLength : undefined,
      isHls: false,
    },
  ];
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

async function putRecordInDb(record: OfflineVideoRecord, immediate = true): Promise<void> {
  const nextList = [record, ...cachedRecords.filter((r) => r.id !== record.id)].sort(
    (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
  );
  cachedRecords = nextList;

  const now = Date.now();
  const prevAt = lastBroadcastAt.get(record.id) || 0;
  const prevPct = lastBroadcastPct.get(record.id);
  const shouldEmit =
    immediate ||
    record.status !== 'downloading' ||
    (record.progressPercent !== prevPct && now - prevAt >= PROGRESS_THROTTLE_MS);

  if (!shouldEmit) return;
  lastBroadcastAt.set(record.id, now);
  lastBroadcastPct.set(record.id, record.progressPercent);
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
  // Recover orphaned 'downloading' records from previous closed sessions
  for (const rec of list) {
    if (rec.status === 'downloading' && !activeControllers.has(rec.id)) {
      if (rec.streamUrl && rec.progressPercent > 0) {
        rec.status = 'paused';
        rec.pausedAt = rec.pausedAt || Date.now();
        rec.speedBytesPerSec = 0;
        rec.error = 'Paused when app closed — resume anytime.';
      } else {
        rec.status = 'failed';
        rec.speedBytesPerSec = 0;
        rec.error = 'Download interrupted when app closed.';
      }
      changed = true;
      void putRecordInDb(rec, true);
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

export async function pauseOfflineDownload(id: string): Promise<void> {
  const existing = cachedRecords.find((r) => r.id === id);
  const ctrl = activeControllers.get(id);
  if (ctrl) {
    pauseReasons.set(id, 'pause');
    ctrl.abort();
  }
  if (existing && existing.status === 'downloading') {
    await putRecordInDb(
      {
        ...existing,
        status: 'paused',
        pausedAt: Date.now(),
        speedBytesPerSec: 0,
        error: undefined,
      },
      true
    );
  }
}

export async function resumeOfflineDownload(id: string): Promise<OfflineVideoRecord | null> {
  let target = cachedRecords.find((r) => r.id === id);
  if (!target) {
    const all = await readAllRecordsFromDb();
    target = all.find((r) => r.id === id);
  }
  if (!target || !target.streamUrl) return null;
  if (target.status === 'downloading' && activeControllers.has(id)) return target;

  return startOfflineDownload({
    watchIdentity: target.watchIdentity,
    title: target.title,
    kind: target.kind,
    format: target.format,
    season: target.season,
    episode: target.episode,
    episodeLabel: target.episodeLabel,
    poster: target.poster,
    year: target.year,
    genres: target.genres,
    streamUrl: target.streamUrl,
    preferredTrack: target.preferredTrack,
    quality: target.quality,
    preferredHeight: target.preferredHeight,
    selectedVariantUrl: target.selectedVariantUrl,
    sourceLabel: target.sourceLabel,
    durationSeconds: target.durationSeconds,
    subtitleCues: target.subtitleCues,
    resume: true,
    createdAt: target.createdAt,
  });
}

export async function retryOfflineDownload(id: string): Promise<OfflineVideoRecord | null> {
  return resumeOfflineDownload(id);
}

export async function pauseAllOfflineDownloads(): Promise<void> {
  const activeIds = cachedRecords
    .filter((r) => r.status === 'downloading')
    .map((r) => r.id);
  await Promise.all(activeIds.map((id) => pauseOfflineDownload(id)));
}

export async function resumeAllOfflineDownloads(): Promise<void> {
  const paused = cachedRecords.filter((r) => r.status === 'paused' && Boolean(r.streamUrl));
  for (const rec of paused) {
    void resumeOfflineDownload(rec.id).catch(() => {});
  }
}

export async function deleteOfflineDownload(id: string): Promise<void> {
  pauseReasons.set(id, 'cancel');
  const ctrl = activeControllers.get(id);
  if (ctrl) {
    ctrl.abort();
    activeControllers.delete(id);
  }
  lastBroadcastAt.delete(id);
  lastBroadcastPct.delete(id);
  pauseReasons.delete(id);
  await Promise.all([removeRecordFromDb(id), deleteCachedFilesForId(id)]);
}

export async function cancelOfflineDownload(id: string): Promise<void> {
  await deleteOfflineDownload(id);
}

export async function clearAllOfflineDownloads(): Promise<void> {
  for (const id of activeControllers.keys()) {
    pauseReasons.set(id, 'cancel');
  }
  for (const ctrl of activeControllers.values()) {
    ctrl.abort();
  }
  activeControllers.clear();
  pauseReasons.clear();
  lastBroadcastAt.clear();
  lastBroadcastPct.clear();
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
  const partialDownloadsBytes = records
    .filter((r) => r.status === 'downloading' || r.status === 'paused')
    .reduce((sum, r) => sum + Math.max(0, Number(r.bytesDownloaded) || 0), 0);
  const totalDownloadsBytes = downloadsBytes + partialDownloadsBytes;

  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      const usageBytes = Math.max(Number(est.usage || 0), totalDownloadsBytes);
      return {
        usageBytes,
        quotaBytes: Number(est.quota || 0),
        downloadsBytes,
        partialDownloadsBytes,
        otherAppBytes: Math.max(0, usageBytes - totalDownloadsBytes),
      };
    } catch {
      // ignore storage estimate error
    }
  }
  return {
    usageBytes: totalDownloadsBytes,
    quotaBytes: 0,
    downloadsBytes,
    partialDownloadsBytes,
    otherAppBytes: 0,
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
  preferredHeight?: number;
  selectedVariantUrl?: string;
  sourceLabel?: string;
  durationSeconds?: number;
  subtitleCues?: OfflineSubtitleCue[];
  resume?: boolean;
  createdAt?: number;
}): Promise<OfflineVideoRecord> {
  if (typeof caches === 'undefined') {
    throw new Error('Offline storage is unavailable in this browser.');
  }

  const id = buildOfflineDownloadId(params.watchIdentity, params.season, params.episode);
  const existingCtrl = activeControllers.get(id);
  if (existingCtrl) {
    pauseReasons.set(id, 'cancel');
    existingCtrl.abort();
  }
  pauseReasons.delete(id);

  const controller = new AbortController();
  activeControllers.set(id, controller);
  const basePath = offlineCacheBasePath(id);
  const hlsMode = isHlsStreamUrl(params.streamUrl) || /\/api\/media\/proxy\?.*m3u8/i.test(params.streamUrl);
  const existingRec = params.resume ? cachedRecords.find((r) => r.id === id) : undefined;
  const isResuming = Boolean(params.resume && existingRec && existingRec.streamFormat === (hlsMode ? 'hls' : 'mp4'));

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
    quality: params.quality || existingRec?.quality || 'HD',
    streamFormat: hlsMode ? 'hls' : 'mp4',
    sourceLabel: params.sourceLabel || 'Direct Stream',
    status: 'downloading',
    bytesDownloaded: isResuming ? Math.max(0, existingRec?.bytesDownloaded || 0) : 0,
    totalBytes: isResuming ? Math.max(0, existingRec?.totalBytes || 0) : 0,
    progressPercent: isResuming ? Math.min(99, Math.max(0, existingRec?.progressPercent || 0)) : 0,
    durationSeconds: Number(params.durationSeconds) || 0,
    subtitleCues: params.subtitleCues?.length ? params.subtitleCues : existingRec?.subtitleCues,
    streamUrl: params.streamUrl,
    preferredTrack: params.preferredTrack,
    preferredHeight: params.preferredHeight,
    selectedVariantUrl: params.selectedVariantUrl,
    speedBytesPerSec: 0,
    pausedAt: undefined,
    error: undefined,
    createdAt: params.createdAt || existingRec?.createdAt || Date.now(),
  };

  if (!isResuming) {
    await deleteCachedFilesForId(id);
  }
  await putRecordInDb(record, true);

  const updateRecord = async (patch: Partial<OfflineVideoRecord>, immediate = false) => {
    record = { ...record, ...patch };
    await putRecordInDb(record, immediate);
  };

  let lastSpeedSampleAt = Date.now();
  let lastSpeedSampleBytes = 0;
  let smoothedSpeed = 0;
  const computeSpeed = (sessionDownloadedBytes: number): number => {
    const now = Date.now();
    const dt = (now - lastSpeedSampleAt) / 1000;
    if (dt >= 0.45) {
      const delta = Math.max(0, sessionDownloadedBytes - lastSpeedSampleBytes);
      const instant = delta / dt;
      smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.55 + instant * 0.45 : instant;
      lastSpeedSampleAt = now;
      lastSpeedSampleBytes = sessionDownloadedBytes;
    }
    return Math.round(smoothedSpeed);
  };

  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);

    // Best-effort cache poster image for offline card display
    if (params.poster) {
      const hasPoster = isResuming ? await cache.match(`${basePath}/poster`) : null;
      if (!hasPoster) {
        void fetch(params.poster, { signal: controller.signal })
          .then((imgRes) => {
            if (imgRes.ok) {
              return cache.put(`${basePath}/poster`, imgRes.clone());
            }
          })
          .catch(() => {});
      }
    }

    if (hlsMode) {
      // Collect already-cached segment paths once so resume skips them immediately
      const existingCachedPaths = new Set<string>();
      if (isResuming) {
        try {
          const keys = await cache.keys();
          for (const req of keys) {
            try {
              const p = new URL(req.url).pathname;
              if (p.startsWith(basePath)) existingCachedPaths.add(p);
            } catch {
              // ignore malformed URL
            }
          }
        } catch {
          // ignore
        }
      }

      let playlistUrl = params.streamUrl;
      const { response: firstRes } = await fetchStreamWithFallback(playlistUrl, {
        signal: controller.signal,
      });
      if (!firstRes.ok) {
        if (firstRes.status === 403 || firstRes.status === 401) {
          throw new Error(
            'This server blocked offline downloads (403). Try switching to another server or mirror.'
          );
        }
        throw new Error(`Could not fetch stream manifest (${firstRes.status}).`);
      }
      const playlistText = await firstRes.text();
      let parsed = parseHlsPlaylistText(playlistText, playlistUrl);
      let pickedVariant: HlsVariantChoice | null = null;
      let pickedAudio: HlsAudioRendition | null = null;
      let parsedAudio: ParsedHlsPlaylist | null = null;

      if (parsed.isMaster && parsed.variants.length > 0) {
        pickedVariant =
          (params.selectedVariantUrl
            ? parsed.variants.find((v) => v.url === params.selectedVariantUrl)
            : null) || pickHlsVariantByHeight(parsed.variants, params.preferredHeight);
        if (pickedVariant) {
          pickedAudio = pickPreferredHlsAudioRendition(
            parsed.audioRenditions,
            params.preferredTrack || 'sub',
            pickedVariant.audioGroupId
          );
          playlistUrl = pickedVariant.url;
          const [varResult, audioResult] = await Promise.all([
            fetchStreamWithFallback(playlistUrl, { signal: controller.signal }),
            pickedAudio
              ? fetchStreamWithFallback(pickedAudio.uri, { signal: controller.signal }).catch(
                  () => null
                )
              : Promise.resolve(null),
          ]);
          const varRes = varResult.response;
          const audioRes = audioResult?.response || null;
          if (!varRes.ok) {
            if (varRes.status === 403 || varRes.status === 401) {
              throw new Error(
                'This quality was blocked by the server (403). Try another quality or mirror.'
              );
            }
            throw new Error(`Could not fetch quality playlist (${varRes.status}).`);
          }
          const varText = await varRes.text();
          parsed = parseHlsPlaylistText(varText, playlistUrl);
          if (pickedVariant.label) {
            record.quality = pickedVariant.label;
          }
          if (pickedVariant.bandwidth && params.durationSeconds) {
            const est = estimateDownloadBytes(pickedVariant.bandwidth, params.durationSeconds);
            if (est > 0 && !record.totalBytes) record.totalBytes = est;
          }
          if (audioRes && audioRes.ok && pickedAudio) {
            const audText = await audioRes.text();
            parsedAudio = parseHlsPlaylistText(audText, pickedAudio.uri);
          }
        }
      }

      if (parsed.segments.length === 0) {
        throw new Error('HLS playlist had no downloadable segments.');
      }

      let totalBytes = 0;
      let sessionBytes = 0;

      const cacheMediaPlaylistSegments = async (
        mediaParsed: ParsedHlsPlaylist,
        segPrefix: string,
        initPathSuffix: string,
        progressBase: number,
        progressSpan: number
      ): Promise<string> => {
        const rewrittenLines = [...mediaParsed.lines];

        if (mediaParsed.initSegmentUrl) {
          const initPath = `${basePath}/${initPathSuffix}`;
          if (isResuming && existingCachedPaths.has(initPath)) {
            const cachedInit = await cache.match(initPath);
            if (cachedInit) {
              const len = Number(cachedInit.headers.get('content-length') || 0);
              if (len > 0) totalBytes += len;
            }
          } else {
            const { response: initRes } = await fetchStreamWithFallback(mediaParsed.initSegmentUrl, {
              signal: controller.signal,
            });
            if (!initRes.ok) throw new Error('Failed to fetch stream initialization segment.');
            const initBuf = await initRes.arrayBuffer();
            totalBytes += initBuf.byteLength;
            sessionBytes += initBuf.byteLength;
            await cache.put(
              initPath,
              new Response(initBuf, {
                headers: {
                  'Content-Type': initRes.headers.get('content-type') || 'video/mp4',
                  'Content-Length': String(initBuf.byteLength),
                },
              })
            );
          }
          for (let i = 0; i < rewrittenLines.length; i++) {
            if (rewrittenLines[i].startsWith('#EXT-X-MAP:')) {
              rewrittenLines[i] = rewrittenLines[i].replace(/URI="[^"]+"/i, `URI="${initPath}"`);
            }
          }
        }

        const batchSize = 4;
        let doneCount = 0;
        const totalSegments = mediaParsed.segments.length;
        const missingSegments: Array<{ url: string; lineIndex: number; idx: number }> = [];

        for (let idx = 0; idx < totalSegments; idx++) {
          const seg = mediaParsed.segments[idx];
          const segPath = `${basePath}/${segPrefix}-${idx}`;
          if (isResuming && existingCachedPaths.has(segPath)) {
            const cachedSeg = await cache.match(segPath);
            if (cachedSeg) {
              const len = Number(cachedSeg.headers.get('content-length') || 0);
              if (len > 0) {
                totalBytes += len;
              } else {
                const buf = await cachedSeg.arrayBuffer();
                totalBytes += buf.byteLength;
              }
              rewrittenLines[seg.lineIndex] = segPath;
              doneCount++;
              continue;
            }
          }
          missingSegments.push({ ...seg, idx });
        }

        if (doneCount > 0) {
          await updateRecord(
            {
              bytesDownloaded: totalBytes,
              progressPercent: Math.min(
                99,
                Math.round(progressBase + (doneCount / totalSegments) * progressSpan)
              ),
            },
            true
          );
        }

        for (let start = 0; start < missingSegments.length; start += batchSize) {
          if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const batch = missingSegments.slice(start, start + batchSize);
          await Promise.all(
            batch.map(async (seg) => {
              const { response: segRes } = await fetchStreamWithFallback(seg.url, {
                signal: controller.signal,
              });
              if (!segRes.ok) throw new Error(`Segment ${seg.idx + 1} failed (${segRes.status}).`);
              const segBuf = await segRes.arrayBuffer();
              totalBytes += segBuf.byteLength;
              sessionBytes += segBuf.byteLength;
              const segPath = `${basePath}/${segPrefix}-${seg.idx}`;
              await cache.put(
                segPath,
                new Response(segBuf, {
                  headers: {
                    'Content-Type': segRes.headers.get('content-type') || 'video/mp2t',
                    'Content-Length': String(segBuf.byteLength),
                  },
                })
              );
              rewrittenLines[seg.lineIndex] = segPath;
              doneCount++;
            })
          );

          await updateRecord({
            bytesDownloaded: totalBytes,
            speedBytesPerSec: computeSpeed(sessionBytes),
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

      await updateRecord(
        {
          status: 'completed',
          bytesDownloaded: totalBytes,
          totalBytes,
          progressPercent: 100,
          speedBytesPerSec: 0,
          pausedAt: undefined,
          error: undefined,
          completedAt: Date.now(),
        },
        true
      );
    } else {
      const partialPath = `${basePath}/video-partial`;
      let baseChunks: BlobPart[] = [];
      let existingBytes = 0;
      let contentType = 'video/mp4';

      if (isResuming) {
        const prevPartial = await cache.match(partialPath);
        if (prevPartial) {
          const prevBlob = await prevPartial.blob();
          if (prevBlob.size > 0) {
            baseChunks = [prevBlob];
            existingBytes = prevBlob.size;
            contentType = prevPartial.headers.get('content-type') || contentType;
          }
        }
      }

      const reqHeaders: Record<string, string> = {};
      if (existingBytes > 0) {
        reqHeaders.Range = `bytes=${existingBytes}-`;
      }

      const { response: res } = await fetchStreamWithFallback(params.streamUrl, {
        signal: controller.signal,
        headers: reqHeaders,
      });
      if (!res.ok && res.status !== 206) {
        if (res.status === 403 || res.status === 401) {
          throw new Error(
            'This server blocked offline downloads (403). Try switching to another server or mirror.'
          );
        }
        throw new Error(`Download failed (${res.status}).`);
      }

      const acceptedRange = res.status === 206 && existingBytes > 0;
      if (!acceptedRange) {
        baseChunks = [];
        existingBytes = 0;
      }

      contentType = res.headers.get('content-type') || contentType;
      let contentLength = Number(res.headers.get('content-length') || 0);
      const contentRange = res.headers.get('content-range');
      if (contentRange) {
        const m = contentRange.match(/\/(\d+)$/);
        if (m) contentLength = Number(m[1]);
      } else if (acceptedRange && contentLength > 0) {
        contentLength = existingBytes + contentLength;
      }

      if (contentLength > 0) {
        await updateRecord({ totalBytes: contentLength }, true);
      }

      const chunks: BlobPart[] = [...baseChunks];
      let loaded = existingBytes;
      let sessionBytes = 0;

      const persistPartialSnapshot = async () => {
        if (chunks.length === 0 || loaded <= 0) return;
        try {
          const partialBlob = new Blob(chunks, { type: contentType });
          await cache.put(
            partialPath,
            new Response(partialBlob, {
              headers: {
                'Content-Type': contentType,
                'Content-Length': String(partialBlob.size),
              },
            })
          );
        } catch {
          // ignore partial snapshot error
        }
      };

      let blob: Blob;
      if (res.body) {
        const reader = res.body.getReader();
        let lastUiUpdate = Date.now();

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              loaded += value.byteLength;
              sessionBytes += value.byteLength;
              const now = Date.now();
              if (now - lastUiUpdate >= 220) {
                lastUiUpdate = now;
                const pct =
                  contentLength > 0
                    ? Math.min(99, Math.round((loaded / contentLength) * 100))
                    : Math.min(95, Math.round(loaded / (1024 * 1024)));
                await updateRecord({
                  bytesDownloaded: loaded,
                  speedBytesPerSec: computeSpeed(sessionBytes),
                  progressPercent: pct,
                });
              }
            }
          }
        } catch (streamErr: any) {
          if (pauseReasons.get(id) === 'pause') {
            await persistPartialSnapshot();
            record.bytesDownloaded = loaded;
            if (contentLength > 0) {
              record.progressPercent = Math.min(99, Math.round((loaded / contentLength) * 100));
            }
          }
          throw streamErr;
        }
        blob = new Blob(chunks, { type: contentType });
      } else {
        const fetched = await res.blob();
        blob = baseChunks.length ? new Blob([...baseChunks, fetched], { type: contentType }) : fetched;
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
      await cache.delete(partialPath).catch(() => {});

      await updateRecord(
        {
          status: 'completed',
          bytesDownloaded: blob.size,
          totalBytes: blob.size,
          progressPercent: 100,
          speedBytesPerSec: 0,
          pausedAt: undefined,
          error: undefined,
          completedAt: Date.now(),
        },
        true
      );
    }

    if (activeControllers.get(id) === controller) {
      activeControllers.delete(id);
      pauseReasons.delete(id);
    }
    return record;
  } catch (err: any) {
    const isCurrentController = activeControllers.get(id) === controller;
    const reason = pauseReasons.get(id);
    if (isCurrentController) {
      activeControllers.delete(id);
      pauseReasons.delete(id);
    }
    if (err?.name === 'AbortError' || controller.signal.aborted) {
      if (reason === 'pause') {
        if (isCurrentController) {
          await updateRecord(
            {
              status: 'paused',
              pausedAt: Date.now(),
              speedBytesPerSec: 0,
              error: undefined,
            },
            true
          );
        }
        return record;
      }
      if (isCurrentController) {
        await deleteOfflineDownload(id);
      }
      throw new DOMException('Download cancelled', 'AbortError');
    }
    if (isCurrentController) {
      await updateRecord(
        {
          status: 'failed',
          speedBytesPerSec: 0,
          error: err?.message || 'Could not download this video.',
        },
        true
      );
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
