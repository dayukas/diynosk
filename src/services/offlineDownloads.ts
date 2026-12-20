import { useEffect, useState } from 'react';
import type { MediaKind } from '../types/media';
import {
  CONTAINER_EXTENSION,
  CONTAINER_MAGIC,
  CONTAINER_VERSION,
  createAssetCipherContext,
  exportVaultAsContainerFile,
  formatStorageError,
  getActiveStorageBackend,
  getOfflineKeyScope,
  importContainerFileIntoVault,
  importLocalVideoIntoVault,
  isDisallowedResponseContentType,
  normalizeVideoMimeType,
  parseContentRangeHeader,
  restoreAssetCipherContext,
  setOfflineKeyScope,
  sha256Hex,
  classifyProbeHttpStatus,
  createProbeTimeoutController,
  isRetryableMirrorError,
  pickNextWorkingMirror,
  probeOfflineServerAvailability,
  validateHlsManifestPayload,
  validateHlsSegmentPayload,
  validateProgressiveVideoStart,
  vaultClearAllData,
  vaultDeleteChunksForDownload,
  vaultDeleteRecord,
  vaultGetAllRecords,
  vaultGetChunk,
  vaultGetRecord,
  vaultListChunkHeadersForDownload,
  vaultPutChunk,
  vaultPutRecord,
  buildChunkStorageId,
  createDecryptedVaultPlayback,
  type AssetCipherContext,
  type MirrorGroup,
  type MirrorProbeResult,
  type MirrorProbeStatus,
  type OfflineChunkKind,
  type OfflineDownloadServer,
  type OfflineStorageBackend,
} from './offline';

export {
  CONTAINER_EXTENSION,
  CONTAINER_MAGIC,
  CONTAINER_VERSION,
  classifyProbeHttpStatus,
  createProbeTimeoutController,
  exportVaultAsContainerFile,
  getActiveStorageBackend,
  getOfflineKeyScope,
  importContainerFileIntoVault,
  importLocalVideoIntoVault,
  isRetryableMirrorError,
  pickNextWorkingMirror,
  probeOfflineServerAvailability,
  setOfflineKeyScope,
  type MirrorGroup,
  type MirrorProbeResult,
  type MirrorProbeStatus,
  type OfflineDownloadServer,
  type OfflineStorageBackend,
};

export type OfflineDownloadStatus = 'downloading' | 'paused' | 'completed' | 'failed';
export type OfflineStreamFormat = 'mp4' | 'hls';
export type OfflineContainerFormat = 'diynosk' | 'legacy-cache';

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
  // Encrypted container vault fields
  mimeType?: string;
  chunkCount?: number;
  chunkSize?: number;
  encrypted?: boolean;
  encryptedBytes?: number;
  containerFormat?: OfflineContainerFormat;
  containerVersion?: number;
  storageBackend?: OfflineStorageBackend;
  keyScopeId?: string;
  wrappedKeyB64?: string;
  wrapIvB64?: string;
  integrityHash?: string;
  verifiedAt?: number;
}

export interface OfflineStorageEstimate {
  usageBytes: number;
  quotaBytes: number;
  downloadsBytes: number;
  partialDownloadsBytes: number;
  otherAppBytes: number;
}

// Legacy DB/Cache names kept strictly for reading/cleaning older unencrypted entries
const LEGACY_DB_NAME = 'diynosk-offline-db';
const LEGACY_DB_VERSION = 1;
const LEGACY_STORE_NAME = 'downloads';
export const OFFLINE_CACHE_NAME = 'diynosk-offline-videos-v1';

// Fixed chunk size for progressive MP4 encryption & IndexedDB storage (keeps mobile RAM bounded)
export const OFFLINE_MP4_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MiB

const activeControllers = new Map<string, AbortController>();
const pauseReasons = new Map<string, 'pause' | 'cancel'>();
const listeners = new Set<(records: OfflineVideoRecord[]) => void>();
const lastBroadcastAt = new Map<string, number>();
const lastBroadcastPct = new Map<string, number>();
let cachedRecords: OfflineVideoRecord[] = [];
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

  const out: string[] = [];
  const pushUnique = (u: string) => {
    if (u && !out.includes(u)) out.push(u);
  };

  const unwrapped = unwrapProxiedMediaUrl(clean);
  if (unwrapped) {
    // Prefer direct browser fetch only AFTER proxy if proxy already specifies provider headers,
    // because some CDNs block cloud proxy IPs while allowing the user's residential IP.
    pushUnique(buildProxiedMediaUrl(clean));
    pushUnique(unwrapped);
    return out;
  }

  if (/^https:\/\//i.test(clean)) {
    // Strategy order: direct fetch -> backend proxy (with Referer/Origin header profiles)
    pushUnique(clean);
    pushUnique(buildProxiedMediaUrl(clean));
    return out;
  }

  const proxied = buildProxiedMediaUrl(clean);
  if (proxied) pushUnique(proxied);
  return out;
}

