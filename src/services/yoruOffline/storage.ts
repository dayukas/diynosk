/**
 * Persistent storage layer for YORU-ENC:
 * - IndexedDB (`yoru-offline-db-v1`) stores:
 *     1. `master_keys` — non-exportable AES-256-GCM wrapping CryptoKeys
 *     2. `videos`      — lightweight metadata, wrapped DEKs, download state
 *     3. `chunks`      — chunk index metadata (plus ciphertext only in IDB fallback mode)
 *     4. `queue_state` — persisted download queue order for crash/reload recovery
 * - OPFS (`yoru-offline-v1/<safeVideoId>/<safeKey>.bin`) stores large encrypted
 *   chunk payloads on disk so mobile RAM and IndexedDB stay fast & lean.
 * - Automatically falls back to IndexedDB ciphertext blobs when OPFS is unavailable.
 */

import { setYoruKeyStoreAdapter } from './crypto';
import {
  YORU_CHUNKS_STORE,
  YORU_DB_NAME,
  YORU_DB_VERSION,
  YORU_MASTER_KEYS_STORE,
  YORU_OPFS_ROOT_DIR,
  YORU_QUEUE_STORE,
  YORU_VIDEOS_STORE,
  type YoruChunkRecord,
  type YoruQueueStateEntry,
  type YoruStorageBackend,
  type YoruStorageStatus,
  type YoruVideoRecord,
} from './types';

export interface YoruMasterKeyRow {
  scopeId: string;
  key: CryptoKey;
  createdAt: number;
}

export interface YoruStorageDriver {
  backend: () => Promise<YoruStorageBackend>;
  getMasterKey: (scopeId: string) => Promise<CryptoKey | null>;
  putMasterKey: (scopeId: string, key: CryptoKey) => Promise<void>;
  getVideo: (videoId: string) => Promise<YoruVideoRecord | null>;
  getAllVideos: () => Promise<YoruVideoRecord[]>;
  putVideo: (video: YoruVideoRecord) => Promise<void>;
  deleteVideo: (videoId: string) => Promise<void>;
  putChunk: (chunk: YoruChunkRecord, encryptedBytes: ArrayBuffer) => Promise<YoruChunkRecord>;
  getChunkMeta: (videoId: string, key: string) => Promise<YoruChunkRecord | null>;
  listChunkMetas: (videoId: string) => Promise<YoruChunkRecord[]>;
  readChunkCiphertext: (chunk: YoruChunkRecord) => Promise<ArrayBuffer | null>;
  deleteChunksForVideo: (videoId: string) => Promise<void>;
  getQueueState: () => Promise<YoruQueueStateEntry | null>;
  putQueueState: (entry: YoruQueueStateEntry) => Promise<void>;
  clearAll: () => Promise<void>;
}

export function sanitizeOpfsName(raw: string): string {
  return (
    String(raw || 'chunk')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^\.+/, '_')
      .slice(0, 140) || 'chunk'
  );
}

export function formatYoruStorageError(err: unknown, fallback = 'Offline storage operation failed.'): string {
  const e = err as { name?: string; message?: string } | null;
  if (
    e?.name === 'QuotaExceededError' ||
    e?.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(String(e?.message || ''))
  ) {
    return 'Not enough storage space on this device. Remove unused downloads and retry.';
  }
  return e?.message || fallback;
}

export function isQuotaExceededError(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | null;
  return Boolean(
    e?.name === 'QuotaExceededError' ||
      e?.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      /quota/i.test(String(e?.message || ''))
  );
}

export function isYoruOpfsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage) &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

let cachedOpfsSupport: boolean | null = null;

