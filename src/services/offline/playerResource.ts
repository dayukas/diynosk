/**
 * Decrypted in-app playback resource controller and .diynosk container exporter/importer.
 *
 * Handles:
 * - Decrypting AES-GCM chunks from IndexedDB directly into memory for playback
 * - Streaming fragmented MP4 via MediaSource/SourceBuffer with safe back-buffer eviction
 *   (keeps mobile RAM low on large videos)
 * - Managed Blob URL playback for standard progressive MP4 with strict revoke() cleanup
 * - On-the-fly chunk decryption loader for offline HLS streams (zero plaintext caching)
 * - Streaming .diynosk container export & import using Blob.slice()
 */

import {
  bytesToBase64,
  createAssetCipherContext,
  restoreAssetCipherContext,
  sha256Hex,
  type AssetCipherContext,
  type WrappedAssetKey,
} from './crypto';
import {
  CONTAINER_EXTENSION,
  CONTAINER_MIME_TYPE,
  CONTAINER_VERSION,
  encodeContainerChunkFrame,
  packContainerHeader,
  parseContainerHeaderFromBlob,
  readContainerFramesFromBlob,
  sanitizeContainerFilename,
  type OfflineContainerChunkMeta,
  type OfflineContainerMetadata,
} from './container';
import {
  vaultDeleteChunksForDownload,
  vaultGetChunk,
  vaultListChunkHeadersForDownload,
  vaultPutChunk,
  vaultPutRecord,
} from './indexedDbStore';
import { getActiveStorageBackend, type OfflineStorageBackend } from './opfsStore';
import {
  isFragmentedMp4Header,
  validateHlsManifestPayload,
  validateProgressiveVideoStart,
} from './mediaValidation';

export interface VaultPlayableMeta {
  id: string;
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
  streamFormat: 'mp4' | 'hls';
  mimeType?: string;
  chunkCount?: number;
  chunkSize?: number;
  bytesDownloaded: number;
  totalBytes: number;
  durationSeconds: number;
  encrypted?: boolean;
  keyScopeId?: string;
  wrappedKeyB64?: string;
  wrapIvB64?: string;
  integrityHash?: string;
  createdAt: number;
}

export interface ManagedOfflinePlayback {
  streamFormat: 'mp4' | 'hls';
  url: string;
  encrypted: boolean;
  mimeType: string;
  decryptEntry?: (virtualPath: string) => Promise<ArrayBuffer | null>;
  attachToVideo?: (video: HTMLVideoElement) => () => void;
  revoke: () => void;
}

function getWrappedKey(meta: VaultPlayableMeta): WrappedAssetKey | null {
  if (!meta.wrappedKeyB64 || !meta.wrapIvB64 || !meta.keyScopeId) return null;
  return {
    keyScopeId: meta.keyScopeId,
    wrappedKeyB64: meta.wrappedKeyB64,
    wrapIvB64: meta.wrapIvB64,
  };
}

function supportsMediaSourceMp4(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof MediaSource !== 'undefined' &&
    typeof MediaSource.isTypeSupported === 'function' &&
    MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E, mp4a.40.2"')
  );
}

/**
 * Extract the chunk key suffix from a virtual `/offline-media/v1/<id>/<key>` path.
 */
