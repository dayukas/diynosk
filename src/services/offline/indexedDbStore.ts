/**
 * IndexedDB storage layer for DIYNOSK encrypted offline vault.
 *
 * Guarantees:
 * - Zero silent write failures: every transaction rejects on `onerror` / `onabort`
 *   and translates `QuotaExceededError` into a clear user-facing error message.
 * - Stores encrypted video chunks separately from lightweight record metadata so
 *   listing downloads never loads video payloads into memory.
 * - Stores non-exportable Web Crypto wrapping keys per account/device scope.
 */

import { setKeyPersistenceAdapter } from './crypto';
import type { OfflineChunkKind } from './container';
import {
  isOpfsAvailable,
  opfsClearAll,
  opfsDeleteDownload,
  opfsReadChunk,
  opfsWriteChunk,
  type OfflineStorageBackend,
} from './opfsStore';

export const VAULT_DB_NAME = 'diynosk-offline-vault-v2';
export const VAULT_DB_VERSION = 1;
export const VAULT_KEYS_STORE = 'keys';
export const VAULT_RECORDS_STORE = 'records';
export const VAULT_CHUNKS_STORE = 'chunks';

export interface StoredEncryptedChunk {
  id: string; // `${downloadId}::${key}`
  downloadId: string;
  index: number;
  kind: OfflineChunkKind;
  key: string; // e.g. 'chunk-0', 'index.m3u8', 'seg-0'
  contentType: string;
  plainBytes: number;
  cipherBytes: number;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
  storageBackend?: OfflineStorageBackend;
  sha256?: string;
}

export interface StoredKeyEntry {
  scopeId: string;
  key: CryptoKey;
  createdAt: number;
}

export function buildChunkStorageId(downloadId: string, key: string): string {
  return `${downloadId}::${key}`;
}

export function formatStorageError(err: unknown, fallback = 'Offline storage write failed.'): string {
  const domErr = err as { name?: string; message?: string } | null;
  if (
    domErr?.name === 'QuotaExceededError' ||
    domErr?.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(String(domErr?.message || ''))
  ) {
    return 'Not enough device storage space. Delete old offline downloads and try again.';
  }
  return domErr?.message || fallback;
}

let vaultDbPromise: Promise<IDBDatabase> | null = null;

export function hasIndexedDbSupport(): boolean {
  return typeof indexedDB !== 'undefined';
}

export function openVaultDb(): Promise<IDBDatabase> {
  if (!hasIndexedDbSupport()) {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser.'));
  }
  if (vaultDbPromise) return vaultDbPromise;

  vaultDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const req = indexedDB.open(VAULT_DB_NAME, VAULT_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(VAULT_KEYS_STORE)) {
          db.createObjectStore(VAULT_KEYS_STORE, { keyPath: 'scopeId' });
        }
        if (!db.objectStoreNames.contains(VAULT_RECORDS_STORE)) {
          db.createObjectStore(VAULT_RECORDS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(VAULT_CHUNKS_STORE)) {
          const chunkStore = db.createObjectStore(VAULT_CHUNKS_STORE, { keyPath: 'id' });
          chunkStore.createIndex('by_downloadId', 'downloadId', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          vaultDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        vaultDbPromise = null;
        reject(new Error(formatStorageError(req.error, 'Could not open offline storage database.')));
      };
      req.onblocked = () => {
        vaultDbPromise = null;
        reject(new Error('Offline storage database is busy in another tab. Close extra tabs and retry.'));
      };
    } catch (err) {
      vaultDbPromise = null;
      reject(new Error(formatStorageError(err, 'Could not initialize offline storage database.')));
    }
  });

  return vaultDbPromise;
}

function awaitTx(tx: IDBTransaction, fallbackErr: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new Error(formatStorageError(tx.error, fallbackErr)));
    tx.onabort = () => reject(new Error(formatStorageError(tx.error, fallbackErr)));
  });
}

function awaitRequest<T>(req: IDBRequest<T>, fallbackErr: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error(formatStorageError(req.error, fallbackErr)));
  });
}

// Register IndexedDB key persistence automatically when running in a browser
if (hasIndexedDbSupport()) {
  setKeyPersistenceAdapter({
    async getKey(scopeId: string): Promise<CryptoKey | null> {
      const db = await openVaultDb();
      const tx = db.transaction(VAULT_KEYS_STORE, 'readonly');
      const entry = await awaitRequest<StoredKeyEntry | undefined>(
        tx.objectStore(VAULT_KEYS_STORE).get(scopeId),
        'Could not read offline encryption key.'
      );
      return entry?.key || null;
    },
    async putKey(scopeId: string, key: CryptoKey): Promise<void> {
      const db = await openVaultDb();
      const tx = db.transaction(VAULT_KEYS_STORE, 'readwrite');
      tx.objectStore(VAULT_KEYS_STORE).put({
        scopeId,
        key,
        createdAt: Date.now(),
      } satisfies StoredKeyEntry);
      await awaitTx(tx, 'Could not save offline encryption key.');
    },
  });
}

export async function vaultPutRecord<T extends { id: string }>(record: T): Promise<void> {
  const db = await openVaultDb();
  const tx = db.transaction(VAULT_RECORDS_STORE, 'readwrite');
  tx.objectStore(VAULT_RECORDS_STORE).put(record);
  await awaitTx(tx, 'Could not save offline download metadata.');
}

export async function vaultGetRecord<T>(id: string): Promise<T | null> {
  const db = await openVaultDb();
  const tx = db.transaction(VAULT_RECORDS_STORE, 'readonly');
  const res = await awaitRequest<T | undefined>(
    tx.objectStore(VAULT_RECORDS_STORE).get(id),
    'Could not read offline download metadata.'
  );
  return res || null;
}