async function probeOpfsWriteable(): Promise<boolean> {
  if (cachedOpfsSupport !== null) return cachedOpfsSupport;
  if (!isYoruOpfsSupported()) {
    cachedOpfsSupport = false;
    return false;
  }
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(YORU_OPFS_ROOT_DIR, { create: true });
    const testHandle = await dir.getFileHandle('.probe', { create: true });
    if (typeof (testHandle as any).createWritable !== 'function') {
      await dir.removeEntry('.probe').catch(() => {});
      cachedOpfsSupport = false;
      return false;
    }
    const w = await testHandle.createWritable();
    await w.write(new Uint8Array([1]));
    await w.close();
    await dir.removeEntry('.probe').catch(() => {});
    cachedOpfsSupport = true;
    return true;
  } catch {
    cachedOpfsSupport = false;
    return false;
  }
}

async function opfsWriteBytes(
  videoId: string,
  fileKey: string,
  bytes: ArrayBuffer
): Promise<string> {
  const root = await navigator.storage.getDirectory();
  const base = await root.getDirectoryHandle(YORU_OPFS_ROOT_DIR, { create: true });
  const safeVideoDir = sanitizeOpfsName(videoId);
  const safeFile = `${sanitizeOpfsName(fileKey)}.bin`;
  const vDir = await base.getDirectoryHandle(safeVideoDir, { create: true });
  const handle = await vDir.getFileHandle(safeFile, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (err) {
    await writable.abort?.().catch(() => {});
    await vDir.removeEntry(safeFile).catch(() => {});
    throw err;
  }
  return `${safeVideoDir}/${safeFile}`;
}

async function opfsReadBytes(opfsFileKey: string): Promise<ArrayBuffer | null> {
  try {
    const slash = opfsFileKey.indexOf('/');
    if (slash <= 0) return null;
    const dirName = opfsFileKey.slice(0, slash);
    const fileName = opfsFileKey.slice(slash + 1);
    const root = await navigator.storage.getDirectory();
    const base = await root.getDirectoryHandle(YORU_OPFS_ROOT_DIR, { create: false });
    const vDir = await base.getDirectoryHandle(dirName, { create: false });
    const handle = await vDir.getFileHandle(fileName, { create: false });
    const file = await handle.getFile();
    return await file.arrayBuffer();
  } catch {
    return null;
  }
}

async function opfsDeleteVideoDir(videoId: string): Promise<void> {
  if (!isYoruOpfsSupported()) return;
  try {
    const root = await navigator.storage.getDirectory();
    const base = await root.getDirectoryHandle(YORU_OPFS_ROOT_DIR, { create: false });
    await base.removeEntry(sanitizeOpfsName(videoId), { recursive: true });
  } catch {
    // ignore missing dir
  }
}

async function opfsClearRoot(): Promise<void> {
  if (!isYoruOpfsSupported()) return;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(YORU_OPFS_ROOT_DIR, { recursive: true });
  } catch {
    // ignore missing dir
  }
}

// ───────────────────── IndexedDB Implementation ─────────────────────

let dbPromise: Promise<IDBDatabase> | null = null;

export function openYoruDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser.'));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const req = indexedDB.open(YORU_DB_NAME, YORU_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(YORU_MASTER_KEYS_STORE)) {
          db.createObjectStore(YORU_MASTER_KEYS_STORE, { keyPath: 'scopeId' });
        }
        if (!db.objectStoreNames.contains(YORU_VIDEOS_STORE)) {
          const videos = db.createObjectStore(YORU_VIDEOS_STORE, { keyPath: 'id' });
          videos.createIndex('by_mediaKey', 'mediaKey', { unique: false });
        }
        if (!db.objectStoreNames.contains(YORU_CHUNKS_STORE)) {
          const chunks = db.createObjectStore(YORU_CHUNKS_STORE, { keyPath: 'id' });
          chunks.createIndex('by_videoId', 'videoId', { unique: false });
        }
        if (!db.objectStoreNames.contains(YORU_QUEUE_STORE)) {
          db.createObjectStore(YORU_QUEUE_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(new Error(formatYoruStorageError(req.error, 'Could not open YORU-ENC database.')));
      };
      req.onblocked = () => {
        dbPromise = null;
        reject(new Error('Offline database is busy in another tab. Close extra tabs and retry.'));
      };
    } catch (err) {
      dbPromise = null;
      reject(new Error(formatYoruStorageError(err, 'Could not initialize YORU-ENC database.')));
    }
  });
  return dbPromise;
}

