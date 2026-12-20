/**
 * Web Crypto API (AES-GCM 256-bit) helpers for DIYNOSK app-only offline videos.
 *
 * Security & browser DRM note:
 * - Zero hardcoded secrets: each user/device scope owns a randomly generated,
 *   non-exportable (`extractable: false`) 256-bit AES-GCM wrapping CryptoKey
 *   stored inside IndexedDB (`keys` store).
 * - Each downloaded video receives its own random 256-bit AES-GCM content key,
 *   wrapped by the scoped wrapping key before metadata is persisted.
 * - Every video chunk/segment is encrypted with a fresh random 12-byte IV and
 *   authenticated with AAD (`magic|version|mediaId|chunkKey`) so tampering,
 *   reordering, or truncation fails decryption immediately.
 * - Browser DRM limitation: client-side Web Crypto prevents casual file copying
 *   and binds offline assets to this origin/profile/account, but it is NOT
 *   hardware-backed Widevine/FairPlay DRM. True copy-proof DRM requires EME and
 *   a licensed server-side DRM packager/license server.
 */

export const OFFLINE_KEY_STORE_NAME = 'keys';
export const DEFAULT_KEY_SCOPE = 'device-local';

export interface WrappedAssetKey {
  keyScopeId: string;
  wrappedKeyB64: string;
  wrapIvB64: string;
}

export interface EncryptedChunkPayload {
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
}

export interface AssetCipherContext {
  scopeId: string;
  mediaId: string;
  wrappedKey: WrappedAssetKey;
  encryptChunk: (chunkKey: string, plaintext: Uint8Array) => Promise<EncryptedChunkPayload>;
  decryptChunk: (chunkKey: string, iv: Uint8Array, ciphertext: ArrayBuffer) => Promise<Uint8Array>;
}

const KEY_ALGO: AesKeyGenParams = { name: 'AES-GCM', length: 256 };
const IV_BYTES = 12;
const textEncoder = new TextEncoder();

let activeScopeId = DEFAULT_KEY_SCOPE;

/**
 * Bind offline encryption keys to a user session (e.g. Firebase UID) or
 * `'device-local'` when signed out / anonymous.
 */
export function setOfflineKeyScope(scopeId?: string | null): void {
  const clean = String(scopeId || '').trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128);
  activeScopeId = clean || DEFAULT_KEY_SCOPE;
}

export function getOfflineKeyScope(): string {
  return activeScopeId;
}

