/**
 * Real Download Queue & Strict 8-State Machine for YORU-ENC Offline Engine.
 *
 * States:
 *   waiting -> resolving -> downloading -> encrypting -> verifying -> completed
 *   (any active state can transition to `paused` or `failed`)
 *
 * Guarantees:
 * - Bounded concurrency (default 2 parallel downloads).
 * - Deduplicates identical mediaKey (same title/season/episode).
 * - Real progress %, downloaded bytes, total bytes (when known), and speed.
 * - Full resume across browser reloads:
 *     - MP4/WebM: resumes from the last persisted encrypted chunk byte offset via HTTP `Range`.
 *     - HLS/DASH: skips already persisted & verified encrypted segments.
 * - Never uses `fetch(..., { mode: 'no-cors' })`.
 * - Expired signed URLs automatically invoke `resolveSourceUrl` callback when provided.
 * - Strictly blocks transition to `completed` until all 5 verification checks pass:
 *     1. allBytesDownloaded
 *     2. allChunksPersisted
 *     3. integrityVerified (AES-GCM auth + SHA-256)
 *     4. keyAndMetadataPresent
 *     5. playbackSelfTestPassed (virtual Range / manifest read via rangeServer)
 */

import {
  createYoruCipherContext,
  restoreYoruCipherContext,
  type YoruCipherContext,
} from './crypto';
import {
  buildLocalDashMpd,
  buildLocalHlsMasterPlaylist,
  buildLocalHlsMediaPlaylist,
  parseYoruDashManifest,
  parseYoruHlsManifest,
  pickBestHlsAudio,
  pickBestHlsVariant,
} from './parsers';
import { evictYoruCipherCache, handleYoruOfflineRequest } from './rangeServer';
import {
  detectSourceFromResponse,
  isAllowedSourceUrl,
  isBlobUrl,
  looksLikeHtmlOrJsonPayload,
} from './sourceDetector';
import {
  checkYoruQuotaHeadroom,
  formatYoruStorageError,
  getYoruStorageDriver,
  isQuotaExceededError,
  requestPersistentYoruStorage,
} from './storage';
import {
  buildYoruMediaKey,
  buildYoruVideoId,
  getYoruVirtualPaths,
  YORU_CONTAINER_VERSION,
  YORU_DEFAULT_CHUNK_BYTES,
  YORU_MAX_CONCURRENT_DOWNLOADS,
  type YoruChunkKind,
  type YoruChunkRecord,
  type YoruDashTrackDescriptor,
  type YoruDownloadRequest,
  type YoruDownloadState,
  type YoruSubtitleTrack,
  type YoruVerificationReport,
  type YoruVideoRecord,
} from './types';

export interface YoruDownloadManagerOptions {
  maxConcurrent?: number;
  chunkSizeBytes?: number;
  fetchImpl?: typeof fetch;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

class YoruDownloadError extends Error {
  code: NonNullable<YoruVideoRecord['errorCode']>;
  status?: number;
  constructor(
    message: string,
    code: NonNullable<YoruVideoRecord['errorCode']>,
    status?: number
  ) {
    super(message);
    this.name = 'YoruDownloadError';
    this.code = code;
    this.status = status;
  }
}

function classifyHttpError(status: number, context: string): YoruDownloadError {
  if (status === 401 || status === 403) {
    return new YoruDownloadError(
      `${context}: access denied (HTTP ${status}). Link may be expired or hotlink-protected.`,
      status === 401 ? 'expired' : 'cors',
      status
    );
  }
  if (status === 404 || status === 410) {
    return new YoruDownloadError(
      `${context}: media link expired or not found (HTTP ${status}).`,
      'expired',
      status
    );
  }
  return new YoruDownloadError(`${context}: server responded HTTP ${status}.`, 'network', status);
}

function classifyThrownError(err: unknown): YoruDownloadError {
  if (err instanceof YoruDownloadError) return err;
  if (isQuotaExceededError(err)) {
    return new YoruDownloadError(formatYoruStorageError(err), 'quota');
  }
  const msg = err instanceof Error ? err.message : String(err || 'Download failed.');
  if (/drm|contentprotection|ext-x-key/i.test(msg)) {
    return new YoruDownloadError(msg, 'drm');
  }
  if (/integrity|authentication failed|mismatch|tampered/i.test(msg)) {
    return new YoruDownloadError(msg, 'integrity');
  }
  if (/html\/json|empty response|corrupted|magic|unsupported/i.test(msg)) {
    return new YoruDownloadError(msg, 'invalid-media');
  }
  if (/cors|failed to fetch|networkerror/i.test(msg)) {
    return new YoruDownloadError(
      'Network or CORS block prevented downloading this source.',
      'cors'
    );
  }
  return new YoruDownloadError(msg, 'unknown');
}

function isAbortError(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'AbortError';
}

function normalizeProxyIfNeeded(url: string): string {
  const clean = String(url || '').trim();
  if (!clean) return '';
  if (clean.startsWith('/api/media/proxy')) return clean;
  return clean;
}

export class YoruDownloadManager {
  private maxConcurrent: number;
  private chunkSizeBytes: number;
  private fetchImpl: typeof fetch;
  private activeControllers = new Map<string, AbortController>();
  private pauseIntents = new Map<string, 'pause' | 'cancel'>();
  private activeRequests = new Map<string, YoruDownloadRequest>();
  private pendingQueue: string[] = [];
  private listeners = new Set<(records: YoruVideoRecord[]) => void>();
  private cachedVideos: YoruVideoRecord[] = [];
  private hydrated = false;

  constructor(options?: YoruDownloadManagerOptions) {
    this.maxConcurrent = Math.max(1, options?.maxConcurrent || YORU_MAX_CONCURRENT_DOWNLOADS);
    this.chunkSizeBytes = Math.max(64 * 1024, options?.chunkSizeBytes || YORU_DEFAULT_CHUNK_BYTES);
    this.fetchImpl = options?.fetchImpl || ((input, init) => fetch(input, init));
  }

