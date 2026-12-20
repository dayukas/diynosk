/**
 * Origin Private File System (OPFS) encrypted chunk backend for DIYNOSK.
 *
 * Keeps large encrypted `.diynosk` video chunks on disk inside the browser's
 * sandboxed Origin Private File System instead of IndexedDB blobs so mobile RAM
 * and browser transaction overhead stay low.
 *
 * Always degrades gracefully to IndexedDB when OPFS is unavailable or blocked
 * (e.g., private browsing, older browsers, or restricted WebViews).
 */

export const OPFS_VAULT_ROOT_DIR = 'diynosk-offline-vault-v2';

export type OfflineStorageBackend = 'opfs' | 'indexeddb';

let opfsSupportedCache: boolean | null = null;
let opfsRootPromise: Promise<FileSystemDirectoryHandle> | null = null;

/**
 * Convert an arbitrary downloadId or chunk key into a safe, deterministic OPFS filename segment.
 */
export function sanitizeOpfsSegment(raw: string): string {
  const safe = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .slice(0, 120);
  return safe || 'item';
}

export function buildOpfsChunkFilename(key: string): string {
  return `${sanitizeOpfsSegment(key)}.bin`;
}

/**
 * Probe whether OPFS (`navigator.storage.getDirectory()` + `createWritable()`) works in this runtime.
 */
export async function isOpfsAvailable(): Promise<boolean> {
  if (opfsSupportedCache !== null) return opfsSupportedCache;
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.storage?.getDirectory !== 'function'
  ) {
    opfsSupportedCache = false;
    return false;
  }
  try {
    const root = await navigator.storage.getDirectory();
    const vaultDir = await root.getDirectoryHandle(OPFS_VAULT_ROOT_DIR, { create: true });
    // Verify writable file support (some older Safari versions expose getDirectory without createWritable)
    const testHandle = await vaultDir.getFileHandle('.probe', { create: true });
    if (typeof testHandle.createWritable !== 'function') {
      await vaultDir.removeEntry('.probe').catch(() => {});
      opfsSupportedCache = false;
      return false;
    }
    const writable = await testHandle.createWritable();
    await writable.write(new Uint8Array([1]));
    await writable.close();
    await vaultDir.removeEntry('.probe').catch(() => {});
    opfsSupportedCache = true;
    opfsRootPromise = Promise.resolve(vaultDir);
    return true;
  } catch {
    opfsSupportedCache = false;
    opfsRootPromise = null;
    return false;
  }
}

export async function getActiveStorageBackend(): Promise<OfflineStorageBackend> {
  return (await isOpfsAvailable()) ? 'opfs' : 'indexeddb';
}

async function getOpfsVaultDir(): Promise<FileSystemDirectoryHandle> {
  if (opfsRootPromise) return opfsRootPromise;
  const available = await isOpfsAvailable();
  if (!available) {
    throw new Error('OPFS is unavailable in this browser.');
  }
  if (!opfsRootPromise) {
    const root = await navigator.storage.getDirectory();
    opfsRootPromise = root.getDirectoryHandle(OPFS_VAULT_ROOT_DIR, { create: true });
  }
  return opfsRootPromise;
}

export async function opfsWriteChunk(
  downloadId: string,
  key: string,
  ciphertext: ArrayBuffer | Uint8Array
): Promise<void> {
  const vaultDir = await getOpfsVaultDir();
  const dlDir = await vaultDir.getDirectoryHandle(sanitizeOpfsSegment(downloadId), {
    create: true,
  });
  const fileHandle = await dlDir.getFileHandle(buildOpfsChunkFilename(key), { create: true });
  const writable = await fileHandle.createWritable();
  try {
    const bytes = ciphertext instanceof Uint8Array ? ciphertext : new Uint8Array(ciphertext);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    await writable.write(copy);
    await writable.close();
  } catch (err) {
    await writable.abort().catch(() => {});
    throw err;
  }
}

export async function opfsReadChunk(
  downloadId: string,
  key: string
): Promise<ArrayBuffer | null> {
  try {
    const vaultDir = await getOpfsVaultDir();
    const dlDir = await vaultDir.getDirectoryHandle(sanitizeOpfsSegment(downloadId), {
      create: false,
    });
    const fileHandle = await dlDir.getFileHandle(buildOpfsChunkFilename(key), { create: false });
    const file = await fileHandle.getFile();
    return await file.arrayBuffer();
  } catch {
    return null;
  }
}

export async function opfsDeleteDownload(downloadId: string): Promise<void> {
  if (!(await isOpfsAvailable())) return;
  try {
    const vaultDir = await getOpfsVaultDir();
    await vaultDir.removeEntry(sanitizeOpfsSegment(downloadId), { recursive: true });
  } catch {
    // Directory may not exist yet — safe to ignore
  }
}

export async function opfsClearAll(): Promise<void> {
  if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') {
    return;
  }
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(OPFS_VAULT_ROOT_DIR, { recursive: true });
    opfsRootPromise = null;
    opfsSupportedCache = null;
  } catch {
    // Ignore missing directory
  }
}

/**
 * Reset cached OPFS probe state (used in tests).
 */
export function resetOpfsProbeCache(): void {
  opfsSupportedCache = null;
  opfsRootPromise = null;
}