function idbAwaitTx(tx: IDBTransaction, fallbackErr: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new Error(formatYoruStorageError(tx.error, fallbackErr)));
    tx.onabort = () => reject(new Error(formatYoruStorageError(tx.error, fallbackErr)));
  });
}

function idbAwaitReq<T>(req: IDBRequest<T>, fallbackErr: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error(formatYoruStorageError(req.error, fallbackErr)));
  });
}

const defaultDriver: YoruStorageDriver = {
  async backend(): Promise<YoruStorageBackend> {
    return (await probeOpfsWriteable()) ? 'opfs' : 'indexeddb';
  },
  async getMasterKey(scopeId: string): Promise<CryptoKey | null> {
    const db = await openYoruDb();
    const tx = db.transaction(YORU_MASTER_KEYS_STORE, 'readonly');
    const row = await idbAwaitReq<YoruMasterKeyRow | undefined>(
      tx.objectStore(YORU_MASTER_KEYS_STORE).get(scopeId),
      'Failed to read installation key.'
    );
    return row?.key || null;
  },
  async putMasterKey(scopeId: string, key: CryptoKey): Promise<void> {
    const db = await openYoruDb();
    const tx = db.transaction(YORU_MASTER_KEYS_STORE, 'readwrite');
    tx.objectStore(YORU_MASTER_KEYS_STORE).put({
      scopeId,
      key,
      createdAt: Date.now(),
    } satisfies YoruMasterKeyRow);
    await idbAwaitTx(tx, 'Failed to store installation key.');
  },
  async getVideo(videoId: string): Promise<YoruVideoRecord | null> {
    const db = await openYoruDb();
    const tx = db.transaction(YORU_VIDEOS_STORE, 'readonly');
    const row = await idbAwaitReq<YoruVideoRecord | undefined>(
      tx.objectStore(YORU_VIDEOS_STORE).get(videoId),
      'Failed to load video metadata.'
    );
    return row || null;
  },
  async getAllVideos(): Promise<YoruVideoRecord[]> {
    const db = await openYoruDb();
    const tx = db.transaction(YORU_VIDEOS_STORE, 'readonly');
    const rows = await idbAwaitReq<YoruVideoRecord[]>(
      tx.objectStore(YORU_VIDEOS_STORE).getAll(),
      'Failed to list offline videos.'
    );
    return Array.isArray(rows) ? rows : [];
  },
  async putVideo(video: YoruVideoRecord): Promise<void> {
    const db = await openYoruDb();
    const tx = db.transaction(YORU_VIDEOS_STORE, 'readwrite');
    tx.objectStore(YORU_VIDEOS_STORE).put(video);
    await idbAwaitTx(tx, 'Failed to save video metadata.');
  },
  async deleteVideo(videoId: string): Promise<void> {
    const db = await openYoruDb();
    const tx = db.transaction(YORU_VIDEOS_STORE, 'readwrite');
    tx.objectStore(YORU_VIDEOS_STORE).delete(videoId);
    await idbAwaitTx(tx, 'Failed to delete video metadata.');
  },
  async putChunk(chunk: YoruChunkRecord, encryptedBytes: ArrayBuffer): Promise<YoruChunkRecord> {
    const useOpfs = await probeOpfsWriteable();
    let storedChunk: YoruChunkRecord;

    if (useOpfs) {
      const opfsFileKey = await opfsWriteBytes(chunk.videoId, chunk.key, encryptedBytes);
      storedChunk = {
        ...chunk,
        storageBackend: 'opfs',
        opfsFileKey,
        ciphertext: undefined,
      };
    } else {
      storedChunk = {
        ...chunk,
        storageBackend: 'indexeddb',
        opfsFileKey: undefined,
        ciphertext: encryptedBytes,
      };
    }

    const db = await openYoruDb();
    const tx = db.transaction(YORU_CHUNKS_STORE, 'readwrite');
    tx.objectStore(YORU_CHUNKS_STORE).put(storedChunk);
    await idbAwaitTx(tx, 'Failed to persist encrypted chunk metadata.');
    return storedChunk;
  },
  async getChunkMeta(videoId: string, key: string): Promise<YoruChunkRecord | null> {
    const db = await openYoruDb();
    const tx = db.transaction(YORU_CHUNKS_STORE, 'readonly');
    const row = await idbAwaitReq<YoruChunkRecord | undefined>(
      tx.objectStore(YORU_CHUNKS_STORE).get(`${videoId}::${key}`),
      'Failed to read encrypted chunk metadata.'
    );
    return row || null;
  },
  async listChunkMetas(videoId: string): Promise<YoruChunkRecord[]> {
    const db = await openYoruDb();
    const tx = db.transaction(YORU_CHUNKS_STORE, 'readonly');
    const idx = tx.objectStore(YORU_CHUNKS_STORE).index('by_videoId');
    const rows = await idbAwaitReq<YoruChunkRecord[]>(
      idx.getAll(IDBKeyRange.only(videoId)),
      'Failed to list encrypted chunks.'
    );
    return (Array.isArray(rows) ? rows : []).map((row) => ({
      ...row,
      // Do not keep huge inline IDB ciphertext buffers attached when listing headers
      ciphertext: undefined,
    }));
  },
  async readChunkCiphertext(chunk: YoruChunkRecord): Promise<ArrayBuffer | null> {
    if (chunk.storageBackend === 'opfs' && chunk.opfsFileKey) {
      return opfsReadBytes(chunk.opfsFileKey);
    }
    if (chunk.ciphertext) {
      return chunk.ciphertext;
    }
    const db = await openYoruDb();
    const tx = db.transaction(YORU_CHUNKS_STORE, 'readonly');
    const row = await idbAwaitReq<YoruChunkRecord | undefined>(
      tx.objectStore(YORU_CHUNKS_STORE).get(chunk.id),
      'Failed to read encrypted chunk bytes.'
    );
    return row?.ciphertext || null;
  },
  async deleteChunksForVideo(videoId: string): Promise<void> {
    await opfsDeleteVideoDir(videoId);
    const db = await openYoruDb();
    const tx = db.transaction(YORU_CHUNKS_STORE, 'readwrite');
    const store = tx.objectStore(YORU_CHUNKS_STORE);
    const idx = store.index('by_videoId');
    const keys = await idbAwaitReq<IDBValidKey[]>(
      idx.getAllKeys(IDBKeyRange.only(videoId)),
      'Failed to enumerate encrypted chunks for deletion.'
    );
    for (const k of keys) {
      store.delete(k);
    }
    await idbAwaitTx(tx, 'Failed to delete encrypted chunks.');
  },
  async getQueueState(): Promise<YoruQueueStateEntry | null> {
    const db = await openYoruDb();
    const tx = db.transaction(YORU_QUEUE_STORE, 'readonly');
    const row = await idbAwaitReq<YoruQueueStateEntry | undefined>(
      tx.objectStore(YORU_QUEUE_STORE).get('queue'),
      'Failed to load queue state.'
    );
    return row || null;
  },
  async putQueueState(entry: YoruQueueStateEntry): Promise<void> {
    const db = await openYoruDb();
    const tx = db.transaction(YORU_QUEUE_STORE, 'readwrite');
    tx.objectStore(YORU_QUEUE_STORE).put(entry);
    await idbAwaitTx(tx, 'Failed to persist queue state.');
  },
  async clearAll(): Promise<void> {
    await opfsClearRoot();
    const db = await openYoruDb();
    const tx = db.transaction([YORU_VIDEOS_STORE, YORU_CHUNKS_STORE, YORU_QUEUE_STORE], 'readwrite');
    tx.objectStore(YORU_VIDEOS_STORE).clear();
    tx.objectStore(YORU_CHUNKS_STORE).clear();
    tx.objectStore(YORU_QUEUE_STORE).clear();
    await idbAwaitTx(tx, 'Failed to clear offline storage.');
  },
};