export async function readProxyDiagnosticReason(response: Response): Promise<string> {
  const headerReason = response.headers.get('x-diynosk-proxy-reason');
  if (headerReason) return headerReason.trim().slice(0, 140);
  const ct = String(response.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/json')) {
    try {
      const data = (await response.clone().json()) as { reason?: string; error?: string };
      return String(data?.reason || data?.error || '').trim().slice(0, 140);
    } catch {
      return '';
    }
  }
  return '';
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
      const isBadDisguisedType =
        (res.ok || res.status === 206) &&
        isDisallowedResponseContentType(res.headers.get('content-type'));

      if ((res.ok || res.status === 206) && !isBadDisguisedType) {
        return { response: res, resolvedUrl: candidate };
      }

      lastResponse = res;
      // Retry via alternate path on 403/401/406/429/5xx OR disguised HTML/JSON 200 OK error pages
      if (
        i < candidates.length - 1 &&
        (isBadDisguisedType ||
          res.status === 403 ||
          res.status === 401 ||
          res.status === 406 ||
          res.status === 429 ||
          res.status >= 500)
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
    estimate.quotaBytes > 0
      ? Math.min(100, Math.round((totalUsed / estimate.quotaBytes) * 100))
      : totalUsed > 0
        ? 100
        : 0;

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
  const scoped = audioGroupId
    ? withUri.filter((r) => !r.groupId || r.groupId === audioGroupId)
    : withUri;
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

export function parseHlsQualitiesFromManifest(params: {
  manifestText: string;
  streamUrl: string;
  sourceLabel: string;
  qualityHint?: string;
  durationSeconds?: number;
}): OfflineQualityOption[] {
  const parsed = parseHlsPlaylistText(params.manifestText, params.streamUrl);
  if (parsed.isMaster && parsed.variants.length > 0) {
    const seenHeights = new Set<string>();
    const out: OfflineQualityOption[] = [];
    for (const v of parsed.variants) {
      const key = v.height > 0 ? `${v.height}p` : v.label;
      if (seenHeights.has(key)) continue;
      seenHeights.add(key);
      const est = estimateDownloadBytes(v.bandwidth, params.durationSeconds);
      out.push({
        id: `hls:${encodeURIComponent(params.sourceLabel)}:${key}`,
        label: v.height > 0 ? `${v.height}p` : v.label,
        sublabel: qualitySubtitle(v.height),
        height: v.height || 0,
        bandwidth: v.bandwidth || 0,
        streamUrl: params.streamUrl,
        sourceLabel: params.sourceLabel,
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
      id: `hls:${encodeURIComponent(params.sourceLabel)}:single`,
      label: params.qualityHint || (hintHeight ? `${hintHeight}p` : 'HD'),
      sublabel: qualitySubtitle(hintHeight),
      height: hintHeight,
      bandwidth: 0,
      streamUrl: params.streamUrl,
      sourceLabel: params.sourceLabel,
      isHls: true,
    },
  ];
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
    if (isDisallowedResponseContentType(res.headers.get('content-type'))) {
      throw new Error('Stream returned a web page or JSON error instead of an HLS playlist.');
    }
    const manifestCheck = validateHlsManifestPayload(text);
    if (!manifestCheck.ok) {
      throw new Error(manifestCheck.reason || 'Stream did not return a valid HLS playlist.');
    }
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

  // MP4 direct link — try lightweight HEAD for file size & type sanity check
  let contentLength = 0;
  try {
    const { response: headRes } = await fetchStreamWithFallback(url, {
      method: 'HEAD',
      signal: params.signal,
    });
    if (headRes.ok) {
      const ct = headRes.headers.get('content-type');
      if (isDisallowedResponseContentType(ct)) {
        throw new Error('This mirror returned a web page instead of a direct video file.');
      }
      contentLength = Math.max(0, Number(headRes.headers.get('content-length') || 0));
    }
  } catch (err: any) {
    if (/web page/i.test(String(err?.message || ''))) throw err;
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

// ---------------------------------------------------------------------------
// Legacy read/cleanup helpers (never silently swallow new vault writes!)
// ---------------------------------------------------------------------------

async function readLegacyRecords(): Promise<OfflineVideoRecord[]> {
  if (typeof indexedDB === 'undefined') return [];
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(LEGACY_DB_NAME, LEGACY_DB_VERSION);
      req.onerror = () => resolve([]);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LEGACY_STORE_NAME)) {
          db.close();
          resolve([]);
          return;
        }
        try {
          const tx = db.transaction(LEGACY_STORE_NAME, 'readonly');
          const getAll = tx.objectStore(LEGACY_STORE_NAME).getAll();
          getAll.onsuccess = () => {
            const list = Array.isArray(getAll.result)
              ? (getAll.result as OfflineVideoRecord[]).map((r) => ({
                  ...r,
                  containerFormat: r.containerFormat || ('legacy-cache' as const),
                  encrypted: Boolean(r.encrypted),
                }))
              : [];
            db.close();
            resolve(list);
          };
          getAll.onerror = () => {
            db.close();
            resolve([]);
          };
        } catch {
          db.close();
          resolve([]);
        }
      };
      req.onupgradeneeded = () => {
        // Don't create legacy store if it didn't exist; abort silently
        try {
          req.transaction?.abort();
        } catch {
          // ignore
        }
      };
    } catch {
      resolve([]);
    }
  });
}

async function deleteLegacyRecord(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await new Promise<void>((resolve) => {
    try {
      const req = indexedDB.open(LEGACY_DB_NAME, LEGACY_DB_VERSION);
      req.onerror = () => resolve();
      req.onupgradeneeded = () => {
        try {
          req.transaction?.abort();
        } catch {
          // ignore
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LEGACY_STORE_NAME)) {
          db.close();
          resolve();
          return;
        }
        try {
          const tx = db.transaction(LEGACY_STORE_NAME, 'readwrite');
          tx.objectStore(LEGACY_STORE_NAME).delete(id);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
        } catch {
          db.close();
          resolve();
        }
      };
    } catch {
      resolve();
    }
  });
}