export function extractOfflineEntryKey(virtualPath: string, basePath: string): string {
  const clean = String(virtualPath || '').split('?')[0].split('#')[0];
  if (clean.startsWith(`${basePath}/`)) {
    return clean.slice(basePath.length + 1);
  }
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

/**
 * Create a managed MediaSource stream that decrypts sequential fMP4 chunks on demand
 * and evicts old buffered ranges so mobile RAM stays bounded.
 */
function createChunkedMediaSourcePlayback(
  meta: VaultPlayableMeta,
  cipher: AssetCipherContext,
  chunkKeys: string[],
  firstPlainBytes: Uint8Array,
  mimeType: string
): ManagedOfflinePlayback | null {
  if (!supportsMediaSourceMp4() || !isFragmentedMp4Header(firstPlainBytes)) {
    return null;
  }

  const ms = new MediaSource();
  const objectUrl = URL.createObjectURL(ms);
  let aborted = false;
  let activeCleanup: (() => void) | null = null;

  const attachToVideo = (video: HTMLVideoElement): (() => void) => {
    const onSourceOpen = () => {
      if (aborted || ms.readyState !== 'open') return;
      const codecMime =
        mimeType === 'video/webm'
          ? 'video/webm; codecs="vp8, vorbis"'
          : 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"';
      if (!MediaSource.isTypeSupported(codecMime)) {
        ms.endOfStream('decode');
        return;
      }

      let sb: SourceBuffer;
      try {
        sb = ms.addSourceBuffer(codecMime);
      } catch {
        ms.endOfStream('decode');
        return;
      }

      let nextIndex = 0;
      let pumping = false;

      const waitForUpdateEnd = () =>
        new Promise<void>((resolve, reject) => {
          if (!sb.updating) {
            resolve();
            return;
          }
          const onEnd = () => {
            sb.removeEventListener('updateend', onEnd);
            sb.removeEventListener('error', onErr);
            resolve();
          };
          const onErr = () => {
            sb.removeEventListener('updateend', onEnd);
            sb.removeEventListener('error', onErr);
            reject(new Error('SourceBuffer update failed.'));
          };
          sb.addEventListener('updateend', onEnd);
          sb.addEventListener('error', onErr);
        });

      const maybeEvictBehind = async () => {
        if (aborted || sb.updating || !sb.buffered.length) return;
        const backLimit = video.currentTime - 45;
        const bufStart = sb.buffered.start(0);
        if (backLimit > bufStart + 10) {
          try {
            sb.remove(bufStart, backLimit);
            await waitForUpdateEnd();
          } catch {
            // ignore eviction race
          }
        }
      };

      const pumpNext = async () => {
        if (aborted || pumping || ms.readyState !== 'open') return;
        pumping = true;
        try {
          while (!aborted && nextIndex < chunkKeys.length && ms.readyState === 'open') {
            // Backpressure: keep buffer roughly 60s ahead to spare mobile RAM
            if (sb.buffered.length > 0) {
              const bufferedAhead = sb.buffered.end(sb.buffered.length - 1) - video.currentTime;
              if (bufferedAhead > 60 && nextIndex > 1) {
                break;
              }
            }
            await maybeEvictBehind();

            const chunkKey = chunkKeys[nextIndex];
            let plain: Uint8Array;
            if (nextIndex === 0) {
              plain = firstPlainBytes;
            } else {
              const row = await vaultGetChunk(meta.id, chunkKey);
              if (!row) {
                throw new Error(`Missing encrypted chunk ${nextIndex + 1} in offline vault.`);
              }
              plain = await cipher.decryptChunk(row.key, row.iv, row.ciphertext);
            }
            if (aborted || ms.readyState !== 'open') return;
            await waitForUpdateEnd();
            const copy = new Uint8Array(plain.byteLength);
            copy.set(plain);
            sb.appendBuffer(copy);
            await waitForUpdateEnd();
            nextIndex++;
          }

          if (!aborted && nextIndex >= chunkKeys.length && ms.readyState === 'open' && !sb.updating) {
            ms.endOfStream();
          }
        } catch {
          if (!aborted && ms.readyState === 'open') {
            try {
              ms.endOfStream('network');
            } catch {
              // ignore
            }
          }
        } finally {
          pumping = false;
        }
      };

      const onTimeUpdate = () => {
        if (nextIndex < chunkKeys.length) {
          void pumpNext();
        }
      };
      video.addEventListener('timeupdate', onTimeUpdate);
      void pumpNext();

      activeCleanup = () => {
        video.removeEventListener('timeupdate', onTimeUpdate);
      };
    };

    ms.addEventListener('sourceopen', onSourceOpen, { once: true });
    video.src = objectUrl;
    video.load();

    return () => {
      ms.removeEventListener('sourceopen', onSourceOpen);
      activeCleanup?.();
      activeCleanup = null;
    };
  };

  return {
    streamFormat: 'mp4',
    url: objectUrl,
    encrypted: true,
    mimeType,
    attachToVideo,
    revoke: () => {
      aborted = true;
      activeCleanup?.();
      activeCleanup = null;
      try {
        if (ms.readyState === 'open') ms.endOfStream();
      } catch {
        // ignore
      }
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // ignore
      }
    },
  };
}