let activeDriver: YoruStorageDriver = defaultDriver;

function wireKeyAdapter(driver: YoruStorageDriver): void {
  setYoruKeyStoreAdapter({
    getMasterKey: (scopeId) => driver.getMasterKey(scopeId),
    putMasterKey: (scopeId, key) => driver.putMasterKey(scopeId, key),
  });
}

if (typeof indexedDB !== 'undefined') {
  wireKeyAdapter(defaultDriver);
}

export function setYoruStorageDriver(driver: YoruStorageDriver | null): void {
  activeDriver = driver || defaultDriver;
  wireKeyAdapter(activeDriver);
}

export function getYoruStorageDriver(): YoruStorageDriver {
  return activeDriver;
}

/**
 * In-memory driver used exclusively by automated Node.js unit/integration tests.
 */
export function createMemoryYoruStorageDriver(options?: {
  backend?: YoruStorageBackend;
  quotaBytes?: number;
}): YoruStorageDriver {
  const keys = new Map<string, CryptoKey>();
  const videos = new Map<string, YoruVideoRecord>();
  const chunks = new Map<string, YoruChunkRecord>();
  const blobs = new Map<string, ArrayBuffer>();
  let queue: YoruQueueStateEntry | null = null;
  let storedBytes = 0;
  const maxBytes = options?.quotaBytes ?? Number.POSITIVE_INFINITY;
  const kind: YoruStorageBackend = options?.backend || 'opfs';

  return {
    async backend() {
      return kind;
    },
    async getMasterKey(scopeId) {
      return keys.get(scopeId) || null;
    },
    async putMasterKey(scopeId, key) {
      keys.set(scopeId, key);
    },
    async getVideo(videoId) {
      const v = videos.get(videoId);
      return v ? { ...v } : null;
    },
    async getAllVideos() {
      return [...videos.values()].map((v) => ({ ...v }));
    },
    async putVideo(video) {
      videos.set(video.id, { ...video });
    },
    async deleteVideo(videoId) {
      videos.delete(videoId);
    },
    async putChunk(chunk, encryptedBytes) {
      const prev = blobs.get(chunk.id);
      const nextTotal = storedBytes - (prev?.byteLength || 0) + encryptedBytes.byteLength;
      if (nextTotal > maxBytes) {
        const err = new Error('Storage quota exceeded.');
        err.name = 'QuotaExceededError';
        throw err;
      }
      const copy = encryptedBytes.slice(0);
      blobs.set(chunk.id, copy);
      storedBytes = nextTotal;
      const saved: YoruChunkRecord = {
        ...chunk,
        storageBackend: kind,
        opfsFileKey: kind === 'opfs' ? `${sanitizeOpfsName(chunk.videoId)}/${sanitizeOpfsName(chunk.key)}.bin` : undefined,
        ciphertext: undefined,
      };
      chunks.set(chunk.id, saved);
      return saved;
    },
    async getChunkMeta(videoId, key) {
      const c = chunks.get(`${videoId}::${key}`);
      return c ? { ...c } : null;
    },
    async listChunkMetas(videoId) {
      return [...chunks.values()].filter((c) => c.videoId === videoId).map((c) => ({ ...c }));
    },
    async readChunkCiphertext(chunk) {
      const b = blobs.get(chunk.id);
      return b ? b.slice(0) : null;
    },
    async deleteChunksForVideo(videoId) {
      for (const [id, c] of [...chunks.entries()]) {
        if (c.videoId === videoId) {
          const b = blobs.get(id);
          if (b) storedBytes = Math.max(0, storedBytes - b.byteLength);
          blobs.delete(id);
          chunks.delete(id);
        }
      }
    },
    async getQueueState() {
      return queue ? { ...queue, pendingIds: [...queue.pendingIds] } : null;
    },
    async putQueueState(entry) {
      queue = { ...entry, pendingIds: [...entry.pendingIds] };
    },
    async clearAll() {
      videos.clear();
      chunks.clear();
      blobs.clear();
      storedBytes = 0;
      queue = null;
    },
  };
}

