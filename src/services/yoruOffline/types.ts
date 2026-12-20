/**
 * Core types, constants, and state machine definitions for the YORU-ENC
 * encrypted offline download and Service Worker playback engine.
 */

export const YORU_OFFLINE_ROUTE_PREFIX = '/__yoru_offline__/media/';
export const YORU_CONTAINER_MAGIC = 'YORUENC1';
export const YORU_CONTAINER_VERSION = 1;
export const YORU_CONTAINER_EXTENSION = '.yoru';
export const YORU_CONTAINER_MIME = 'application/vnd.yoru.offline-video';

export const YORU_DB_NAME = 'yoru-offline-db-v1';
export const YORU_DB_VERSION = 1;
export const YORU_MASTER_KEYS_STORE = 'master_keys';
export const YORU_VIDEOS_STORE = 'videos';
export const YORU_CHUNKS_STORE = 'chunks';
export const YORU_QUEUE_STORE = 'queue_state';

export const YORU_OPFS_ROOT_DIR = 'yoru-offline-v1';
export const YORU_DEFAULT_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MiB
export const YORU_DEFAULT_KEY_SCOPE = 'installation-local';
export const YORU_MAX_CONCURRENT_DOWNLOADS = 2;

export type YoruDownloadState =
  | 'waiting'
  | 'resolving'
  | 'downloading'
  | 'encrypting'
  | 'verifying'
  | 'completed'
  | 'paused'
  | 'failed';

export type YoruStreamFormat = 'mp4' | 'webm' | 'hls' | 'dash';
export type YoruStorageBackend = 'opfs' | 'indexeddb';
export type YoruChunkKind =
  | 'video-chunk'
  | 'manifest'
  | 'init-segment'
  | 'media-segment'
  | 'audio-manifest'
  | 'audio-init'
  | 'audio-segment'
  | 'subtitle'
  | 'poster';

export interface YoruWrappedKey {
  keyScopeId: string;
  wrappedKeyB64: string;
  wrapIvB64: string;
  algorithm: 'AES-GCM';
  length: 256;
}

export interface YoruChunkRecord {
  /** `${videoId}::${key}` */
  id: string;
  videoId: string;
  /** Monotonic ordering index within its kind/sequence */
  index: number;
  kind: YoruChunkKind;
  /** Relative virtual path inside `/__yoru_offline__/media/<videoId>/` */
  key: string;
  contentType: string;
  /** Unencrypted byte offset for progressive mp4/webm chunks */
  byteStart?: number;
  /** Inclusive unencrypted byte end for progressive mp4/webm chunks */
  byteEnd?: number;
  plainBytes: number;
  cipherBytes: number;
  /** 12-byte unique random AES-GCM IV */
  iv: Uint8Array;
  /** SHA-256 hex digest of the plaintext bytes for integrity verification */
  sha256: string;
  /** Optional inline ciphertext when using IndexedDB fallback */
  ciphertext?: ArrayBuffer;
  /** Where the encrypted bytes actually live */
  storageBackend: YoruStorageBackend;
  /** Relative OPFS path when storageBackend === 'opfs' */
  opfsFileKey?: string;
  createdAt: number;
}

export interface YoruSubtitleTrack {
  id: string;
  language: string;
  label: string;
  /** Virtual local key stored inside the encrypted chunk store */
  key: string;
  contentType: string;
}

export interface YoruDashTrackDescriptor {
  kind: 'video' | 'audio';
  mimeType: string;
  codecs: string;
  bandwidth: number;
  width?: number;
  height?: number;
  language?: string;
  initKey?: string;
  segmentKeys: string[];
  segmentDurationsSec?: number[];
  timescale?: number;
}

export interface YoruVerificationReport {
  verifiedAt: number;
  allBytesDownloaded: boolean;
  allChunksPersisted: boolean;
  integrityVerified: boolean;
  keyAndMetadataPresent: boolean;
  playbackSelfTestPassed: boolean;
  checkedChunks: number;
  totalPlainBytes: number;
  error?: string;
}