export async function vaultGetAllRecords<T>(): Promise<T[]> {
  const db = await openVaultDb();
  const tx = db.transaction(VAULT_RECORDS_STORE, 'readonly');
  const res = await awaitRequest<T[]>(
    tx.objectStore(VAULT_RECORDS_STORE).getAll(),
    'Could not list offline downloads.'
  );
  return Array.isArray(res) ? res : [];
}

export async function vaultDeleteRecord(id: string): Promise<void> {
  const db = await openVaultDb();
  const tx = db.transaction(VAULT_RECORDS_STORE, 'readwrite');
  tx.objectStore(VAULT_RECORDS_STORE).delete(id);
  await awaitTx(tx, 'Could not delete offline download metadata.');
}

export async function vaultPutChunk(chunk: StoredEncryptedChunk): Promise<void> {
  const preferOpfs = chunk.storageBackend !== 'indexeddb' && (await isOpfsAvailable());
  let rowToStore: StoredEncryptedChunk = chunk;

  if (preferOpfs) {
    try {
      await opfsWriteChunk(chunk.downloadId, chunk.key, chunk.ciphertext);
      // Keep only metadata + IV in IndexedDB; heavy encrypted bytes live on disk in OPFS
      rowToStore = {
        ...chunk,
        storageBackend: 'opfs',
        ciphertext: new ArrayBuffer(0),
      };
    } catch {
      // OPFS write failed (e.g., transient quota/permission issue) — gracefully store in IndexedDB
      rowToStore = {
        ...chunk,
        storageBackend: 'indexeddb',
      };
    }
  } else {
    rowToStore = {
      ...chunk,
      storageBackend: 'indexeddb',
    };
  }

  const db = await openVaultDb();
  const tx = db.transaction(VAULT_CHUNKS_STORE, 'readwrite');
  tx.objectStore(VAULT_CHUNKS_STORE).put(rowToStore);
  await awaitTx(tx, 'Could not save encrypted video chunk to offline storage.');
}

export async function vaultGetChunk(
  downloadId: string,
  key: string
): Promise<StoredEncryptedChunk | null> {
  const db = await openVaultDb();
  const tx = db.transaction(VAULT_CHUNKS_STORE, 'readonly');
  const res = await awaitRequest<StoredEncryptedChunk | undefined>(
    tx.objectStore(VAULT_CHUNKS_STORE).get(buildChunkStorageId(downloadId, key)),
    'Could not read encrypted video chunk.'
  );
  if (!res) return null;

  if (res.storageBackend === 'opfs' || (!res.ciphertext?.byteLength && res.cipherBytes > 0)) {
    const opfsBuf = await opfsReadChunk(downloadId, key);
    if (!opfsBuf || opfsBuf.byteLength === 0) {
      return null;
    }
    return {
      ...res,
      storageBackend: 'opfs',
      ciphertext: opfsBuf,
    };
  }

  return res;
}

export async function vaultListChunkHeadersForDownload(
  downloadId: string
): Promise<Array<Omit<StoredEncryptedChunk, 'ciphertext'>>> {
  const db = await openVaultDb();
  const tx = db.transaction(VAULT_CHUNKS_STORE, 'readonly');
  const index = tx.objectStore(VAULT_CHUNKS_STORE).index('by_downloadId');
  const range = IDBKeyRange.only(downloadId);
  const out: Array<Omit<StoredEncryptedChunk, 'ciphertext'>> = [];

  await new Promise<void>((resolve, reject) => {
    const cursorReq = index.openCursor(range);
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) {
        resolve();
        return;
      }
      const val = cursor.value as StoredEncryptedChunk;
      out.push({
        id: val.id,
        downloadId: val.downloadId,
        index: val.index,
        kind: val.kind,
        key: val.key,
        contentType: val.contentType,
        plainBytes: val.plainBytes,
        cipherBytes: val.cipherBytes,
        iv: val.iv,
        storageBackend: val.storageBackend || 'indexeddb',
        sha256: val.sha256,
      });
      cursor.continue();
    };
    cursorReq.onerror = () =>
      reject(new Error(formatStorageError(cursorReq.error, 'Could not inspect offline chunks.')));
  });

  out.sort((a, b) => a.index - b.index);
  return out;
}

export async function vaultDeleteChunksForDownload(downloadId: string): Promise<void> {
  const db = await openVaultDb();
  const tx = db.transaction(VAULT_CHUNKS_STORE, 'readwrite');
  const index = tx.objectStore(VAULT_CHUNKS_STORE).index('by_downloadId');
  const range = IDBKeyRange.only(downloadId);

  await Promise.all([
    opfsDeleteDownload(downloadId).catch(() => {}),
    new Promise<void>((resolve, reject) => {
      const req = index.openKeyCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        tx.objectStore(VAULT_CHUNKS_STORE).delete(cursor.primaryKey);
        cursor.continue();
      };
      req.onerror = () => reject(new Error(formatStorageError(req.error, 'Could not clear offline chunks.')));
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error(formatStorageError(tx.error, 'Could not clear offline chunks.')));
    }),
  ]);
}

export async function vaultClearAllData(): Promise<void> {
  const db = await openVaultDb();
  const tx = db.transaction([VAULT_RECORDS_STORE, VAULT_CHUNKS_STORE], 'readwrite');
  tx.objectStore(VAULT_RECORDS_STORE).clear();
  tx.objectStore(VAULT_CHUNKS_STORE).clear();
  await Promise.all([
    awaitTx(tx, 'Could not clear offline vault.'),
    opfsClearAll().catch(() => {}),
  ]);
}