  subscribe(listener: (records: YoruVideoRecord[]) => void): () => void {
    this.listeners.add(listener);
    listener([...this.cachedVideos]);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async emitAll(): Promise<void> {
    const driver = getYoruStorageDriver();
    const videos = await driver.getAllVideos();
    videos.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    this.cachedVideos = videos;
    const snapshot = [...videos];
    for (const cb of this.listeners) {
      try {
        cb(snapshot);
      } catch {
        // ignore listener error
      }
    }
  }

  /**
   * Restores persisted records and turns interrupted in-flight tasks from a
   * previous tab/browser close cleanly into `paused` so the user can resume.
   */
  async hydrate(): Promise<YoruVideoRecord[]> {
    const driver = getYoruStorageDriver();
    const videos = await driver.getAllVideos();
    const inFlightStates = new Set<YoruDownloadState>([
      'waiting',
      'resolving',
      'downloading',
      'encrypting',
      'verifying',
    ]);
    for (const v of videos) {
      if (inFlightStates.has(v.status) && !this.activeControllers.has(v.id)) {
        const updated: YoruVideoRecord = {
          ...v,
          status: 'paused',
          speedBytesPerSec: 0,
          pausedAt: Date.now(),
          updatedAt: Date.now(),
          error: 'Interrupted when the app closed. Resume to continue from saved chunks.',
        };
        await driver.putVideo(updated);
      }
    }
    this.hydrated = true;
    await this.emitAll();
    return [...this.cachedVideos];
  }

  async listVideos(): Promise<YoruVideoRecord[]> {
    if (!this.hydrated) return this.hydrate();
    await this.emitAll();
    return [...this.cachedVideos];
  }

  async getVideo(videoId: string): Promise<YoruVideoRecord | null> {
    return getYoruStorageDriver().getVideo(videoId);
  }

  async enqueue(request: YoruDownloadRequest): Promise<YoruVideoRecord> {
    if (!request.sourceUrl || isBlobUrl(request.sourceUrl) || !isAllowedSourceUrl(request.sourceUrl)) {
      throw new YoruDownloadError(
        'A valid original video URL is required (temporary blob: URLs cannot be downloaded).',
        'invalid-media'
      );
    }

    const driver = getYoruStorageDriver();
    const mediaKey = request.mediaKey || buildYoruMediaKey(request.watchIdentity, request.season, request.episode);
    const videoId = buildYoruVideoId(request.watchIdentity, request.season, request.episode);

    // Deduplicate same episode/movie
    const existing = await driver.getVideo(videoId);
    if (existing && (existing.status === 'completed' || this.activeControllers.has(videoId))) {
      return existing;
    }

    const backend = await driver.backend();
    const now = Date.now();
    const baseRecord: YoruVideoRecord = existing
      ? {
          ...existing,
          sourceUrl: request.sourceUrl,
          sourceLabel: request.sourceLabel,
          quality: request.quality || existing.quality,
          preferredTrack: request.preferredTrack,
          preferredHeight: request.preferredHeight,
          selectedVariantUrl: request.selectedVariantUrl,
          status: 'waiting',
          speedBytesPerSec: 0,
          error: undefined,
          errorCode: undefined,
          updatedAt: now,
        }
      : {
          id: videoId,
          mediaKey,
          watchIdentity: request.watchIdentity,
          title: request.title,
          kind: request.kind,
          format: request.format,
          season: Math.max(1, Math.floor(Number(request.season) || 1)),
          episode: Math.max(1, Math.floor(Number(request.episode) || 1)),
          episodeLabel: request.episodeLabel,
          poster: request.poster,
          year: request.year,
          genres: request.genres || [],
          quality: request.quality || 'HD',
          streamFormat: 'mp4',
          mimeType: 'video/mp4',
          sourceLabel: request.sourceLabel,
          sourceUrl: request.sourceUrl,
          preferredTrack: request.preferredTrack,
          preferredHeight: request.preferredHeight,
          selectedVariantUrl: request.selectedVariantUrl,
          containerFormat: 'YORU-ENC',
          containerVersion: YORU_CONTAINER_VERSION,
          status: 'waiting',
          storageBackend: backend,
          bytesDownloaded: 0,
          totalBytes: 0,
          encryptedBytes: 0,
          chunkSize: this.chunkSizeBytes,
          chunkCount: 0,
          completedSegments: 0,
          totalSegments: 0,
          progressPercent: 0,
          speedBytesPerSec: 0,
          durationSeconds: Math.max(0, Number(request.durationSeconds) || 0),
          createdAt: now,
          updatedAt: now,
        };

    this.activeRequests.set(videoId, request);
    await driver.putVideo(baseRecord);

    if (!this.pendingQueue.includes(videoId)) {
      this.pendingQueue.push(videoId);
    }
    await driver.putQueueState({
      key: 'queue',
      pendingIds: [...this.pendingQueue],
      updatedAt: Date.now(),
    });

    await this.emitAll();
    void requestPersistentYoruStorage();
    this.drainQueue();
    return baseRecord;
  }

  private drainQueue(): void {
    while (this.activeControllers.size < this.maxConcurrent && this.pendingQueue.length > 0) {
      const nextId = this.pendingQueue.shift()!;
      if (this.activeControllers.has(nextId)) continue;
      const ctrl = new AbortController();
      this.activeControllers.set(nextId, ctrl);
      void this.runTask(nextId, ctrl.signal).finally(async () => {
        this.activeControllers.delete(nextId);
        this.pauseIntents.delete(nextId);
        await getYoruStorageDriver()
          .putQueueState({
            key: 'queue',
            pendingIds: [...this.pendingQueue],
            updatedAt: Date.now(),
          })
          .catch(() => {});
        this.drainQueue();
      });
    }
  }

  async pause(videoId: string): Promise<void> {
    this.pendingQueue = this.pendingQueue.filter((id) => id !== videoId);
    const ctrl = this.activeControllers.get(videoId);
    if (ctrl) {
      this.pauseIntents.set(videoId, 'pause');
      ctrl.abort();
      return;
    }
    const driver = getYoruStorageDriver();
    const rec = await driver.getVideo(videoId);
    if (rec && rec.status !== 'completed') {
      await driver.putVideo({
        ...rec,
        status: 'paused',
        speedBytesPerSec: 0,
        pausedAt: Date.now(),
        updatedAt: Date.now(),
      });
      await this.emitAll();
    }
  }

  async cancel(videoId: string): Promise<void> {
    this.pendingQueue = this.pendingQueue.filter((id) => id !== videoId);
    const ctrl = this.activeControllers.get(videoId);
    if (ctrl) {
      this.pauseIntents.set(videoId, 'cancel');
      ctrl.abort();
    }
    await this.delete(videoId);
  }

  async resume(videoId: string, overrideRequest?: Partial<YoruDownloadRequest>): Promise<YoruVideoRecord | null> {
    const driver = getYoruStorageDriver();
    const rec = await driver.getVideo(videoId);
    if (!rec) return null;
    if (rec.status === 'completed') return rec;
    const savedReq = this.activeRequests.get(videoId);
    const sourceUrl = overrideRequest?.sourceUrl || savedReq?.sourceUrl || rec.sourceUrl;
    if (!sourceUrl) return null;

    const req: YoruDownloadRequest = {
      watchIdentity: rec.watchIdentity,
      title: rec.title,
      kind: rec.kind,
      format: rec.format,
      season: rec.season,
      episode: rec.episode,
      episodeLabel: rec.episodeLabel,
      poster: rec.poster,
      year: rec.year,
      genres: rec.genres,
      quality: overrideRequest?.quality || rec.quality,
      preferredTrack: overrideRequest?.preferredTrack || rec.preferredTrack,
      preferredHeight: overrideRequest?.preferredHeight || rec.preferredHeight,
      selectedVariantUrl: overrideRequest?.selectedVariantUrl || rec.selectedVariantUrl,
      sourceLabel: overrideRequest?.sourceLabel || rec.sourceLabel,
      sourceUrl,
      durationSeconds: rec.durationSeconds,
      resolveSourceUrl: overrideRequest?.resolveSourceUrl || savedReq?.resolveSourceUrl,
    };
    return this.enqueue(req);
  }

  async retry(videoId: string, overrideRequest?: Partial<YoruDownloadRequest>): Promise<YoruVideoRecord | null> {
    return this.resume(videoId, overrideRequest);
  }

  async delete(videoId: string): Promise<void> {
    this.pendingQueue = this.pendingQueue.filter((id) => id !== videoId);
    this.activeRequests.delete(videoId);
    evictYoruCipherCache(videoId);
    const driver = getYoruStorageDriver();
    await driver.deleteChunksForVideo(videoId);
    await driver.deleteVideo(videoId);
    await this.emitAll();
  }

  async waitForIdle(): Promise<void> {
    while (this.activeControllers.size > 0 || this.pendingQueue.length > 0) {
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  private async updateVideo(
    videoId: string,
    patch: Partial<YoruVideoRecord>
  ): Promise<YoruVideoRecord> {
    const driver = getYoruStorageDriver();
    const current = await driver.getVideo(videoId);
    if (!current) {
      throw new YoruDownloadError('Download record was removed.', 'storage');
    }
    const next: YoruVideoRecord = {
      ...current,
      ...patch,
      updatedAt: Date.now(),
    };
    await driver.putVideo(next);
    await this.emitAll();
    return next;
  }

  private async fetchWithRefresh(
    videoId: string,
    initialUrl: string,
    init: RequestInit,
    req: YoruDownloadRequest,
    context: string
  ): Promise<{ response: Response; url: string }> {
    let url = normalizeProxyIfNeeded(initialUrl);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.fetchImpl(url, {
        ...init,
        // Never allow opaque `no-cors` responses
        mode: init.mode === 'no-cors' ? 'cors' : init.mode,
      });
      if (res.ok || res.status === 206) {
        return { response: res, url };
      }
      if ((res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) && req.resolveSourceUrl && attempt === 0) {
        const refreshed = await req.resolveSourceUrl({
          videoId,
          previousUrl: url,
          attempt: attempt + 1,
        });
        if (refreshed?.url && !isBlobUrl(refreshed.url)) {
          url = normalizeProxyIfNeeded(refreshed.url);
          await this.updateVideo(videoId, {
            sourceUrl: url,
            sourceLabel: refreshed.sourceLabel || req.sourceLabel,
            selectedVariantUrl: refreshed.selectedVariantUrl || req.selectedVariantUrl,
          });
          continue;
        }
      }
      throw classifyHttpError(res.status, context);
    }
    throw new YoruDownloadError(`${context}: exhausted retry attempts.`, 'network');
  }

  private async persistEncryptedChunk(params: {
    videoId: string;
    cipher: YoruCipherContext;
    index: number;
    kind: YoruChunkKind;
    key: string;
    contentType: string;
    plaintext: Uint8Array;
    byteStart?: number;
    byteEnd?: number;
  }): Promise<YoruChunkRecord> {
    const encrypted = await params.cipher.encryptChunk(params.key, params.plaintext);
    const chunk: YoruChunkRecord = {
      id: `${params.videoId}::${params.key}`,
      videoId: params.videoId,
      index: params.index,
      kind: params.kind,
      key: params.key,
      contentType: params.contentType,
      byteStart: params.byteStart,
      byteEnd: params.byteEnd,
      plainBytes: encrypted.plainBytes,
      cipherBytes: encrypted.cipherBytes,
      iv: encrypted.iv,
      sha256: encrypted.sha256,
      storageBackend: await getYoruStorageDriver().backend(),
      createdAt: Date.now(),
    };
    return getYoruStorageDriver().putChunk(chunk, encrypted.ciphertext);
  }

  private async saveOptionalInlineAssets(
    videoId: string,
    cipher: YoruCipherContext,
    req: YoruDownloadRequest,
    signal: AbortSignal
  ): Promise<{ hasPosterChunk: boolean; subtitleTracks: YoruSubtitleTrack[] }> {
    let hasPosterChunk = false;
    const subtitleTracks: YoruSubtitleTrack[] = [];

    if (req.poster && /^https:\/\//i.test(req.poster)) {
      try {
        const res = await this.fetchImpl(req.poster, { signal });
        if (res.ok) {
          const ct = res.headers.get('content-type') || 'image/jpeg';
          if (ct.startsWith('image/')) {
            const bytes = new Uint8Array(await res.arrayBuffer());
            if (bytes.byteLength > 0 && bytes.byteLength < 5 * 1024 * 1024) {
              await this.persistEncryptedChunk({
                videoId,
                cipher,
                index: 0,
                kind: 'poster',
                key: 'poster',
                contentType: ct,
                plaintext: bytes,
              });
              hasPosterChunk = true;
            }
          }
        }
      } catch {
        // Poster caching is best-effort and must never fail the video download
      }
    }

    if (req.inlineSubtitleVtt && req.inlineSubtitleVtt.trim().length > 0) {
      const subBytes = textEncoder.encode(req.inlineSubtitleVtt);
      await this.persistEncryptedChunk({
        videoId,
        cipher,
        index: 0,
        kind: 'subtitle',
        key: 'sub-inline.vtt',
        contentType: 'text/vtt; charset=utf-8',
        plaintext: subBytes,
      });
      subtitleTracks.push({
        id: 'inline',
        language: req.subtitleLanguage || 'ar',
        label: req.subtitleLabel || 'Subtitles',
        key: 'sub-inline.vtt',
        contentType: 'text/vtt; charset=utf-8',
      });
    }

    return { hasPosterChunk, subtitleTracks };
  }

  private async runTask(videoId: string, signal: AbortSignal): Promise<void> {
    const driver = getYoruStorageDriver();
    const req = this.activeRequests.get(videoId);
    let record = await driver.getVideo(videoId);
    if (!record || !req) return;

    try {
      // 1. RESOLVING SOURCE
      record = await this.updateVideo(videoId, {
        status: 'resolving',
        error: undefined,
        errorCode: undefined,
      });

      const cipher = record.wrappedKey
        ? await restoreYoruCipherContext(videoId, record.wrappedKey, YORU_CONTAINER_VERSION)
        : await createYoruCipherContext(videoId);

      record = await this.updateVideo(videoId, { wrappedKey: cipher.wrappedKey });

      const probeUrl = req.selectedVariantUrl || req.sourceUrl;
      // Probe using Range 0-4095 so we read real headers + opening magic bytes without downloading whole file
      let { response: probeRes, url: resolvedUrl } = await this.fetchWithRefresh(
        videoId,
        probeUrl,
        { headers: { Range: 'bytes=0-4095' }, signal },
        req,
        'Source probe'
      );

      // Copy opening bytes safely
      let probeTextOrBytes: Uint8Array;
      const contentType = probeRes.headers.get('content-type');
      const acceptRanges = probeRes.headers.get('accept-ranges');
      const contentRange = probeRes.headers.get('content-range');
      const rawContentLen = Number(probeRes.headers.get('content-length') || 0);

      // If Range was ignored and it's a manifest/small response, still read first bytes safely
      if (probeRes.status === 200 && rawContentLen > 128 * 1024 && probeRes.body) {
        const reader = probeRes.body.getReader();
        const first = await reader.read();
        probeTextOrBytes = first.value ? first.value.slice(0, 4096) : new Uint8Array(0);
        await reader.cancel().catch(() => {});
      } else {
        const buf = new Uint8Array(await probeRes.arrayBuffer());
        probeTextOrBytes = buf;
      }

      const detected = detectSourceFromResponse({
        url: resolvedUrl,
        contentType,
        contentLength: rawContentLen,
        acceptRanges,
        contentRange,
        headBytes: probeTextOrBytes,
      });

      if (detected.isDrmProtected) {
        throw new YoruDownloadError(
          detected.drmReason || 'This stream is DRM-protected and cannot be saved offline.',
          'drm'
        );
      }

      record = await this.updateVideo(videoId, {
        streamFormat: detected.format,
        mimeType: detected.mimeType,
        sourceUrl: resolvedUrl,
        totalBytes: detected.contentLength || record.totalBytes,
      });

      const extras = await this.saveOptionalInlineAssets(videoId, cipher, req, signal);

      if (detected.format === 'mp4' || detected.format === 'webm') {
        await this.downloadProgressive({
          videoId,
          url: resolvedUrl,
          cipher,
          req,
          signal,
          mimeType: detected.mimeType,
          totalBytes: detected.contentLength,
          supportsRange: detected.supportsRange,
        });
      } else if (detected.format === 'hls') {
        await this.downloadHls({
          videoId,
          manifestUrl: resolvedUrl,
          cipher,
          req,
          signal,
          inlineSubtitles: extras.subtitleTracks,
        });
      } else if (detected.format === 'dash') {
        await this.downloadDash({
          videoId,
          manifestUrl: resolvedUrl,
          cipher,
          req,
          signal,
        });
      }

      if (extras.hasPosterChunk) {
        await this.updateVideo(videoId, { hasPosterChunk: true });
      }
      if (extras.subtitleTracks.length && detected.format !== 'hls') {
        await this.updateVideo(videoId, { subtitleTracks: extras.subtitleTracks });
      }

      // 5. STRICT VERIFYING GATE -> COMPLETED
      await this.verifyAndFinalize(videoId, cipher);
    } catch (err: unknown) {
      if (isAbortError(err) || signal.aborted) {
        const intent = this.pauseIntents.get(videoId);
        if (intent === 'cancel') return;
        const current = await driver.getVideo(videoId);
        if (current) {
          await this.updateVideo(videoId, {
            status: 'paused',
            speedBytesPerSec: 0,
            pausedAt: Date.now(),
            error: 'Paused — saved encrypted chunks are kept for resuming.',
          });
        }
        return;
      }

      const classified = classifyThrownError(err);
      const current = await driver.getVideo(videoId);
      if (current) {
        await this.updateVideo(videoId, {
          status: 'failed',
          speedBytesPerSec: 0,
          error: classified.message,
          errorCode: classified.code,
        });
      }
    }
  }

  private async downloadProgressive(params: {
    videoId: string;
    url: string;
    cipher: YoruCipherContext;
    req: YoruDownloadRequest;
    signal: AbortSignal;
    mimeType: string;
    totalBytes: number;
    supportsRange: boolean;
  }): Promise<void> {
    const { videoId, cipher, req, signal, mimeType } = params;
    const driver = getYoruStorageDriver();
    const existingChunks = (await driver.listChunkMetas(videoId))
      .filter((c) => c.kind === 'video-chunk')
      .sort((a, b) => a.index - b.index);

    let nextIndex = existingChunks.length;
    let byteOffset = existingChunks.reduce((sum, c) => sum + c.plainBytes, 0);
    let encryptedBytes = existingChunks.reduce((sum, c) => sum + c.cipherBytes, 0);
    let totalBytes = params.totalBytes;

    if (totalBytes > 0) {
      await checkYoruQuotaHeadroom(Math.max(0, totalBytes - byteOffset));
    }

    const startedAt = Date.now();
    const initialBytes = byteOffset;

    await this.updateVideo(videoId, {
      status: 'downloading',
      bytesDownloaded: byteOffset,
      encryptedBytes,
      totalBytes,
      chunkCount: nextIndex,
      masterManifestKey: 'video',
      progressPercent: totalBytes > 0 ? Math.min(95, Math.round((byteOffset / totalBytes) * 95)) : 0,
    });

    if (params.supportsRange && totalBytes > 0) {
      // Chunked Range download — supports seamless resume and low mobile RAM
      let activeUrl = params.url;
      while (byteOffset < totalBytes) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const end = Math.min(totalBytes - 1, byteOffset + this.chunkSizeBytes - 1);
        const fetched = await this.fetchWithRefresh(
          videoId,
          activeUrl,
          { headers: { Range: `bytes=${byteOffset}-${end}` }, signal },
          req,
          `Downloading chunk ${nextIndex}`
        );
        activeUrl = fetched.url;
        const payload = new Uint8Array(await fetched.response.arrayBuffer());
        if (payload.byteLength === 0) {
          throw new YoruDownloadError('Server returned an empty byte range.', 'invalid-media');
        }
        if (nextIndex === 0 && looksLikeHtmlOrJsonPayload(payload, fetched.response.headers.get('content-type'))) {
          throw new YoruDownloadError('Server returned an HTML/JSON error page instead of video bytes.', 'invalid-media');
        }

        await this.updateVideo(videoId, { status: 'encrypting' });
        const chunkKey = `chunk-${nextIndex}`;
        const saved = await this.persistEncryptedChunk({
          videoId,
          cipher,
          index: nextIndex,
          kind: 'video-chunk',
          key: chunkKey,
          contentType: mimeType,
          plaintext: payload,
          byteStart: byteOffset,
          byteEnd: byteOffset + payload.byteLength - 1,
        });

        byteOffset += payload.byteLength;
        encryptedBytes += saved.cipherBytes;
        nextIndex++;

        const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
        const speedBytesPerSec = Math.round((byteOffset - initialBytes) / elapsedSec);
        const pct = totalBytes > 0 ? Math.min(95, Math.round((byteOffset / totalBytes) * 95)) : 0;

        await this.updateVideo(videoId, {
          status: 'downloading',
          bytesDownloaded: byteOffset,
          encryptedBytes,
          chunkCount: nextIndex,
          speedBytesPerSec,
          progressPercent: pct,
        });
      }
      return;
    }

    // Fallback when server does not support Range requests: stream single GET in fixed chunks
    const { response: fullRes } = await this.fetchWithRefresh(videoId, params.url, { signal }, req, 'Downloading video');
    const contentLen = Number(fullRes.headers.get('content-length') || 0);
    if (contentLen > 0) totalBytes = contentLen;
    if (byteOffset > 0 && fullRes.status === 200) {
      // Server ignored resume; restart chunks cleanly
      await driver.deleteChunksForVideo(videoId);
      byteOffset = 0;
      encryptedBytes = 0;
      nextIndex = 0;
    }

    const flushChunk = async (bytes: Uint8Array) => {
      if (!bytes.byteLength) return;
      if (nextIndex === 0 && looksLikeHtmlOrJsonPayload(bytes, fullRes.headers.get('content-type'))) {
        throw new YoruDownloadError('Server returned an HTML/JSON error page instead of video bytes.', 'invalid-media');
      }
      await this.updateVideo(videoId, { status: 'encrypting' });
      const saved = await this.persistEncryptedChunk({
        videoId,
        cipher,
        index: nextIndex,
        kind: 'video-chunk',
        key: `chunk-${nextIndex}`,
        contentType: mimeType,
        plaintext: bytes,
        byteStart: byteOffset,
        byteEnd: byteOffset + bytes.byteLength - 1,
      });
      byteOffset += bytes.byteLength;
      encryptedBytes += saved.cipherBytes;
      nextIndex++;
      const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
      const speedBytesPerSec = Math.round((byteOffset - initialBytes) / elapsedSec);
      await this.updateVideo(videoId, {
        status: 'downloading',
        bytesDownloaded: byteOffset,
        encryptedBytes,
        totalBytes: totalBytes || byteOffset,
        chunkCount: nextIndex,
        speedBytesPerSec,
        progressPercent: totalBytes > 0 ? Math.min(95, Math.round((byteOffset / totalBytes) * 95)) : 50,
      });
    };

    if (fullRes.body && typeof fullRes.body.getReader === 'function') {
      const reader = fullRes.body.getReader();
      let buffer = new Uint8Array(0);
      while (true) {
        if (signal.aborted) {
          await reader.cancel().catch(() => {});
          throw new DOMException('Aborted', 'AbortError');
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const merged = new Uint8Array(buffer.byteLength + value.byteLength);
          merged.set(buffer, 0);
          merged.set(value, buffer.byteLength);
          buffer = merged;
          while (buffer.byteLength >= this.chunkSizeBytes) {
            await flushChunk(buffer.slice(0, this.chunkSizeBytes));
            buffer = buffer.slice(this.chunkSizeBytes);
          }
        }
      }
      if (buffer.byteLength > 0) {
        await flushChunk(buffer);
      }
    } else {
      const allBytes = new Uint8Array(await fullRes.arrayBuffer());
      for (let pos = 0; pos < allBytes.byteLength; pos += this.chunkSizeBytes) {
        await flushChunk(allBytes.slice(pos, pos + this.chunkSizeBytes));
      }
    }

    if (byteOffset === 0) {
      throw new YoruDownloadError('Downloaded video contains 0 bytes.', 'invalid-media');
    }
    await this.updateVideo(videoId, { totalBytes: byteOffset });
  }

  private async downloadHls(params: {
    videoId: string;
    manifestUrl: string;
    cipher: YoruCipherContext;
    req: YoruDownloadRequest;
    signal: AbortSignal;
    inlineSubtitles: YoruSubtitleTrack[];
  }): Promise<void> {
    const { videoId, cipher, req, signal } = params;
    const driver = getYoruStorageDriver();

    const { response: manifestRes } = await this.fetchWithRefresh(
      videoId,
      params.manifestUrl,
      { signal },
      req,
      'Fetching HLS playlist'
    );
    const rootText = await manifestRes.text();
    let parsed = parseYoruHlsManifest(rootText, params.manifestUrl);
    if (parsed.isDrmProtected) {
      throw new YoruDownloadError(parsed.drmReason || 'DRM-protected HLS stream.', 'drm');
    }

    let pickedVariant = null;
    let pickedAudio = null;
    let pickedSub = null;

    if (parsed.isMaster && parsed.variants.length > 0) {
      pickedVariant = pickBestHlsVariant(parsed.variants, req.preferredHeight);
      if (!pickedVariant) {
        throw new YoruDownloadError('No playable HLS variant found in master playlist.', 'invalid-media');
      }
      pickedAudio = pickBestHlsAudio(parsed.audioRenditions, req.preferredTrack, pickedVariant.audioGroupId);
      pickedSub = parsed.subtitleRenditions.find((s) =>
        !pickedVariant!.subtitleGroupId || s.groupId === pickedVariant!.subtitleGroupId
      ) || parsed.subtitleRenditions[0] || null;

      const varRes = await this.fetchWithRefresh(videoId, pickedVariant.url, { signal }, req, 'Fetching HLS variant');
      parsed = parseYoruHlsManifest(await varRes.response.text(), pickedVariant.url);
      if (parsed.isDrmProtected) {
        throw new YoruDownloadError(parsed.drmReason || 'DRM-protected HLS variant.', 'drm');
      }
    }

    if (!parsed.segments.length) {
      throw new YoruDownloadError('HLS playlist did not contain downloadable media segments.', 'invalid-media');
    }

    let audioParsed = null;
    if (pickedAudio) {
      const audRes = await this.fetchWithRefresh(videoId, pickedAudio.uri, { signal }, req, 'Fetching HLS audio playlist');
      audioParsed = parseYoruHlsManifest(await audRes.response.text(), pickedAudio.uri);
    }

    let subParsed = null;
    if (pickedSub) {
      const subRes = await this.fetchWithRefresh(videoId, pickedSub.uri, { signal }, req, 'Fetching HLS subtitle playlist');
      subParsed = parseYoruHlsManifest(await subRes.response.text(), pickedSub.uri);
    }

    const existingMetas = await driver.listChunkMetas(videoId);
    const existingKeys = new Set(existingMetas.map((m) => m.key));
    let bytesDownloaded = existingMetas.reduce((s, m) => s + (m.kind === 'poster' ? 0 : m.plainBytes), 0);
    let encryptedBytes = existingMetas.reduce((s, m) => s + (m.kind === 'poster' ? 0 : m.cipherBytes), 0);
    let chunkCount = existingMetas.length;

    const totalSegCount =
      parsed.segments.length +
      (parsed.initSegmentUrl ? 1 : 0) +
      (audioParsed ? audioParsed.segments.length + (audioParsed.initSegmentUrl ? 1 : 0) : 0) +
      (subParsed ? subParsed.segments.length : 0);
    let doneSegCount = 0;
    const startedAt = Date.now();
    const initialBytes = bytesDownloaded;

    const fetchAndSave = async (
      segUrl: string,
      key: string,
      kind: YoruChunkKind,
      index: number,
      fallbackMime: string
    ) => {
      if (existingKeys.has(key)) {
        doneSegCount++;
        return;
      }
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const { response: res } = await this.fetchWithRefresh(videoId, segUrl, { signal }, req, `Downloading ${key}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength === 0) {
        throw new YoruDownloadError(`Segment ${key} returned 0 bytes.`, 'invalid-media');
      }
      if (looksLikeHtmlOrJsonPayload(bytes, res.headers.get('content-type'))) {
        throw new YoruDownloadError(`Segment ${key} returned HTML/JSON instead of media.`, 'invalid-media');
      }
      const saved = await this.persistEncryptedChunk({
        videoId,
        cipher,
        index,
        kind,
        key,
        contentType: res.headers.get('content-type') || fallbackMime,
        plaintext: bytes,
      });
      existingKeys.add(key);
      bytesDownloaded += saved.plainBytes;
      encryptedBytes += saved.cipherBytes;
      chunkCount++;
      doneSegCount++;
      const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
      await this.updateVideo(videoId, {
        status: 'downloading',
        bytesDownloaded,
        encryptedBytes,
        chunkCount,
        completedSegments: doneSegCount,
        totalSegments: totalSegCount,
        speedBytesPerSec: Math.round((bytesDownloaded - initialBytes) / elapsedSec),
        progressPercent: Math.min(94, Math.round((doneSegCount / Math.max(1, totalSegCount)) * 94)),
      });
    };

    let initKey: string | undefined;
    if (parsed.initSegmentUrl) {
      initKey = 'init.mp4';
      await fetchAndSave(parsed.initSegmentUrl, initKey, 'init-segment', 0, 'video/mp4');
    }

    const videoLocalSegs: Array<{ key: string; duration: number }> = [];
    for (const seg of parsed.segments) {
      const ext = parsed.initSegmentUrl ? 'm4s' : 'ts';
      const key = `seg-${seg.index}.${ext}`;
      await fetchAndSave(
        seg.url,
        key,
        'media-segment',
        seg.index,
        ext === 'm4s' ? 'video/iso.segment' : 'video/mp2t'
      );
      videoLocalSegs.push({ key, duration: seg.duration });
    }

    let audioManifestKey: string | undefined;
    if (audioParsed && audioParsed.segments.length > 0) {
      let aInitKey: string | undefined;
      if (audioParsed.initSegmentUrl) {
        aInitKey = 'audio-init.mp4';
        await fetchAndSave(audioParsed.initSegmentUrl, aInitKey, 'audio-init', 0, 'audio/mp4');
      }
      const audioLocalSegs: Array<{ key: string; duration: number }> = [];
      for (const aSeg of audioParsed.segments) {
        const aKey = `audio-${aSeg.index}.m4s`;
        await fetchAndSave(aSeg.url, aKey, 'audio-segment', aSeg.index, 'audio/mp4');
        audioLocalSegs.push({ key: aKey, duration: aSeg.duration });
      }
      audioManifestKey = 'audio.m3u8';
      const audioPlaylist = buildLocalHlsMediaPlaylist({
        videoId,
        targetDuration: audioParsed.targetDuration,
        initKey: aInitKey,
        segments: audioLocalSegs,
      });
      await this.persistEncryptedChunk({
        videoId,
        cipher,
        index: 0,
        kind: 'audio-manifest',
        key: audioManifestKey,
        contentType: 'application/vnd.apple.mpegurl',
        plaintext: textEncoder.encode(audioPlaylist),
      });
    }

    const subtitleTracks: YoruSubtitleTrack[] = [...params.inlineSubtitles];
    let subManifestKey: string | undefined;
    if (subParsed && subParsed.segments.length > 0) {
      const subLocalSegs: Array<{ key: string; duration: number }> = [];
      for (const sSeg of subParsed.segments) {
        const sKey = `sub-${sSeg.index}.vtt`;
        await fetchAndSave(sSeg.url, sKey, 'subtitle', sSeg.index, 'text/vtt; charset=utf-8');
        subLocalSegs.push({ key: sKey, duration: sSeg.duration });
      }
      subManifestKey = 'subs.m3u8';
      const subPlaylist = buildLocalHlsMediaPlaylist({
        videoId,
        targetDuration: subParsed.targetDuration,
        segments: subLocalSegs,
      });
      await this.persistEncryptedChunk({
        videoId,
        cipher,
        index: 0,
        kind: 'subtitle',
        key: subManifestKey,
        contentType: 'application/vnd.apple.mpegurl',
        plaintext: textEncoder.encode(subPlaylist),
      });
      subtitleTracks.push({
        id: 'hls-sub',
        language: pickedSub?.language || 'und',
        label: pickedSub?.name || 'Subtitles',
        key: subManifestKey,
        contentType: 'application/vnd.apple.mpegurl',
      });
    }

    await this.updateVideo(videoId, { status: 'encrypting' });
    const variantPlaylist = buildLocalHlsMediaPlaylist({
      videoId,
      targetDuration: parsed.targetDuration,
      initKey,
      segments: videoLocalSegs,
    });
    const variantKey = audioManifestKey || subManifestKey ? 'video.m3u8' : 'index.m3u8';
    await this.persistEncryptedChunk({
      videoId,
      cipher,
      index: 0,
      kind: 'manifest',
      key: variantKey,
      contentType: 'application/vnd.apple.mpegurl',
      plaintext: textEncoder.encode(variantPlaylist),
    });

    if (variantKey !== 'index.m3u8') {
      const masterPlaylist = buildLocalHlsMasterPlaylist({
        videoId,
        variantKey,
        bandwidth: pickedVariant?.bandwidth || 1_500_000,
        width: pickedVariant?.width,
        height: pickedVariant?.height,
        codecs: pickedVariant?.codecs,
        audioManifestKey,
        audioLanguage: pickedAudio?.language,
        audioName: pickedAudio?.name,
        subtitleManifestKey: subManifestKey,
        subtitleLanguage: pickedSub?.language,
        subtitleName: pickedSub?.name,
      });
      await this.persistEncryptedChunk({
        videoId,
        cipher,
        index: 0,
        kind: 'manifest',
        key: 'index.m3u8',
        contentType: 'application/vnd.apple.mpegurl',
        plaintext: textEncoder.encode(masterPlaylist),
      });
    }

    await this.updateVideo(videoId, {
      masterManifestKey: 'index.m3u8',
      totalBytes: bytesDownloaded,
      subtitleTracks: subtitleTracks.length ? subtitleTracks : undefined,
      quality: pickedVariant?.label || req.quality,
    });
  }

  private async downloadDash(params: {
    videoId: string;
    manifestUrl: string;
    cipher: YoruCipherContext;
    req: YoruDownloadRequest;
    signal: AbortSignal;
  }): Promise<void> {
    const { videoId, cipher, req, signal } = params;
    const driver = getYoruStorageDriver();

    const { response: mpdRes } = await this.fetchWithRefresh(
      videoId,
      params.manifestUrl,
      { signal },
      req,
      'Fetching DASH MPD'
    );
    const mpdText = await mpdRes.text();
    const parsed = parseYoruDashManifest(mpdText, params.manifestUrl);
    if (parsed.isDrmProtected) {
      throw new YoruDownloadError(parsed.drmReason || 'DRM-protected DASH stream.', 'drm');
    }

    const pickedVideo =
      (req.preferredHeight
        ? parsed.videoRepresentations.find((r) => r.height === req.preferredHeight) ||
          parsed.videoRepresentations.find((r) => (r.height || 0) <= req.preferredHeight!)
        : null) || parsed.videoRepresentations[0];

    if (!pickedVideo || !pickedVideo.segments.length) {
      throw new YoruDownloadError('DASH manifest has no downloadable video representations.', 'invalid-media');
    }
    const pickedAudio = parsed.audioRepresentations[0] || null;

    const existingMetas = await driver.listChunkMetas(videoId);
    const existingKeys = new Set(existingMetas.map((m) => m.key));
    let bytesDownloaded = existingMetas.reduce((s, m) => s + (m.kind === 'poster' ? 0 : m.plainBytes), 0);
    let encryptedBytes = existingMetas.reduce((s, m) => s + (m.kind === 'poster' ? 0 : m.cipherBytes), 0);
    let chunkCount = existingMetas.length;

    const totalSegCount =
      pickedVideo.segments.length +
      (pickedVideo.initUrl ? 1 : 0) +
      (pickedAudio ? pickedAudio.segments.length + (pickedAudio.initUrl ? 1 : 0) : 0);
    let doneSegCount = 0;
    const startedAt = Date.now();
    const initialBytes = bytesDownloaded;

    const saveDashAsset = async (
      segUrl: string,
      key: string,
      kind: YoruChunkKind,
      index: number,
      mime: string,
      byteRange?: { start: number; end: number }
    ) => {
      if (existingKeys.has(key)) {
        doneSegCount++;
        return;
      }
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const headers: Record<string, string> = {};
      if (byteRange) headers.Range = `bytes=${byteRange.start}-${byteRange.end}`;
      const { response: res } = await this.fetchWithRefresh(videoId, segUrl, { headers, signal }, req, `Downloading ${key}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength === 0) {
        throw new YoruDownloadError(`DASH segment ${key} returned 0 bytes.`, 'invalid-media');
      }
      if (looksLikeHtmlOrJsonPayload(bytes, res.headers.get('content-type'))) {
        throw new YoruDownloadError(`DASH segment ${key} returned HTML/JSON instead of media.`, 'invalid-media');
      }
      const saved = await this.persistEncryptedChunk({
        videoId,
        cipher,
        index,
        kind,
        key,
        contentType: mime,
        plaintext: bytes,
      });
      existingKeys.add(key);
      bytesDownloaded += saved.plainBytes;
      encryptedBytes += saved.cipherBytes;
      chunkCount++;
      doneSegCount++;
      const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
      await this.updateVideo(videoId, {
        status: 'downloading',
        bytesDownloaded,
        encryptedBytes,
        chunkCount,
        completedSegments: doneSegCount,
        totalSegments: totalSegCount,
        speedBytesPerSec: Math.round((bytesDownloaded - initialBytes) / elapsedSec),
        progressPercent: Math.min(94, Math.round((doneSegCount / Math.max(1, totalSegCount)) * 94)),
      });
    };

    const dashTracks: YoruDashTrackDescriptor[] = [];

    let vInitKey: string | undefined;
    if (pickedVideo.initUrl) {
      vInitKey = 'dash-video-init.mp4';
      await saveDashAsset(pickedVideo.initUrl, vInitKey, 'init-segment', 0, pickedVideo.mimeType);
    }
    const vSegKeys: string[] = [];
    for (const seg of pickedVideo.segments) {
      const key = `dash-video-${seg.index}.m4s`;
      await saveDashAsset(seg.url, key, 'media-segment', seg.index, pickedVideo.mimeType, seg.byteRange);
      vSegKeys.push(key);
    }
    dashTracks.push({
      kind: 'video',
      mimeType: pickedVideo.mimeType,
      codecs: pickedVideo.codecs,
      bandwidth: pickedVideo.bandwidth,
      width: pickedVideo.width,
      height: pickedVideo.height,
      initKey: vInitKey,
      segmentKeys: vSegKeys,
      segmentDurationsSec: pickedVideo.segments.map((s) => s.durationSec),
      timescale: pickedVideo.timescale,
    });

    let aInitKey: string | undefined;
    const aSegKeys: string[] = [];
    if (pickedAudio && pickedAudio.segments.length > 0) {
      if (pickedAudio.initUrl) {
        aInitKey = 'dash-audio-init.mp4';
        await saveDashAsset(pickedAudio.initUrl, aInitKey, 'audio-init', 0, pickedAudio.mimeType);
      }
      for (const seg of pickedAudio.segments) {
        const key = `dash-audio-${seg.index}.m4s`;
        await saveDashAsset(seg.url, key, 'audio-segment', seg.index, pickedAudio.mimeType, seg.byteRange);
        aSegKeys.push(key);
      }
      dashTracks.push({
        kind: 'audio',
        mimeType: pickedAudio.mimeType,
        codecs: pickedAudio.codecs,
        bandwidth: pickedAudio.bandwidth,
        language: pickedAudio.language,
        initKey: aInitKey,
        segmentKeys: aSegKeys,
        segmentDurationsSec: pickedAudio.segments.map((s) => s.durationSec),
        timescale: pickedAudio.timescale,
      });
    }

    await this.updateVideo(videoId, { status: 'encrypting' });
    const localMpd = buildLocalDashMpd({
      videoId,
      durationSeconds: parsed.durationSeconds || req.durationSeconds,
      video: {
        mimeType: pickedVideo.mimeType,
        codecs: pickedVideo.codecs,
        bandwidth: pickedVideo.bandwidth,
        width: pickedVideo.width,
        height: pickedVideo.height,
        initKey: vInitKey,
        segmentKeys: vSegKeys,
      },
      audio: pickedAudio && aSegKeys.length
        ? {
            mimeType: pickedAudio.mimeType,
            codecs: pickedAudio.codecs,
            bandwidth: pickedAudio.bandwidth,
            language: pickedAudio.language,
            initKey: aInitKey,
            segmentKeys: aSegKeys,
          }
        : undefined,
    });

    await this.persistEncryptedChunk({
      videoId,
      cipher,
      index: 0,
      kind: 'manifest',
      key: 'manifest.mpd',
      contentType: 'application/dash+xml',
      plaintext: textEncoder.encode(localMpd),
    });

    await this.updateVideo(videoId, {
      masterManifestKey: 'manifest.mpd',
      dashTracks,
      durationSeconds: parsed.durationSeconds || req.durationSeconds,
      totalBytes: bytesDownloaded,
      quality: pickedVideo.height ? `${pickedVideo.height}p` : req.quality,
    });
  }

  /**
   * Strict 5-point verification gate before ANY video can become `completed`.
   */
  private async verifyAndFinalize(videoId: string, cipher: YoruCipherContext): Promise<void> {
    const driver = getYoruStorageDriver();
    const record = await this.updateVideo(videoId, {
      status: 'verifying',
      progressPercent: 97,
      speedBytesPerSec: 0,
    });

    const report: YoruVerificationReport = {
      verifiedAt: Date.now(),
      allBytesDownloaded: false,
      allChunksPersisted: false,
      integrityVerified: false,
      keyAndMetadataPresent: false,
      playbackSelfTestPassed: false,
      checkedChunks: 0,
      totalPlainBytes: 0,
    };

    const metas = await driver.listChunkMetas(videoId);
    const mediaChunks = metas.filter((m) => m.kind !== 'poster');
    if (!mediaChunks.length) {
      throw new YoruDownloadError('Verification failed: no encrypted chunks found.', 'integrity');
    }

    report.keyAndMetadataPresent = Boolean(record.wrappedKey?.wrappedKeyB64 && record.id && record.title);
    if (!report.keyAndMetadataPresent) {
      throw new YoruDownloadError('Verification failed: encryption key or metadata missing.', 'integrity');
    }

    // Verify all chunks exist on OPFS/IDB and pass decryption + SHA-256 integrity
    let totalPlain = 0;
    let totalEnc = 0;
    for (const chunk of mediaChunks) {
      const ciphertext = await driver.readChunkCiphertext(chunk);
      if (!ciphertext || ciphertext.byteLength === 0) {
        throw new YoruDownloadError(`Verification failed: chunk "${chunk.key}" is missing from storage.`, 'integrity');
      }
      const decrypted = await cipher.decryptChunk(chunk.key, chunk.iv, ciphertext, chunk.sha256);
      if (decrypted.byteLength !== chunk.plainBytes) {
        throw new YoruDownloadError(`Verification failed: chunk "${chunk.key}" size mismatch.`, 'integrity');
      }
      totalPlain += decrypted.byteLength;
      totalEnc += ciphertext.byteLength;
      report.checkedChunks++;
    }
    report.allChunksPersisted = true;
    report.integrityVerified = true;
    report.totalPlainBytes = totalPlain;

    // Check completeness against expected total bytes (for MP4/WebM)
    if (record.streamFormat === 'mp4' || record.streamFormat === 'webm') {
      const expected = record.totalBytes || totalPlain;
      report.allBytesDownloaded = totalPlain > 0 && totalPlain === expected;
    } else {
      const hasManifest = metas.some((m) => m.key === (record.masterManifestKey || 'index.m3u8'));
      const hasSeg = metas.some((m) => m.kind === 'media-segment');
      report.allBytesDownloaded = hasManifest && hasSeg && totalPlain > 0;
    }
    if (!report.allBytesDownloaded) {
      throw new YoruDownloadError('Verification failed: downloaded byte count does not match expected size.', 'integrity');
    }

    // Self-test virtual Range / manifest serving via the real rangeServer path
    const paths = getYoruVirtualPaths(videoId, record.streamFormat, record.masterManifestKey);
    const selfTestReq = new Request(`http://localhost${paths.manifestUrl}`, {
      headers:
        record.streamFormat === 'mp4' || record.streamFormat === 'webm'
          ? { Range: `bytes=0-${Math.min(1023, totalPlain - 1)}` }
          : undefined,
    });
    const selfTestRes = await handleYoruOfflineRequest(selfTestReq, {
      driver,
      allowUnverified: true,
    });
    const selfTestBytes = new Uint8Array(await selfTestRes.arrayBuffer());
    if (
      (record.streamFormat === 'mp4' || record.streamFormat === 'webm')
        ? selfTestRes.status !== 206 || selfTestBytes.byteLength === 0
        : selfTestRes.status !== 200 || selfTestBytes.byteLength === 0
    ) {
      throw new YoruDownloadError('Verification failed: offline playback self-test did not pass.', 'integrity');
    }
    if (record.streamFormat === 'hls' && !textDecoder.decode(selfTestBytes).startsWith('#EXTM3U')) {
      throw new YoruDownloadError('Verification failed: local HLS manifest is invalid.', 'integrity');
    }
    if (record.streamFormat === 'dash' && !/<MPD[\s>]/i.test(textDecoder.decode(selfTestBytes))) {
      throw new YoruDownloadError('Verification failed: local DASH manifest is invalid.', 'integrity');
    }

    report.playbackSelfTestPassed = true;

    await this.updateVideo(videoId, {
      status: 'completed',
      progressPercent: 100,
      bytesDownloaded: totalPlain,
      totalBytes: totalPlain,
      encryptedBytes: totalEnc,
      chunkCount: mediaChunks.length,
      speedBytesPerSec: 0,
      verification: report,
      completedAt: Date.now(),
      error: undefined,
      errorCode: undefined,
    });
  }
}

export const yoruDownloadManager = new YoruDownloadManager();