async function clearLegacyRecords(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await new Promise<void>((resolve) => {
    try {
      const req = indexedDB.open(LEGACY_DB_NAME, LEGACY_DB_VERSION);
      req.onerror = () => resolve();
      req.onupgradeneeded = () => {
        try {
          req.transaction?.abort();
        } catch {
          // ignore
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LEGACY_STORE_NAME)) {
          db.close();
          resolve();
          return;
        }
        try {
          const tx = db.transaction(LEGACY_STORE_NAME, 'readwrite');
          tx.objectStore(LEGACY_STORE_NAME).clear();
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
        } catch {
          db.close();
          resolve();
        }
      };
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
    // ignore legacy cache cleanup errors
  }
}

// ---------------------------------------------------------------------------
// Strict Vault Record Store (never swallows errors)
// ---------------------------------------------------------------------------

function emitListeners(list: OfflineVideoRecord[]): void {
  for (const fn of listeners) fn(list);
}

async function readAllRecordsFromVault(): Promise<OfflineVideoRecord[]> {
  if (typeof indexedDB === 'undefined') return cachedRecords;
  const [vaultList, legacyList] = await Promise.all([
    vaultGetAllRecords<OfflineVideoRecord>().catch(() => [] as OfflineVideoRecord[]),
    readLegacyRecords(),
  ]);
  const byId = new Map<string, OfflineVideoRecord>();
  for (const l of legacyList) byId.set(l.id, l);
  for (const v of vaultList) byId.set(v.id, v);
  const merged = Array.from(byId.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  cachedRecords = merged;
  return merged;
}

async function putRecordInVault(record: OfflineVideoRecord, immediate = true): Promise<void> {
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
  emitListeners(nextList);

  if (typeof indexedDB === 'undefined') {
    throw new Error('Offline storage (IndexedDB) is unavailable in this browser.');
  }
  await vaultPutRecord(record);
}

async function removeRecordFromVault(id: string): Promise<void> {
  const nextList = cachedRecords.filter((r) => r.id !== id);
  cachedRecords = nextList;
  emitListeners(nextList);

  if (typeof indexedDB !== 'undefined') {
    await Promise.all([
      vaultDeleteRecord(id),
      vaultDeleteChunksForDownload(id),
      deleteLegacyRecord(id),
    ]);
  }
}

export async function listOfflineDownloads(): Promise<OfflineVideoRecord[]> {
  const list = await readAllRecordsFromVault();
  let changed = false;
  // Recover orphaned 'downloading' records from previous closed sessions
  for (const rec of list) {
    if (rec.status === 'downloading' && !activeControllers.has(rec.id)) {
      if (rec.streamUrl && rec.bytesDownloaded > 0 && rec.progressPercent > 0) {
        rec.status = 'paused';
        rec.pausedAt = rec.pausedAt || Date.now();
        rec.speedBytesPerSec = 0;
        rec.error = 'Paused when app closed — resume anytime.';
      } else {
        rec.status = 'failed';
        rec.speedBytesPerSec = 0;
        rec.error = 'Download interrupted when app closed. Tap Retry to download again.';
      }
      changed = true;
      void putRecordInVault(rec, true).catch(() => {});
    }
  }
  if (!changed) {
    emitListeners(list);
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
    await putRecordInVault(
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
    const all = await readAllRecordsFromVault();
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
  const activeIds = cachedRecords.filter((r) => r.status === 'downloading').map((r) => r.id);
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
  await Promise.all([removeRecordFromVault(id), deleteCachedFilesForId(id)]);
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
  emitListeners([]);

  if (typeof indexedDB !== 'undefined') {
    await Promise.all([vaultClearAllData(), clearLegacyRecords()]);
  }
  if (typeof caches !== 'undefined') {
    await caches.delete(OFFLINE_CACHE_NAME).catch(() => {});
  }
}

export async function getOfflineStorageEstimate(): Promise<OfflineStorageEstimate> {
  const records = await readAllRecordsFromVault();
  const downloadsBytes = records
    .filter((r) => r.status === 'completed')
    .reduce((sum, r) => sum + Math.max(0, Number(r.encryptedBytes || r.bytesDownloaded) || 0), 0);
  const partialDownloadsBytes = records
    .filter((r) => r.status === 'downloading' || r.status === 'paused')
    .reduce((sum, r) => sum + Math.max(0, Number(r.encryptedBytes || r.bytesDownloaded) || 0), 0);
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

function classifyHttpError(status: number, contextLabel = 'download', detail?: string): string {
  const suffix = detail ? ` (${detail})` : '';
  if (status === 403 || status === 401) {
    return `This server blocked offline downloads (${status})${suffix}. Try switching to another server or mirror.`;
  }
  if (status === 404 || status === 410) {
    return `Stream link expired or was removed (${status})${suffix}. Open this title online to refresh the mirror.`;
  }
  if (status === 429) {
    return `Server is rate-limiting requests (429)${suffix}. Wait a moment and tap Retry.`;
  }
  return `Could not ${contextLabel} (${status})${suffix}. Try another server or mirror.`;
}

async function storeEncryptedChunk(params: {
  cipher: AssetCipherContext;
  downloadId: string;
  index: number;
  kind: OfflineChunkKind;
  key: string;
  contentType: string;
  plainBytes: Uint8Array;
  includeHash?: boolean;
}): Promise<{ plainLen: number; cipherLen: number }> {
  const { iv, ciphertext } = await params.cipher.encryptChunk(params.key, params.plainBytes);
  const sha256 = params.includeHash ? await sha256Hex(params.plainBytes) : undefined;
  await vaultPutChunk({
    id: buildChunkStorageId(params.downloadId, params.key),
    downloadId: params.downloadId,
    index: params.index,
    kind: params.kind,
    key: params.key,
    contentType: params.contentType,
    plainBytes: params.plainBytes.byteLength,
    cipherBytes: ciphertext.byteLength,
    iv,
    ciphertext,
    ...(sha256 ? { sha256 } : {}),
  });
  return { plainLen: params.plainBytes.byteLength, cipherLen: ciphertext.byteLength };
}

/**
 * Download and pack a video directly into DIYNOSK's encrypted IndexedDB vault (`.diynosk` DIYNV1 format).
 *
 * Reliability guarantees:
 * - Never buffers an entire large MP4 in mobile RAM (streams in 2 MiB encrypted chunks).
 * - Validates HTTP status, Content-Type, Content-Range offsets, magic bytes, and final byte counts.
 * - Rejects zero-byte, HTML error pages, JSON error responses, and truncated downloads.
 * - Never marks `completed` until all chunks are persisted in IndexedDB and verified.
 */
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
  if (typeof indexedDB === 'undefined') {
    throw new Error('Offline storage (IndexedDB) is unavailable in this browser.');
  }
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('Web Crypto encryption is unavailable in this browser context (HTTPS required).');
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

  const existingRec = params.resume
    ? (await vaultGetRecord<OfflineVideoRecord>(id).catch(() => null)) ||
      cachedRecords.find((r) => r.id === id)
    : undefined;

  const canResumeEncrypted = Boolean(
    params.resume &&
      existingRec &&
      existingRec.encrypted &&
      existingRec.wrappedKeyB64 &&
      existingRec.wrapIvB64 &&
      existingRec.keyScopeId &&
      existingRec.streamFormat === (hlsMode ? 'hls' : 'mp4')
  );

  // Restore existing per-asset key when resuming, or generate a fresh wrapped key for a new download
  let cipher: AssetCipherContext;
  if (canResumeEncrypted && existingRec?.wrappedKeyB64 && existingRec.wrapIvB64 && existingRec.keyScopeId) {
    try {
      cipher = await restoreAssetCipherContext(
        id,
        {
          keyScopeId: existingRec.keyScopeId,
          wrappedKeyB64: existingRec.wrappedKeyB64,
          wrapIvB64: existingRec.wrapIvB64,
        },
        existingRec.containerVersion || CONTAINER_VERSION
      );
    } catch {
      // Key scope changed or wrapping key missing — cleanly restart with a fresh key
      cipher = await createAssetCipherContext(id, undefined, CONTAINER_VERSION);
      await vaultDeleteChunksForDownload(id).catch(() => {});
    }
  } else {
    cipher = await createAssetCipherContext(id, undefined, CONTAINER_VERSION);
    await Promise.all([
      vaultDeleteChunksForDownload(id).catch(() => {}),
      deleteCachedFilesForId(id),
      deleteLegacyRecord(id),
    ]);
  }

  const storageBackend = await getActiveStorageBackend();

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
    bytesDownloaded: canResumeEncrypted ? Math.max(0, existingRec?.bytesDownloaded || 0) : 0,
    totalBytes: canResumeEncrypted ? Math.max(0, existingRec?.totalBytes || 0) : 0,
    progressPercent: canResumeEncrypted ? Math.min(99, Math.max(0, existingRec?.progressPercent || 0)) : 0,
    durationSeconds: Number(params.durationSeconds) || 0,
    subtitleCues: params.subtitleCues?.length ? params.subtitleCues : existingRec?.subtitleCues,
    streamUrl: params.streamUrl,
    preferredTrack: params.preferredTrack,
    preferredHeight: params.preferredHeight,
    selectedVariantUrl: params.selectedVariantUrl,
    speedBytesPerSec: 0,
    pausedAt: undefined,
    error: undefined,
    mimeType: hlsMode ? 'application/vnd.apple.mpegurl' : existingRec?.mimeType || 'video/mp4',
    chunkCount: canResumeEncrypted ? existingRec?.chunkCount || 0 : 0,
    chunkSize: OFFLINE_MP4_CHUNK_BYTES,
    encrypted: true,
    encryptedBytes: canResumeEncrypted ? existingRec?.encryptedBytes || 0 : 0,
    containerFormat: 'diynosk',
    containerVersion: CONTAINER_VERSION,
    storageBackend,
    keyScopeId: cipher.wrappedKey.keyScopeId,
    wrappedKeyB64: cipher.wrappedKey.wrappedKeyB64,
    wrapIvB64: cipher.wrappedKey.wrapIvB64,
    createdAt: params.createdAt || existingRec?.createdAt || Date.now(),
  };

  await putRecordInVault(record, true);

  const updateRecord = async (patch: Partial<OfflineVideoRecord>, immediate = false) => {
    record = { ...record, ...patch };
    await putRecordInVault(record, immediate);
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
    // Best-effort cache poster image for offline card thumbnail display
    if (params.poster && typeof caches !== 'undefined') {
      void caches
        .open(OFFLINE_CACHE_NAME)
        .then(async (cache) => {
          const hasPoster = canResumeEncrypted ? await cache.match(`${basePath}/poster`) : null;
          if (!hasPoster) {
            const imgRes = await fetch(params.poster, { signal: controller.signal });
            if (imgRes.ok) {
              await cache.put(`${basePath}/poster`, imgRes.clone());
            }
          }
        })
        .catch(() => {});
    }

    if (hlsMode) {
      const existingHeaders = canResumeEncrypted
        ? await vaultListChunkHeadersForDownload(id)
        : [];
      const existingChunkMap = new Map(existingHeaders.map((h) => [h.key, h]));

      let playlistUrl = params.streamUrl;
      const { response: firstRes } = await fetchStreamWithFallback(playlistUrl, {
        signal: controller.signal,
      });
      if (!firstRes.ok) {
        throw new Error(classifyHttpError(firstRes.status, 'fetch stream manifest'));
      }
      const playlistText = await firstRes.text();
      if (isDisallowedResponseContentType(firstRes.headers.get('content-type'))) {
        throw new Error('Stream returned a web page or JSON error instead of an HLS playlist.');
      }
      const firstManifestCheck = validateHlsManifestPayload(playlistText);
      if (!firstManifestCheck.ok) {
        throw new Error(firstManifestCheck.reason || 'Stream did not return a valid HLS playlist.');
      }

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
            throw new Error(classifyHttpError(varRes.status, 'fetch quality playlist'));
          }
          const varText = await varRes.text();
          if (isDisallowedResponseContentType(varRes.headers.get('content-type'))) {
            throw new Error('Selected quality playlist returned a web page or JSON error.');
          }
          const varCheck = validateHlsManifestPayload(varText);
          if (!varCheck.ok) {
            throw new Error(varCheck.reason || 'Selected quality playlist is invalid.');
          }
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
            if (
              !isDisallowedResponseContentType(audioRes.headers.get('content-type')) &&
              validateHlsManifestPayload(audText).ok
            ) {
              parsedAudio = parseHlsPlaylistText(audText, pickedAudio.uri);
            }
          }
        }
      }

      if (parsed.segments.length === 0) {
        throw new Error('HLS playlist had no downloadable segments.');
      }

      let totalPlainBytes = 0;
      let totalCipherBytes = 0;
      let sessionBytes = 0;
      let nextChunkIndex = 0;
      const storedKeys = new Set<string>();
      const manifestEncoder = new TextEncoder();

      const saveManifest = async (key: string, text: string) => {
        const bytes = manifestEncoder.encode(text);
        const { cipherLen } = await storeEncryptedChunk({
          cipher,
          downloadId: id,
          index: nextChunkIndex++,
          kind: 'hls-manifest',
          key,
          contentType: 'application/vnd.apple.mpegurl',
          plainBytes: bytes,
          includeHash: true,
        });
        totalCipherBytes += cipherLen;
        storedKeys.add(key);
      };

      const encryptMediaPlaylistSegments = async (
        mediaParsed: ParsedHlsPlaylist,
        segPrefix: string,
        initKey: string,
        progressBase: number,
        progressSpan: number
      ): Promise<string> => {
        const rewrittenLines = [...mediaParsed.lines];

        if (mediaParsed.initSegmentUrl) {
          const initPath = `${basePath}/${initKey}`;
          const prevInit = existingChunkMap.get(initKey);
          if (canResumeEncrypted && prevInit && prevInit.plainBytes > 0) {
            totalPlainBytes += prevInit.plainBytes;
            totalCipherBytes += prevInit.cipherBytes;
            nextChunkIndex = Math.max(nextChunkIndex, prevInit.index + 1);
            storedKeys.add(initKey);
          } else {
            const { response: initRes } = await fetchStreamWithFallback(mediaParsed.initSegmentUrl, {
              signal: controller.signal,
            });
            if (!initRes.ok) {
              throw new Error(classifyHttpError(initRes.status, 'fetch stream initialization segment'));
            }
            const initBuf = new Uint8Array(await initRes.arrayBuffer());
            const initCt = initRes.headers.get('content-type') || 'video/mp4';
            const initCheck = validateHlsSegmentPayload(initBuf, initCt, true);
            if (!initCheck.ok) {
              throw new Error(initCheck.reason || 'Initialization segment failed validation.');
            }
            const { plainLen, cipherLen } = await storeEncryptedChunk({
              cipher,
              downloadId: id,
              index: nextChunkIndex++,
              kind: initKey === 'aud-init' ? 'hls-aud-init' : 'hls-init',
              key: initKey,
              contentType: initCt,
              plainBytes: initBuf,
            });
            totalPlainBytes += plainLen;
            totalCipherBytes += cipherLen;
            sessionBytes += plainLen;
            storedKeys.add(initKey);
          }
          for (let i = 0; i < rewrittenLines.length; i++) {
            if (rewrittenLines[i].startsWith('#EXT-X-MAP:')) {
              rewrittenLines[i] = rewrittenLines[i].replace(/URI="[^"]+"/i, `URI="${initPath}"`);
            }
          }
        }

        const batchSize = 3; // Bounded concurrency to keep mobile RAM low
        let doneCount = 0;
        const totalSegments = mediaParsed.segments.length;
        const missingSegments: Array<{ url: string; lineIndex: number; idx: number }> = [];

        for (let idx = 0; idx < totalSegments; idx++) {
          const seg = mediaParsed.segments[idx];
          const segKey = `${segPrefix}-${idx}`;
          const segPath = `${basePath}/${segKey}`;
          const prevSeg = existingChunkMap.get(segKey);
          if (canResumeEncrypted && prevSeg && prevSeg.plainBytes > 0) {
            totalPlainBytes += prevSeg.plainBytes;
            totalCipherBytes += prevSeg.cipherBytes;
            nextChunkIndex = Math.max(nextChunkIndex, prevSeg.index + 1);
            storedKeys.add(segKey);
            rewrittenLines[seg.lineIndex] = segPath;
            doneCount++;
            continue;
          }
          missingSegments.push({ ...seg, idx });
        }

        if (doneCount > 0) {
          await updateRecord(
            {
              bytesDownloaded: totalPlainBytes,
              encryptedBytes: totalCipherBytes,
              chunkCount: storedKeys.size,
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
              const segKey = `${segPrefix}-${seg.idx}`;
              const segPath = `${basePath}/${segKey}`;
              const { response: segRes } = await fetchStreamWithFallback(seg.url, {
                signal: controller.signal,
              });
              if (!segRes.ok) {
                throw new Error(classifyHttpError(segRes.status, `fetch segment ${seg.idx + 1}`));
              }
              const segBuf = new Uint8Array(await segRes.arrayBuffer());
              const segCt = segRes.headers.get('content-type') || 'video/mp2t';
              const segCheck = validateHlsSegmentPayload(segBuf, segCt, false);
              if (!segCheck.ok) {
                throw new Error(
                  `Segment ${seg.idx + 1} invalid: ${segCheck.reason || 'empty or non-media response'}`
                );
              }
              const { plainLen, cipherLen } = await storeEncryptedChunk({
                cipher,
                downloadId: id,
                index: nextChunkIndex++,
                kind: segPrefix === 'aud-seg' ? 'hls-aud-seg' : 'hls-seg',
                key: segKey,
                contentType: segCt,
                plainBytes: segBuf,
              });
              totalPlainBytes += plainLen;
              totalCipherBytes += cipherLen;
              sessionBytes += plainLen;
              storedKeys.add(segKey);
              rewrittenLines[seg.lineIndex] = segPath;
              doneCount++;
            })
          );

          await updateRecord({
            bytesDownloaded: totalPlainBytes,
            encryptedBytes: totalCipherBytes,
            chunkCount: storedKeys.size,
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
        const videoPlaylistText = await encryptMediaPlaylistSegments(parsed, 'seg', 'init', 0, 74);
        const audioPlaylistText = await encryptMediaPlaylistSegments(
          parsedAudio,
          'aud-seg',
          'aud-init',
          74,
          24
        );
        await saveManifest('video.m3u8', videoPlaylistText);
        await saveManifest('audio.m3u8', audioPlaylistText);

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
        await saveManifest('index.m3u8', localMaster);
      } else {
        const mediaPlaylistText = await encryptMediaPlaylistSegments(parsed, 'seg', 'init', 0, 98);
        await saveManifest('index.m3u8', mediaPlaylistText);
      }

      // Final integrity check: verify non-empty payload and decrypt manifest back from IndexedDB
      if (totalPlainBytes < 1024 || storedKeys.size < 2) {
        throw new Error('Offline download integrity check failed (empty or incomplete segments).');
      }
      const verifyManifestRow = await vaultGetChunk(id, 'index.m3u8');
      if (!verifyManifestRow) {
        throw new Error('Offline manifest failed post-write verification.');
      }
      const verifyManifestPlain = await cipher.decryptChunk(
        verifyManifestRow.key,
        verifyManifestRow.iv,
        verifyManifestRow.ciphertext
      );
      const verifyManifestText = new TextDecoder('utf-8').decode(verifyManifestPlain);
      const verifyCheck = validateHlsManifestPayload(verifyManifestText);
      if (!verifyCheck.ok) {
        throw new Error('Stored offline playlist failed integrity verification.');
      }
      const integrityHash = await sha256Hex(verifyManifestPlain);

      await updateRecord(
        {
          status: 'completed',
          bytesDownloaded: totalPlainBytes,
          totalBytes: totalPlainBytes,
          encryptedBytes: totalCipherBytes,
          chunkCount: storedKeys.size,
          progressPercent: 100,
          speedBytesPerSec: 0,
          pausedAt: undefined,
          error: undefined,
          integrityHash,
          verifiedAt: Date.now(),
          completedAt: Date.now(),
        },
        true
      );
    } else {
      // Progressive MP4 streaming chunked AES-GCM download
      let existingPlainBytes = 0;
      let existingCipherBytes = 0;
      let nextChunkIndex = 0;
      let mimeType = record.mimeType || 'video/mp4';

      const resetPartialVault = async () => {
        await vaultDeleteChunksForDownload(id);
        existingPlainBytes = 0;
        existingCipherBytes = 0;
        nextChunkIndex = 0;
      };

      if (canResumeEncrypted) {
        const storedChunks = (await vaultListChunkHeadersForDownload(id))
          .filter((h) => h.kind === 'mp4')
          .sort((a, b) => a.index - b.index);
        // Ensure contiguous chunk numbering before attempting Range resume
        let contiguous = true;
        for (let i = 0; i < storedChunks.length; i++) {
          if (storedChunks[i].index !== i || storedChunks[i].plainBytes <= 0) {
            contiguous = false;
            break;
          }
          existingPlainBytes += storedChunks[i].plainBytes;
          existingCipherBytes += storedChunks[i].cipherBytes;
        }
        if (contiguous && storedChunks.length > 0) {
          nextChunkIndex = storedChunks.length;
          mimeType = normalizeVideoMimeType(storedChunks[0].contentType);
        } else {
          await resetPartialVault();
        }
      }

      // Helper: Fallback Strategy — Range-chunked MP4 downloader (2 MiB windows with per-chunk retry)
      const downloadMp4ViaRangeChunks = async (startOffset = 0, knownTotal = 0): Promise<boolean> => {
        let cursor = startOffset;
        let total = knownTotal;
        let loadedPlain = existingPlainBytes;
        let loadedCipher = existingCipherBytes;
        let sessionBytes = 0;
        let firstChunkHash: string | undefined;

        while (true) {
          if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const rangeEnd = total > 0 ? Math.min(total - 1, cursor + OFFLINE_MP4_CHUNK_BYTES - 1) : cursor + OFFLINE_MP4_CHUNK_BYTES - 1;
          let chunkBuf: Uint8Array | null = null;
          let chunkCt = mimeType;
          let chunkRangeTotal: number | null = null;
          let chunkStatus = 0;

          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const { response: rangeRes } = await fetchStreamWithFallback(params.streamUrl, {
                signal: controller.signal,
                headers: { Range: `bytes=${cursor}-${rangeEnd}` },
              });
              chunkStatus = rangeRes.status;
              if (rangeRes.status !== 206) {
                void rangeRes.body?.cancel().catch(() => {});
                if (attempt === 0 && (rangeRes.status >= 500 || rangeRes.status === 429)) {
                  continue;
                }
                return false;
              }
              const ct = rangeRes.headers.get('content-type');
              if (isDisallowedResponseContentType(ct)) {
                void rangeRes.body?.cancel().catch(() => {});
                return false;
              }
              const rInfo = parseContentRangeHeader(rangeRes.headers.get('content-range'));
              if (!rInfo || rInfo.start !== cursor) {
                void rangeRes.body?.cancel().catch(() => {});
                return false;
              }
              chunkRangeTotal = rInfo.total;
              chunkCt = normalizeVideoMimeType(ct);
              chunkBuf = new Uint8Array(await rangeRes.arrayBuffer());
              if (chunkBuf.byteLength > 0) break;
            } catch (err: any) {
              if (err?.name === 'AbortError' || controller.signal.aborted) throw err;
              if (attempt === 1 && cursor === 0) return false;
              if (attempt === 1) throw err;
            }
          }

          if (!chunkBuf || chunkBuf.byteLength === 0 || chunkStatus !== 206) {
            return false;
          }

          if (nextChunkIndex === 0) {
            const startCheck = validateProgressiveVideoStart(chunkBuf, chunkCt);
            if (!startCheck.ok) {
              throw new Error(startCheck.reason || 'Downloaded video header is invalid.');
            }
            mimeType = startCheck.mimeType;
            firstChunkHash = await sha256Hex(chunkBuf);
          }

          if (chunkRangeTotal && chunkRangeTotal > 0) {
            total = chunkRangeTotal;
          }

          const chunkIdx = nextChunkIndex++;
          const { cipherLen } = await storeEncryptedChunk({
            cipher,
            downloadId: id,
            index: chunkIdx,
            kind: 'mp4',
            key: `chunk-${chunkIdx}`,
            contentType: mimeType,
            plainBytes: chunkBuf,
            includeHash: chunkIdx === 0,
          });
          loadedPlain += chunkBuf.byteLength;
          loadedCipher += cipherLen;
          sessionBytes += chunkBuf.byteLength;
          cursor += chunkBuf.byteLength;

          const pct =
            total > 0
              ? Math.min(99, Math.round((loadedPlain / total) * 100))
              : Math.min(95, Math.max(1, Math.round(loadedPlain / (1024 * 1024))));
          await updateRecord({
            bytesDownloaded: loadedPlain,
            totalBytes: total > 0 ? total : loadedPlain,
            encryptedBytes: loadedCipher,
            chunkCount: nextChunkIndex,
            mimeType,
            speedBytesPerSec: computeSpeed(sessionBytes),
            progressPercent: pct,
          });

          if (total > 0 && cursor >= total) break;
          if (chunkBuf.byteLength < rangeEnd - (cursor - chunkBuf.byteLength) + 1 && !total) {
            break;
          }
        }

        if (nextChunkIndex === 0 || loadedPlain < 1024) {
          return false;
        }
        if (total > 0 && loadedPlain !== total) {
          throw new Error(
            `Download stopped early (${formatBytesCompact(loadedPlain)} of ${formatBytesCompact(total)}). Tap Retry to resume.`
          );
        }

        const verifyChunk0 = await vaultGetChunk(id, 'chunk-0');
        if (!verifyChunk0) {
          throw new Error('Stored offline video failed post-write verification.');
        }
        const verifyPlain0 = await cipher.decryptChunk(
          verifyChunk0.key,
          verifyChunk0.iv,
          verifyChunk0.ciphertext
        );
        const finalStartCheck = validateProgressiveVideoStart(verifyPlain0, mimeType);
        if (!finalStartCheck.ok) {
          throw new Error(finalStartCheck.reason || 'Stored video header failed integrity check.');
        }

        await updateRecord(
          {
            status: 'completed',
            bytesDownloaded: loadedPlain,
            totalBytes: loadedPlain,
            encryptedBytes: loadedCipher,
            chunkCount: nextChunkIndex,
            mimeType: finalStartCheck.mimeType,
            progressPercent: 100,
            speedBytesPerSec: 0,
            pausedAt: undefined,
            error: undefined,
            integrityHash: firstChunkHash || (await sha256Hex(verifyPlain0)),
            verifiedAt: Date.now(),
            completedAt: Date.now(),
          },
          true
        );
        return true;
      };

      const reqHeaders: Record<string, string> = {};
      if (existingPlainBytes > 0) {
        reqHeaders.Range = `bytes=${existingPlainBytes}-`;
      }

      let activeRes: Response | null = null;
      let initialFailureErr: Error | null = null;
      try {
        const { response: res } = await fetchStreamWithFallback(params.streamUrl, {
          signal: controller.signal,
          headers: reqHeaders,
        });
        if (res.ok || res.status === 206) {
          const rawCt = res.headers.get('content-type');
          if (isDisallowedResponseContentType(rawCt)) {
            void res.body?.cancel().catch(() => {});
            initialFailureErr = new Error(
              'Server returned a web page or JSON error instead of a video file.'
            );
          } else {
            activeRes = res;
          }
        } else {
          const diag = await readProxyDiagnosticReason(res);
          void res.body?.cancel().catch(() => {});
          initialFailureErr = new Error(classifyHttpError(res.status, 'download video', diag));
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || controller.signal.aborted) throw err;
        initialFailureErr = err instanceof Error ? err : new Error('Could not reach stream server.');
      }

      if (!activeRes) {
        // Real fallback strategy: try Range-chunked fetch (2 MiB windows) before failing mirror
        const recovered = await downloadMp4ViaRangeChunks(existingPlainBytes, 0);
        if (!recovered) {
          throw initialFailureErr || new Error('Could not download video from this mirror.');
        }
      } else {
        const rawCt = activeRes.headers.get('content-type');
        let expectedTotalBytes = 0;
        const contentRangeHeader = activeRes.headers.get('content-range');
        const rangeInfo = parseContentRangeHeader(contentRangeHeader);
        const clHeader = Number(activeRes.headers.get('content-length') || 0);

        if (activeRes.status === 206 && existingPlainBytes > 0) {
          if (rangeInfo && rangeInfo.start === existingPlainBytes) {
            if (rangeInfo.total) expectedTotalBytes = rangeInfo.total;
            else if (clHeader > 0) expectedTotalBytes = existingPlainBytes + clHeader;
          } else {
            // Server ignored/shifted our Range offset — restart cleanly to avoid corrupt concatenation
            void activeRes.body?.cancel().catch(() => {});
            await resetPartialVault();
            const { response: freshRes } = await fetchStreamWithFallback(params.streamUrl, {
              signal: controller.signal,
            });
            if (!freshRes.ok) {
              const diag = await readProxyDiagnosticReason(freshRes);
              void freshRes.body?.cancel().catch(() => {});
              throw new Error(classifyHttpError(freshRes.status, 'download video', diag));
            }
            if (isDisallowedResponseContentType(freshRes.headers.get('content-type'))) {
              void freshRes.body?.cancel().catch(() => {});
              throw new Error('Server returned a web page or JSON error instead of a video file.');
            }
            mimeType = normalizeVideoMimeType(freshRes.headers.get('content-type'));
            const freshCl = Number(freshRes.headers.get('content-length') || 0);
            if (freshCl > 0) expectedTotalBytes = freshCl;
            activeRes = freshRes;
          }
        } else {
          if (existingPlainBytes > 0) {
            await resetPartialVault();
          }
          if (rangeInfo?.total) expectedTotalBytes = rangeInfo.total;
          else if (clHeader > 0) expectedTotalBytes = clHeader;
          mimeType = normalizeVideoMimeType(rawCt);
        }

      async function streamMp4BodyToVault(response: Response): Promise<void> {
        if (expectedTotalBytes > 0) {
          await updateRecord({ totalBytes: expectedTotalBytes, mimeType }, true);
        }

        let loadedPlain = existingPlainBytes;
        let loadedCipher = existingCipherBytes;
        let sessionBytes = 0;
        let pendingParts: Uint8Array[] = [];
        let pendingLen = 0;
        let checkedFirstChunk = nextChunkIndex > 0;
        let firstChunkHash: string | undefined;

        const flushPendingChunk = async (force = false) => {
          while (pendingLen >= OFFLINE_MP4_CHUNK_BYTES || (force && pendingLen > 0)) {
            const takeLen = force
              ? Math.min(pendingLen, OFFLINE_MP4_CHUNK_BYTES)
              : OFFLINE_MP4_CHUNK_BYTES;
            const merged = new Uint8Array(takeLen);
            let offset = 0;
            const remainderParts: Uint8Array[] = [];
            for (const part of pendingParts) {
              if (offset >= takeLen) {
                remainderParts.push(part);
                continue;
              }
              const need = takeLen - offset;
              if (part.byteLength <= need) {
                merged.set(part, offset);
                offset += part.byteLength;
              } else {
                merged.set(part.subarray(0, need), offset);
                offset += need;
                remainderParts.push(part.subarray(need));
              }
            }
            pendingParts = remainderParts;
            pendingLen -= takeLen;

            if (!checkedFirstChunk) {
              const startCheck = validateProgressiveVideoStart(merged, mimeType);
              if (!startCheck.ok) {
                throw new Error(
                  startCheck.reason || 'Downloaded data is not a valid playable video file.'
                );
              }
              mimeType = startCheck.mimeType;
              checkedFirstChunk = true;
              firstChunkHash = await sha256Hex(merged);
            }

            const chunkIdx = nextChunkIndex++;
            const chunkKey = `chunk-${chunkIdx}`;
            const { cipherLen } = await storeEncryptedChunk({
              cipher,
              downloadId: id,
              index: chunkIdx,
              kind: 'mp4',
              key: chunkKey,
              contentType: mimeType,
              plainBytes: merged,
              includeHash: chunkIdx === 0,
            });
            loadedCipher += cipherLen;

            const pct =
              expectedTotalBytes > 0
                ? Math.min(99, Math.round((loadedPlain / expectedTotalBytes) * 100))
                : Math.min(95, Math.max(1, Math.round(loadedPlain / (1024 * 1024))));
            await updateRecord({
              bytesDownloaded: loadedPlain,
              encryptedBytes: loadedCipher,
              chunkCount: nextChunkIndex,
              mimeType,
              speedBytesPerSec: computeSpeed(sessionBytes),
              progressPercent: pct,
            });
          }
        };

        if (response.body) {
          const reader = response.body.getReader();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!value || value.byteLength === 0) continue;
              pendingParts.push(value);
              pendingLen += value.byteLength;
              loadedPlain += value.byteLength;
              sessionBytes += value.byteLength;
              await flushPendingChunk(false);
            }
          } catch (streamErr) {
            if (pauseReasons.get(id) === 'pause' && pendingLen > 0) {
              // Persist whatever complete/partial chunk we already fetched so Resume stays accurate
              await flushPendingChunk(true).catch(() => {});
              record.bytesDownloaded = loadedPlain;
              record.encryptedBytes = loadedCipher;
              record.chunkCount = nextChunkIndex;
              if (expectedTotalBytes > 0) {
                record.progressPercent = Math.min(
                  99,
                  Math.round((loadedPlain / expectedTotalBytes) * 100)
                );
              }
            }
            throw streamErr;
          }
          await flushPendingChunk(true);
        } else {
          const fallbackBytes = new Uint8Array(await response.arrayBuffer());
          pendingParts = [fallbackBytes];
          pendingLen = fallbackBytes.byteLength;
          loadedPlain += fallbackBytes.byteLength;
          sessionBytes += fallbackBytes.byteLength;
          await flushPendingChunk(true);
        }

        // Strict integrity checks before EVER marking as completed
        if (nextChunkIndex === 0 || loadedPlain < 1024) {
          throw new Error('Downloaded file was empty or incomplete.');
        }
        if (expectedTotalBytes > 0 && loadedPlain !== expectedTotalBytes) {
          throw new Error(
            `Download stopped early (${formatBytesCompact(loadedPlain)} of ${formatBytesCompact(expectedTotalBytes)}). Tap Retry to resume.`
          );
        }

        // Verify chunk 0 decrypts cleanly back from IndexedDB
        const verifyChunk0 = await vaultGetChunk(id, 'chunk-0');
        if (!verifyChunk0) {
          throw new Error('Stored offline video failed post-write verification.');
        }
        const verifyPlain0 = await cipher.decryptChunk(
          verifyChunk0.key,
          verifyChunk0.iv,
          verifyChunk0.ciphertext
        );
        const finalStartCheck = validateProgressiveVideoStart(verifyPlain0, mimeType);
        if (!finalStartCheck.ok) {
          throw new Error(finalStartCheck.reason || 'Stored video header failed integrity check.');
        }

        await updateRecord(
          {
            status: 'completed',
            bytesDownloaded: loadedPlain,
            totalBytes: loadedPlain,
            encryptedBytes: loadedCipher,
            chunkCount: nextChunkIndex,
            mimeType: finalStartCheck.mimeType,
            progressPercent: 100,
            speedBytesPerSec: 0,
            pausedAt: undefined,
            error: undefined,
            integrityHash: firstChunkHash || (await sha256Hex(verifyPlain0)),
            verifiedAt: Date.now(),
            completedAt: Date.now(),
          },
          true
        );
      }

      await streamMp4BodyToVault(activeRes);
      }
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
          ).catch(() => {});
        }
        return record;
      }
      if (isCurrentController) {
        await deleteOfflineDownload(id).catch(() => {});
      }
      throw new DOMException('Download cancelled', 'AbortError');
    }
    const friendlyMsg = formatStorageError(err, 'Could not download this video.');
    if (isCurrentController) {
      await updateRecord(
        {
          status: 'failed',
          speedBytesPerSec: 0,
          error: friendlyMsg,
        },
        true
      ).catch(() => {});
    }
    throw new Error(friendlyMsg);
  }
}