export async function requestPersistentYoruStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
  try {
    const already = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    if (already) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function getYoruStorageStatus(): Promise<YoruStorageStatus> {
  const backend = await activeDriver.backend();
  let usageBytes = 0;
  let quotaBytes = 0;
  let persisted = false;

  if (typeof navigator !== 'undefined' && navigator.storage) {
    if (navigator.storage.estimate) {
      try {
        const est = await navigator.storage.estimate();
        usageBytes = Number(est.usage || 0);
        quotaBytes = Number(est.quota || 0);
      } catch {
        // ignore estimate failure
      }
    }
    if (navigator.storage.persisted) {
      try {
        persisted = await navigator.storage.persisted();
      } catch {
        // ignore
      }
    }
  }

  let yoruBytes = 0;
  let partialBytes = 0;
  try {
    const videos = await activeDriver.getAllVideos();
    for (const v of videos) {
      const sz = Math.max(0, v.encryptedBytes || v.bytesDownloaded || 0);
      yoruBytes += sz;
      if (v.status !== 'completed') partialBytes += sz;
    }
  } catch {
    // ignore read failure during estimate
  }

  return {
    usageBytes,
    quotaBytes,
    freeBytes: quotaBytes > 0 ? Math.max(0, quotaBytes - usageBytes) : 0,
    persisted,
    backend,
    yoruBytes,
    partialBytes,
  };
}

export async function checkYoruQuotaHeadroom(requiredBytes: number): Promise<void> {
  if (!Number.isFinite(requiredBytes) || requiredBytes <= 0) return;
  const status = await getYoruStorageStatus();
  if (status.quotaBytes > 0 && status.freeBytes > 0 && requiredBytes > status.freeBytes * 0.96) {
    throw new Error(
      `Not enough storage space. Need about ${Math.ceil(requiredBytes / (1024 * 1024))} MB, but only ${Math.floor(status.freeBytes / (1024 * 1024))} MB is free.`
    );
  }
}

/**
 * Remove orphan chunks belonging to deleted video records and clear failed temp entries.
 */
export async function cleanupOrphanYoruChunks(): Promise<number> {
  const driver = activeDriver;
  if (driver !== defaultDriver) return 0;
  let removed = 0;
  try {
    const videos = await driver.getAllVideos();
    const validIds = new Set(videos.map((v) => v.id));
    const db = await openYoruDb();
    const tx = db.transaction(YORU_CHUNKS_STORE, 'readwrite');
    const store = tx.objectStore(YORU_CHUNKS_STORE);
    const allChunks = await idbAwaitReq<YoruChunkRecord[]>(
      store.getAll(),
      'Failed to scan for orphan chunks.'
    );
    const orphanVideoIds = new Set<string>();
    for (const c of allChunks || []) {
      if (!validIds.has(c.videoId)) {
        store.delete(c.id);
        orphanVideoIds.add(c.videoId);
        removed++;
      }
    }
    await idbAwaitTx(tx, 'Failed to clean orphan chunks.');
    for (const vid of orphanVideoIds) {
      await opfsDeleteVideoDir(vid);
    }
  } catch {
    // non-fatal background cleanup
  }
  return removed;
}