/**
 * Load & unlock an encrypted download from IndexedDB for in-app playback.
 * Throws a clear user-facing Error if chunks are missing, corrupted, or key scope mismatches.
 */
export async function createDecryptedVaultPlayback(
  meta: VaultPlayableMeta,
  basePath: string
): Promise<ManagedOfflinePlayback> {
  const wrappedKey = getWrappedKey(meta);
  if (!wrappedKey) {
    throw new Error('Offline encryption metadata is missing. Please re-download this video.');
  }

  const headers = await vaultListChunkHeadersForDownload(meta.id);
  if (!headers.length) {
    throw new Error('No encrypted video data found in device storage. Please re-download.');
  }
  if (meta.chunkCount && headers.length < meta.chunkCount) {
    throw new Error(
      `Offline download is incomplete (${headers.length}/${meta.chunkCount} chunks stored). Please retry download.`
    );
  }

  const cipher = await restoreAssetCipherContext(meta.id, wrappedKey, CONTAINER_VERSION);

  if (meta.streamFormat === 'hls') {
    const manifestHeader = headers.find((h) => h.key === 'index.m3u8');
    if (!manifestHeader) {
      throw new Error('Offline HLS manifest is missing. Please re-download.');
    }
    // Verify we can actually decrypt & parse the manifest before handing off to player
    const manifestRow = await vaultGetChunk(meta.id, 'index.m3u8');
    if (!manifestRow) {
      throw new Error('Offline HLS manifest chunk could not be read.');
    }
    const manifestBytes = await cipher.decryptChunk(
      manifestRow.key,
      manifestRow.iv,
      manifestRow.ciphertext
    );
    const manifestText = new TextDecoder('utf-8').decode(manifestBytes);
    const manifestCheck = validateHlsManifestPayload(manifestText);
    if (!manifestCheck.ok) {
      throw new Error(manifestCheck.reason || 'Offline playlist failed integrity check.');
    }

    let revoked = false;
    const decryptEntry = async (virtualPath: string): Promise<ArrayBuffer | null> => {
      if (revoked) return null;
      const key = extractOfflineEntryKey(virtualPath, basePath);
      const row = await vaultGetChunk(meta.id, key);
      if (!row) return null;
      const plain = await cipher.decryptChunk(row.key, row.iv, row.ciphertext);
      const out = new Uint8Array(plain.byteLength);
      out.set(plain);
      return out.buffer;
    };

    return {
      streamFormat: 'hls',
      url: `${basePath}/index.m3u8`,
      encrypted: true,
      mimeType: 'application/vnd.apple.mpegurl',
      decryptEntry,
      revoke: () => {
        revoked = true;
      },
    };
  }

  // MP4 progressive / fragmented vault playback
  const mp4Headers = headers.filter((h) => h.kind === 'mp4').sort((a, b) => a.index - b.index);
  if (!mp4Headers.length) {
    throw new Error('Offline video chunks are missing. Please re-download.');
  }

  const firstRow = await vaultGetChunk(meta.id, mp4Headers[0].key);
  if (!firstRow) {
    throw new Error('First offline video chunk could not be read.');
  }
  const firstPlain = await cipher.decryptChunk(firstRow.key, firstRow.iv, firstRow.ciphertext);
  const startCheck = validateProgressiveVideoStart(firstPlain, meta.mimeType || firstRow.contentType);
  if (!startCheck.ok) {
    throw new Error(startCheck.reason || 'Stored offline video header failed integrity check.');
  }

  // Use chunked MediaSource for large fragmented MP4s so mobile RAM stays low
  if (mp4Headers.length > 1 && meta.bytesDownloaded > 64 * 1024 * 1024) {
    const msPlayback = createChunkedMediaSourcePlayback(
      meta,
      cipher,
      mp4Headers.map((h) => h.key),
      firstPlain,
      startCheck.mimeType
    );
    if (msPlayback) {
      return msPlayback;
    }
  }

  // Standard progressive MP4: decrypt chunk-by-chunk into Blob parts and release raw buffers
  const parts: BlobPart[] = [firstPlain as BlobPart];
  for (let i = 1; i < mp4Headers.length; i++) {
    const row = await vaultGetChunk(meta.id, mp4Headers[i].key);
    if (!row) {
      throw new Error(`Missing encrypted chunk ${i + 1}/${mp4Headers.length}. Please re-download.`);
    }
    const plain = await cipher.decryptChunk(row.key, row.iv, row.ciphertext);
    parts.push(plain as BlobPart);
  }
  const blob = new Blob(parts, { type: startCheck.mimeType });
  if (blob.size < 1024) {
    throw new Error('Decrypted offline video is empty or corrupted.');
  }
  const objectUrl = URL.createObjectURL(blob);
  return {
    streamFormat: 'mp4',
    url: objectUrl,
    encrypted: true,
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

/**
 * Decrypt all stored MP4 chunks into a standard playable .mp4 Blob (used for "Download MP4" export from vault).
 */
export async function decryptVaultMp4ToBlob(
  meta: VaultPlayableMeta,
  onProgress?: (percent: number, stage: string) => void,
  signal?: AbortSignal
): Promise<Blob> {
  const wrappedKey = getWrappedKey(meta);
  if (!wrappedKey) throw new Error('Offline encryption metadata is missing.');
  const headers = (await vaultListChunkHeadersForDownload(meta.id))
    .filter((h) => h.kind === 'mp4')
    .sort((a, b) => a.index - b.index);
  if (!headers.length) throw new Error('No MP4 chunks found in offline vault.');

  const cipher = await restoreAssetCipherContext(meta.id, wrappedKey, CONTAINER_VERSION);
  const parts: BlobPart[] = [];
  for (let i = 0; i < headers.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const row = await vaultGetChunk(meta.id, headers[i].key);
    if (!row) throw new Error(`Missing chunk ${i + 1} during MP4 export.`);
    const plain = await cipher.decryptChunk(row.key, row.iv, row.ciphertext);
    parts.push(plain as BlobPart);
    onProgress?.(
      Math.min(99, Math.round(((i + 1) / headers.length) * 100)),
      `Decrypting MP4 · ${Math.round(((i + 1) / headers.length) * 100)}%`
    );
  }
  return new Blob(parts, { type: meta.mimeType || 'video/mp4' });
}

/**
 * Export an encrypted vault download as a standalone `.diynosk` container file
 * (DIYNV1 header + per-chunk IVs + AES-GCM ciphertext frames, zero plaintext exposure).
 */
export async function exportVaultAsContainerFile(
  meta: VaultPlayableMeta,
  options?: {
    onProgress?: (percent: number, stage: string) => void;
    signal?: AbortSignal;
  }
): Promise<{ filename: string; bytes: number }> {
  const wrappedKey = getWrappedKey(meta);
  if (!wrappedKey) {
    throw new Error('This download is not in the encrypted app container format. Re-download it first.');
  }
  const headers = await vaultListChunkHeadersForDownload(meta.id);
  if (!headers.length) {
    throw new Error('No encrypted chunks found in offline storage.');
  }

  options?.onProgress?.(5, 'Packing container header…');

  const chunkMetaList: OfflineContainerChunkMeta[] = [];
  const frames: BlobPart[] = [];
  let totalPlainBytes = 0;
  let totalCipherBytes = 0;

  for (let i = 0; i < headers.length; i++) {
    if (options?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const row = await vaultGetChunk(meta.id, headers[i].key);
    if (!row) {
      throw new Error(`Missing chunk ${headers[i].key} while packing container.`);
    }
    const frame = encodeContainerChunkFrame(row.iv, row.ciphertext);
    frames.push(frame as BlobPart);
    totalPlainBytes += row.plainBytes;
    totalCipherBytes += row.ciphertext.byteLength;
    chunkMetaList.push({
      index: i,
      kind: row.kind,
      key: row.key,
      contentType: row.contentType,
      plainBytes: row.plainBytes,
      cipherBytes: row.ciphertext.byteLength,
      ivB64: bytesToBase64(row.iv),
      ...(row.sha256 ? { sha256: row.sha256 } : {}),
    });
    options?.onProgress?.(
      Math.min(96, Math.round(((i + 1) / headers.length) * 95)),
      `Packing ${i + 1}/${headers.length}`
    );
  }

  const containerMeta: OfflineContainerMetadata = {
    format: 'diynosk-offline-container',
    version: CONTAINER_VERSION,
    mediaId: meta.watchIdentity,
    downloadId: meta.id,
    title: meta.title,
    kind: meta.kind,
    season: meta.season,
    episode: meta.episode,
    episodeLabel: meta.episodeLabel,
    quality: meta.quality,
    streamFormat: meta.streamFormat,
    mimeType: meta.mimeType || (meta.streamFormat === 'hls' ? 'application/vnd.apple.mpegurl' : 'video/mp4'),
    chunkSize: meta.chunkSize || 2 * 1024 * 1024,
    chunkCount: chunkMetaList.length,
    totalPlainBytes,
    totalCipherBytes,
    keyScopeId: wrappedKey.keyScopeId,
    wrappedKeyB64: wrappedKey.wrappedKeyB64,
    wrapIvB64: wrappedKey.wrapIvB64,
    year: meta.year,
    genres: meta.genres,
    durationSeconds: meta.durationSeconds,
    integrityHash: meta.integrityHash,
    createdAt: meta.createdAt,
    chunks: chunkMetaList,
  };

  const headerBytes = packContainerHeader(containerMeta);
  const containerBlob = new Blob([headerBytes as BlobPart, ...frames], {
    type: CONTAINER_MIME_TYPE,
  });

  const baseTitle =
    meta.kind === 'Series'
      ? `${meta.title} S${String(meta.season).padStart(2, '0')}E${String(meta.episode).padStart(2, '0')}`
      : meta.kind === 'Anime'
        ? `${meta.title} Ep ${String(meta.episode).padStart(2, '0')}`
        : meta.title;
  const filename = sanitizeContainerFilename(`${baseTitle}${CONTAINER_EXTENSION}`);

  const objUrl = URL.createObjectURL(containerBlob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => {
    try {
      URL.revokeObjectURL(objUrl);
    } catch {
      // ignore
    }
  }, 60_000);

  options?.onProgress?.(100, 'Container exported');
  return { filename, bytes: containerBlob.size };
}

/**
 * Import a `.diynosk` container file into IndexedDB using streaming Blob.slice() reads.
 * Verifies magic header, version, wrapped key decryption, chunk count, and first chunk integrity.
 */
export async function importContainerFileIntoVault(
  file: Blob,
  options?: {
    onProgress?: (percent: number, stage: string) => void;
    signal?: AbortSignal;
  }
): Promise<VaultPlayableMeta & { status: 'completed'; progressPercent: number; sourceLabel: string; containerFormat: 'diynosk'; containerVersion: number; verifiedAt: number }> {
  const { meta, payloadOffset } = await parseContainerHeaderFromBlob(file);

  // Confirm this device/account can unlock the container BEFORE writing chunks
  const cipher = await restoreAssetCipherContext(
    meta.downloadId,
    {
      keyScopeId: meta.keyScopeId,
      wrappedKeyB64: meta.wrappedKeyB64,
      wrapIvB64: meta.wrapIvB64,
    },
    meta.version
  );

  await vaultDeleteChunksForDownload(meta.downloadId).catch(() => {});

  let verifiedFirst = false;
  let storedCount = 0;

  try {
    await readContainerFramesFromBlob(
      file,
      payloadOffset,
      meta.chunks,
      async (chunkMeta, iv, ciphertext) => {
        if (!verifiedFirst) {
          const plain = await cipher.decryptChunk(chunkMeta.key, iv, ciphertext);
          if (meta.streamFormat === 'mp4') {
            const check = validateProgressiveVideoStart(plain, chunkMeta.contentType);
            if (!check.ok) throw new Error(check.reason || 'Container video header invalid.');
          }
          verifiedFirst = true;
        }
        await vaultPutChunk({
          id: `${meta.downloadId}::${chunkMeta.key}`,
          downloadId: meta.downloadId,
          index: chunkMeta.index,
          kind: chunkMeta.kind,
          key: chunkMeta.key,
          contentType: chunkMeta.contentType,
          plainBytes: chunkMeta.plainBytes,
          cipherBytes: ciphertext.byteLength,
          iv,
          ciphertext,
          sha256: chunkMeta.sha256,
        });
        storedCount++;
        options?.onProgress?.(
          Math.min(98, Math.round((storedCount / meta.chunkCount) * 98)),
          `Importing ${storedCount}/${meta.chunkCount}`
        );
      },
      options?.signal
    );

    if (storedCount !== meta.chunkCount) {
      throw new Error(`Imported chunk count mismatch (${storedCount}/${meta.chunkCount}).`);
    }

    const record = {
      id: meta.downloadId,
      watchIdentity: meta.mediaId,
      title: meta.title,
      kind: meta.kind,
      season: meta.season,
      episode: meta.episode,
      episodeLabel: meta.episodeLabel,
      poster: '',
      year: meta.year || '',
      genres: meta.genres || [],
      quality: meta.quality || 'HD',
      streamFormat: meta.streamFormat,
      mimeType: meta.mimeType,
      sourceLabel: 'Imported .diynosk',
      status: 'completed' as const,
      bytesDownloaded: meta.totalPlainBytes,
      totalBytes: meta.totalPlainBytes,
      progressPercent: 100,
      durationSeconds: meta.durationSeconds || 0,
      chunkCount: meta.chunkCount,
      chunkSize: meta.chunkSize,
      encrypted: true,
      containerFormat: 'diynosk' as const,
      containerVersion: meta.version,
      keyScopeId: meta.keyScopeId,
      wrappedKeyB64: meta.wrappedKeyB64,
      wrapIvB64: meta.wrapIvB64,
      integrityHash: meta.integrityHash,
      verifiedAt: Date.now(),
      createdAt: meta.createdAt || Date.now(),
      completedAt: Date.now(),
    };
    await vaultPutRecord(record);
    options?.onProgress?.(100, 'Imported');
    return record;
  } catch (err) {
    await vaultDeleteChunksForDownload(meta.downloadId).catch(() => {});
    throw err;
  }
}

export interface ImportLocalVideoParams {
  file: Blob & { name?: string };
  id: string;
  watchIdentity: string;
  title: string;
  kind: 'Film' | 'Series' | 'Anime';
  format?: string;
  season: number;
  episode: number;
  episodeLabel: string;
  poster?: string;
  year?: string;
  genres?: string[];
  quality?: string;
  durationSeconds?: number;
  chunkSizeBytes?: number;
  onProgress?: (percent: number, stage: string) => void;
  signal?: AbortSignal;
}

/**
 * Encrypt and store a user-selected local video file (.mp4/.webm/.mkv/.mov)
 * into DIYNOSK's offline vault (OPFS with IndexedDB fallback) in 2 MiB chunks
 * so large episodes never blow up mobile RAM.
 */
export async function importLocalVideoIntoVault(
  params: ImportLocalVideoParams
): Promise<
  VaultPlayableMeta & {
    status: 'completed';
    progressPercent: number;
    sourceLabel: string;
    containerFormat: 'diynosk';
    containerVersion: number;
    storageBackend: OfflineStorageBackend;
    encryptedBytes: number;
    verifiedAt: number;
  }
> {
  const { file, id } = params;
  if (!file || file.size < 1024) {
    throw new Error('Selected video file is empty or too small to play.');
  }
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('Web Crypto encryption is unavailable in this browser context (HTTPS required).');
  }

  const chunkSize = Math.max(256 * 1024, params.chunkSizeBytes || 2 * 1024 * 1024);
  const totalChunks = Math.ceil(file.size / chunkSize);

  // Peek & validate container start before allocating keys or deleting old chunks
  const headBytes = new Uint8Array(await file.slice(0, Math.min(file.size, 64 * 1024)).arrayBuffer());
  const startCheck = validateProgressiveVideoStart(headBytes, file.type || 'video/mp4');
  if (!startCheck.ok) {
    throw new Error(
      startCheck.reason || 'Selected file does not look like a valid MP4/WebM/TS video.'
    );
  }

  const storageBackend = await getActiveStorageBackend();
  const cipher = await createAssetCipherContext(id, undefined, CONTAINER_VERSION);
  await vaultDeleteChunksForDownload(id).catch(() => {});

  let totalPlainBytes = 0;
  let totalCipherBytes = 0;
  let firstChunkHash = '';

  try {
    for (let i = 0; i < totalChunks; i++) {
      if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const start = i * chunkSize;
      const end = Math.min(file.size, start + chunkSize);
      const plainBytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
      if (plainBytes.byteLength === 0) continue;

      const key = `chunk-${i}`;
      const { iv, ciphertext } = await cipher.encryptChunk(key, plainBytes);
      const sha256 = i === 0 ? await sha256Hex(plainBytes) : undefined;
      if (i === 0 && sha256) firstChunkHash = sha256;

      await vaultPutChunk({
        id: `${id}::${key}`,
        downloadId: id,
        index: i,
        kind: 'mp4',
        key,
        contentType: startCheck.mimeType,
        plainBytes: plainBytes.byteLength,
        cipherBytes: ciphertext.byteLength,
        iv,
        ciphertext,
        storageBackend,
        ...(sha256 ? { sha256 } : {}),
      });

      totalPlainBytes += plainBytes.byteLength;
      totalCipherBytes += ciphertext.byteLength;

      params.onProgress?.(
        Math.min(98, Math.round(((i + 1) / totalChunks) * 98)),
        `Encrypting chunk ${i + 1}/${totalChunks}`
      );
    }

    if (totalPlainBytes !== file.size || totalPlainBytes < 1024) {
      throw new Error('Imported file size verification failed.');
    }

    // Verify chunk 0 decrypts cleanly back from OPFS/IndexedDB before marking complete
    const verifyRow = await vaultGetChunk(id, 'chunk-0');
    if (!verifyRow) {
      throw new Error('Encrypted local video failed post-write verification.');
    }
    const verifyPlain = await cipher.decryptChunk(verifyRow.key, verifyRow.iv, verifyRow.ciphertext);
    const verifyCheck = validateProgressiveVideoStart(verifyPlain, startCheck.mimeType);
    if (!verifyCheck.ok) {
      throw new Error(verifyCheck.reason || 'Decrypted local video header failed verification.');
    }

    const record = {
      id,
      watchIdentity: params.watchIdentity,
      title: params.title,
      kind: params.kind,
      ...(params.format ? { format: params.format } : {}),
      season: Math.max(1, Math.floor(Number(params.season) || 1)),
      episode: Math.max(1, Math.floor(Number(params.episode) || 1)),
      episodeLabel: params.episodeLabel,
      poster: params.poster || '',
      year: params.year || '',
      genres: params.genres || [],
      quality: params.quality || 'Local',
      streamFormat: 'mp4' as const,
      mimeType: verifyCheck.mimeType,
      sourceLabel: 'Imported Local Video',
      status: 'completed' as const,
      bytesDownloaded: totalPlainBytes,
      totalBytes: totalPlainBytes,
      encryptedBytes: totalCipherBytes,
      progressPercent: 100,
      durationSeconds: Number(params.durationSeconds) || 0,
      chunkCount: totalChunks,
      chunkSize,
      encrypted: true,
      containerFormat: 'diynosk' as const,
      containerVersion: CONTAINER_VERSION,
      storageBackend,
      keyScopeId: cipher.wrappedKey.keyScopeId,
      wrappedKeyB64: cipher.wrappedKey.wrappedKeyB64,
      wrapIvB64: cipher.wrappedKey.wrapIvB64,
      integrityHash: firstChunkHash || (await sha256Hex(verifyPlain)),
      verifiedAt: Date.now(),
      createdAt: Date.now(),
      completedAt: Date.now(),
    };

    await vaultPutRecord(record);
    params.onProgress?.(100, 'Encrypted & saved offline');
    return record;
  } catch (err) {
    await vaultDeleteChunksForDownload(id).catch(() => {});
    throw err;
  }
}