export interface YoruVideoRecord {
  id: string;
  /** Deduplication key matching watchIdentity + season + episode */
  mediaKey: string;
  watchIdentity: string;
  title: string;
  kind: 'Film' | 'Series' | 'Anime';
  format?: string;
  season: number;
  episode: number;
  episodeLabel: string;
  poster: string;
  year: string;
  genres: string[];
  quality: string;
  streamFormat: YoruStreamFormat;
  mimeType: string;
  sourceLabel: string;
  sourceUrl?: string;
  preferredTrack?: 'sub' | 'dub';
  preferredHeight?: number;
  selectedVariantUrl?: string;
  containerFormat: 'YORU-ENC';
  containerVersion: number;
  status: YoruDownloadState;
  storageBackend: YoruStorageBackend;
  bytesDownloaded: number;
  totalBytes: number;
  encryptedBytes: number;
  chunkSize: number;
  chunkCount: number;
  completedSegments: number;
  totalSegments: number;
  progressPercent: number;
  speedBytesPerSec: number;
  durationSeconds: number;
  wrappedKey?: YoruWrappedKey;
  masterManifestKey?: string;
  dashTracks?: YoruDashTrackDescriptor[];
  subtitleTracks?: YoruSubtitleTrack[];
  hasPosterChunk?: boolean;
  verification?: YoruVerificationReport;
  legacyCompatible?: boolean;
  error?: string;
  errorCode?: 'drm' | 'cors' | 'expired' | 'quota' | 'network' | 'invalid-media' | 'integrity' | 'storage' | 'unknown';
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  pausedAt?: number;
}

export interface YoruQueueStateEntry {
  key: 'queue';
  pendingIds: string[];
  updatedAt: number;
}

export interface YoruStorageStatus {
  usageBytes: number;
  quotaBytes: number;
  freeBytes: number;
  persisted: boolean;
  backend: YoruStorageBackend;
  yoruBytes: number;
  partialBytes: number;
}

export interface YoruDownloadRequest {
  mediaKey?: string;
  watchIdentity: string;
  title: string;
  kind: 'Film' | 'Series' | 'Anime';
  format?: string;
  season: number;
  episode: number;
  episodeLabel: string;
  poster: string;
  year: string;
  genres: string[];
  quality: string;
  preferredTrack?: 'sub' | 'dub';
  preferredHeight?: number;
  selectedVariantUrl?: string;
  sourceLabel: string;
  sourceUrl: string;
  durationSeconds: number;
  /** Optional subtitle text (VTT/SRT) to encrypt alongside the video */
  inlineSubtitleVtt?: string;
  subtitleLanguage?: string;
  subtitleLabel?: string;
  /** Optional callback to re-resolve an expired signed URL using the app's source resolver */
  resolveSourceUrl?: (ctx: {
    videoId: string;
    previousUrl: string;
    attempt: number;
  }) => Promise<{ url: string; sourceLabel?: string; selectedVariantUrl?: string } | null>;
}

export interface YoruVirtualPaths {
  baseUrl: string;
  manifestUrl: string;
  posterUrl: string;
}

export function buildYoruVideoId(
  watchIdentity: string,
  season: number,
  episode: number
): string {
  const s = Math.max(1, Math.floor(Number(season) || 1));
  const e = Math.max(1, Math.floor(Number(episode) || 1));
  const raw = `${watchIdentity}__s${s}e${e}`;
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/_+/g, '_').slice(0, 120);
}

export function buildYoruMediaKey(
  watchIdentity: string,
  season: number,
  episode: number
): string {
  const s = Math.max(1, Math.floor(Number(season) || 1));
  const e = Math.max(1, Math.floor(Number(episode) || 1));
  return `${watchIdentity}::${s}:${e}`;
}

export function buildYoruVirtualBasePath(videoId: string): string {
  return `${YORU_OFFLINE_ROUTE_PREFIX}${encodeURIComponent(videoId)}`;
}

export function buildYoruVirtualUrl(videoId: string, entryKey: string): string {
  const safeKey = String(entryKey || '').replace(/^\/+/, '');
  return `${buildYoruVirtualBasePath(videoId)}/${safeKey}`;
}

export function getYoruVirtualPaths(
  videoId: string,
  streamFormat: YoruStreamFormat,
  masterManifestKey?: string
): YoruVirtualPaths {
  const baseUrl = buildYoruVirtualBasePath(videoId);
  const defaultManifest =
    streamFormat === 'hls'
      ? 'index.m3u8'
      : streamFormat === 'dash'
        ? 'manifest.mpd'
        : 'video';
  return {
    baseUrl,
    manifestUrl: `${baseUrl}/${masterManifestKey || defaultManifest}`,
    posterUrl: `${baseUrl}/poster`,
  };
}

export const YORU_STATE_LABELS: Record<YoruDownloadState, string> = {
  waiting: 'Waiting',
  resolving: 'Resolving Source',
  downloading: 'Downloading',
  encrypting: 'Encrypting',
  verifying: 'Verifying',
  completed: 'Completed',
  paused: 'Paused',
  failed: 'Failed',
};

export const YORU_STATE_LABELS_AR: Record<YoruDownloadState, string> = {
  waiting: 'في الانتظار',
  resolving: 'جاري التحقق من المصدر',
  downloading: 'جاري التحميل',
  encrypting: 'جاري التشفير',
  verifying: 'جاري التحقق من السلامة',
  completed: 'مكتمل',
  paused: 'متوقف مؤقتًا',
  failed: 'فشل',
};