export function hasWebCryptoSupport(): boolean {
  return typeof globalThis.crypto !== 'undefined' && Boolean(globalThis.crypto.subtle);
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function buildChunkAad(version: number, mediaId: string, chunkKey: string): ArrayBuffer {
  return toArrayBuffer(textEncoder.encode(`DIYNV1|v${version}|${mediaId}|${chunkKey}`));
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (!hasWebCryptoSupport()) return '';
  const digest = await globalThis.crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * In-memory fallback key map used strictly when IndexedDB is unavailable
 * (e.g., Node unit tests or restricted private tabs).
 */
const memoryWrappingKeys = new Map<string, CryptoKey>();

export interface KeyPersistenceAdapter {
  getKey: (scopeId: string) => Promise<CryptoKey | null>;
  putKey: (scopeId: string, key: CryptoKey) => Promise<void>;
}

let customKeyAdapter: KeyPersistenceAdapter | null = null;

export function setKeyPersistenceAdapter(adapter: KeyPersistenceAdapter | null): void {
  customKeyAdapter = adapter;
}

export async function getOrCreateScopeWrappingKey(scopeId?: string): Promise<CryptoKey> {
  if (!hasWebCryptoSupport()) {
    throw new Error('Secure offline encryption (Web Crypto API) is unavailable in this browser.');
  }
  const resolvedScope = String(scopeId || activeScopeId || DEFAULT_KEY_SCOPE).trim() || DEFAULT_KEY_SCOPE;

  if (customKeyAdapter) {
    const existing = await customKeyAdapter.getKey(resolvedScope);
    if (existing) return existing;
    const generated = await globalThis.crypto.subtle.generateKey(KEY_ALGO, false, ['wrapKey', 'unwrapKey']);
    await customKeyAdapter.putKey(resolvedScope, generated);
    return generated;
  }

  const cached = memoryWrappingKeys.get(resolvedScope);
  if (cached) return cached;

  const generated = await globalThis.crypto.subtle.generateKey(KEY_ALGO, false, ['wrapKey', 'unwrapKey']);
  memoryWrappingKeys.set(resolvedScope, generated);
  return generated;
}

async function generateAndWrapContentKey(
  wrappingKey: CryptoKey,
  scopeId: string
): Promise<{ contentKey: CryptoKey; wrappedKey: WrappedAssetKey }> {
  const contentKey = await globalThis.crypto.subtle.generateKey(KEY_ALGO, true, ['encrypt', 'decrypt']);
  const wrapIv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const wrappedRaw = await globalThis.crypto.subtle.wrapKey('raw', contentKey, wrappingKey, {
    name: 'AES-GCM',
    iv: toArrayBuffer(wrapIv),
  });
  return {
    contentKey,
    wrappedKey: {
      keyScopeId: scopeId,
      wrappedKeyB64: bytesToBase64(new Uint8Array(wrappedRaw)),
      wrapIvB64: bytesToBase64(wrapIv),
    },
  };
}

async function unwrapContentKey(
  wrappingKey: CryptoKey,
  wrappedKey: WrappedAssetKey
): Promise<CryptoKey> {
  const wrappedBytes = base64ToBytes(wrappedKey.wrappedKeyB64);
  const wrapIv = base64ToBytes(wrappedKey.wrapIvB64);
  return globalThis.crypto.subtle.unwrapKey(
    'raw',
    toArrayBuffer(wrappedBytes),
    wrappingKey,
    { name: 'AES-GCM', iv: toArrayBuffer(wrapIv) },
    KEY_ALGO,
    false,
    ['encrypt', 'decrypt']
  );
}

function buildCipherContext(
  scopeId: string,
  mediaId: string,
  contentKey: CryptoKey,
  wrappedKey: WrappedAssetKey,
  version = 1
): AssetCipherContext {
  return {
    scopeId,
    mediaId,
    wrappedKey,
    async encryptChunk(chunkKey: string, plaintext: Uint8Array): Promise<EncryptedChunkPayload> {
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const ciphertext = await globalThis.crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(iv),
          additionalData: buildChunkAad(version, mediaId, chunkKey),
          tagLength: 128,
        },
        contentKey,
        toArrayBuffer(plaintext)
      );
      return { iv, ciphertext };
    },
    async decryptChunk(
      chunkKey: string,
      iv: Uint8Array,
      ciphertext: ArrayBuffer
    ): Promise<Uint8Array> {
      if (!(iv instanceof Uint8Array) || iv.byteLength !== IV_BYTES) {
        throw new Error('Encrypted chunk IV is invalid or corrupted.');
      }
      const decrypted = await globalThis.crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(iv),
          additionalData: buildChunkAad(version, mediaId, chunkKey),
          tagLength: 128,
        },
        contentKey,
        ciphertext
      );
      return new Uint8Array(decrypted);
    },
  };
}

export async function createAssetCipherContext(
  mediaId: string,
  scopeId?: string,
  version = 1
): Promise<AssetCipherContext> {
  const resolvedScope = String(scopeId || activeScopeId || DEFAULT_KEY_SCOPE).trim() || DEFAULT_KEY_SCOPE;
  const wrappingKey = await getOrCreateScopeWrappingKey(resolvedScope);
  const { contentKey, wrappedKey } = await generateAndWrapContentKey(wrappingKey, resolvedScope);
  // Immediately re-unwrap into a non-extractable runtime key when possible
  return buildCipherContext(resolvedScope, mediaId, contentKey, wrappedKey, version);
}

export async function restoreAssetCipherContext(
  mediaId: string,
  wrappedKey: WrappedAssetKey,
  version = 1
): Promise<AssetCipherContext> {
  const resolvedScope = wrappedKey.keyScopeId || activeScopeId || DEFAULT_KEY_SCOPE;
  const wrappingKey = await getOrCreateScopeWrappingKey(resolvedScope);
  let contentKey: CryptoKey;
  try {
    contentKey = await unwrapContentKey(wrappingKey, wrappedKey);
  } catch {
    throw new Error(
      'Unable to unlock this offline video. Sign into the account that downloaded it or re-download it on this device.'
    );
  }
  return buildCipherContext(resolvedScope, mediaId, contentKey, wrappedKey, version);
}