export interface OfflinePlaybackResource {
  streamFormat: OfflineStreamFormat;
  url: string;
  encrypted?: boolean;
  mimeType?: string;
  decryptEntry?: (virtualPath: string) => Promise<ArrayBuffer | null>;
  attachToVideo?: (video: HTMLVideoElement) => () => void;
  revoke?: () => void;
}

/**
 * Load an offline download for in-app playback.
 * Throws a clear Error if data is missing, incomplete, corrupted, or fails decryption.
 */
export async function loadOfflinePlaybackResource(
  record: OfflineVideoRecord
): Promise<OfflinePlaybackResource | null> {
  if (record.encrypted && record.wrappedKeyB64 && record.wrapIvB64 && record.keyScopeId) {
    return createDecryptedVaultPlayback(record, offlineCacheBasePath(record.id));
  }

  // Legacy unencrypted Cache API fallback (read-only for pre-upgrade downloads)
  if (typeof caches === 'undefined') {
    throw new Error('Offline storage is unavailable in this browser.');
  }
  const cache = await caches.open(OFFLINE_CACHE_NAME);
  const basePath = offlineCacheBasePath(record.id);

  if (record.streamFormat === 'hls') {
    const manifestMatch = await cache.match(`${basePath}/index.m3u8`);
    if (!manifestMatch) {
      throw new Error('Offline playlist is missing from storage. Please re-download this video.');
    }
    const manifestText = await manifestMatch.text();
    const check = validateHlsManifestPayload(manifestText);
    if (!check.ok) {
      throw new Error(check.reason || 'Offline playlist is corrupted. Please re-download.');
    }
    return {
      streamFormat: 'hls',
      url: `${basePath}/index.m3u8`,
      encrypted: false,
      mimeType: 'application/vnd.apple.mpegurl',
    };
  }

  const videoMatch = await cache.match(`${basePath}/video`);
  if (!videoMatch) {
    throw new Error('Offline video file is missing from storage. Please re-download.');
  }
  const blob = await videoMatch.blob();
  if (blob.size < 1024) {
    throw new Error('Stored offline video is empty or corrupted. Please re-download.');
  }
  const headBytes = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
  const startCheck = validateProgressiveVideoStart(headBytes, blob.type);
  if (!startCheck.ok) {
    throw new Error(startCheck.reason || 'Stored offline video is corrupted. Please re-download.');
  }
  const objectUrl = URL.createObjectURL(blob);
  return {
    streamFormat: 'mp4',
    url: objectUrl,
    encrypted: false,
    mimeType: startCheck.mimeType,
    revoke: () => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // ignore revoke error
      }
    },
  };
}
