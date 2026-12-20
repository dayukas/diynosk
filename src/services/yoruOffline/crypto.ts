/**
 * Web Crypto API AES-256-GCM encryption layer for YORU-ENC.
 *
 * Security model:
 * - No hardcoded keys or secrets anywhere in source code or LocalStorage.
 * - Each installation/scope creates a non-exportable (`extractable: false`)
 *   AES-256-GCM master wrapping CryptoKey persisted in IndexedDB (`master_keys`).
 * - Every offline video gets its own random 256-bit Data Encryption Key (DEK),
 *   wrapped by the master key before metadata is saved.
 * - Every encrypted chunk uses a fresh cryptographically random 12-byte IV and
 *   authenticated Additional Data (AAD = `YORU-ENC|v1|<videoId>|<chunkKey>`).
 * - Plaintext SHA-256 hashes are stored alongside each chunk so tampering,
 *   bit-rot, or chunk swapping fails immediately during verification or playback.
 *
 * Browser limitation:
 * - Client-side Web Crypto prevents external players from reading encrypted
 *   files and binds playback to this origin/profile, but it is not hardware DRM
 *   (Widevine/FairPlay). Clearing site data or switching browsers removes the
 *   non-exportable master key and renders encrypted files unplayable.
 */

import {
  YORU_CONTAINER_MAGIC,
  YORU_CONTAINER_VERSION,
  YORU_DEFAULT_KEY_SCOPE,
  type YoruWrappedKey,
} from './types';

export interface YoruEncryptedChunk {
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
  sha256: string;
  plainBytes: number;
  cipherBytes: number;
}

export interface YoruCipherContext {
  scopeId: string;
  videoId: string;
  wrappedKey: YoruWrappedKey;
  encryptChunk: (chunkKey: string, plaintext: Uint8Array) => Promise<YoruEncryptedChunk>;
  decryptChunk: (
    chunkKey: string,
    iv: Uint8Array,
    ciphertext: ArrayBuffer,
    expectedSha256?: string
  ) => Promise<Uint8Array>;
}

export interface YoruKeyStoreAdapter {
  getMasterKey: (scopeId: string) => Promise<CryptoKey | null>;
  putMasterKey: (scopeId: string, key: CryptoKey) => Promise<void>;
}

const AES_GCM_256: AesKeyGenParams = { name: 'AES-GCM', length: 256 };
const IV_LENGTH = 12;
const encoder = new TextEncoder();

let activeScopeId = YORU_DEFAULT_KEY_SCOPE;
let keyStoreAdapter: YoruKeyStoreAdapter | null = null;
const memoryFallbackKeys = new Map<string, CryptoKey>();

export function setYoruKeyScope(scopeId?: string | null): void {
  const clean = String(scopeId || '').trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128);
  activeScopeId = clean || YORU_DEFAULT_KEY_SCOPE;
}

export function getYoruKeyScope(): string {
  return activeScopeId;
}

export function setYoruKeyStoreAdapter(adapter: YoruKeyStoreAdapter | null): void {
  keyStoreAdapter = adapter;
}

export function clearYoruMemoryKeyCache(): void {
  memoryFallbackKeys.clear();
}

export function hasYoruWebCrypto(): boolean {
  return typeof globalThis.crypto !== 'undefined' && Boolean(globalThis.crypto.subtle);
}

export function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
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

export function yoruBytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

export function yoruBase64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function yoruSha256Hex(bytes: Uint8Array): Promise<string> {
  if (!hasYoruWebCrypto()) {
    throw new Error('Web Crypto API is unavailable for SHA-256 verification.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', toExactArrayBuffer(bytes));
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function buildAad(videoId: string, chunkKey: string, version = YORU_CONTAINER_VERSION): ArrayBuffer {
  return toExactArrayBuffer(encoder.encode(`${YORU_CONTAINER_MAGIC}|v${version}|${videoId}|${chunkKey}`));
}

export async function getOrCreateYoruMasterKey(scopeId?: string): Promise<CryptoKey> {
  if (!hasYoruWebCrypto()) {
    throw new Error('Web Crypto API is unavailable in this browser.');
  }
  const resolved = String(scopeId || activeScopeId || YORU_DEFAULT_KEY_SCOPE).trim() || YORU_DEFAULT_KEY_SCOPE;

  if (keyStoreAdapter) {
    const existing = await keyStoreAdapter.getMasterKey(resolved);
    if (existing) return existing;
    // Always generate a non-exportable master key (`extractable: false`)
    const generated = await globalThis.crypto.subtle.generateKey(
      AES_GCM_256,
      false,
      ['wrapKey', 'unwrapKey']
    );
    await keyStoreAdapter.putMasterKey(resolved, generated);
    return generated;
  }

  const cached = memoryFallbackKeys.get(resolved);
  if (cached) return cached;
  const generated = await globalThis.crypto.subtle.generateKey(
    AES_GCM_256,
    false,
    ['wrapKey', 'unwrapKey']
  );
  memoryFallbackKeys.set(resolved, generated);
  return generated;
}

function createContext(
  scopeId: string,
  videoId: string,
  dek: CryptoKey,
  wrappedKey: YoruWrappedKey,
  version = YORU_CONTAINER_VERSION
): YoruCipherContext {
  return {
    scopeId,
    videoId,
    wrappedKey,
    async encryptChunk(chunkKey: string, plaintext: Uint8Array): Promise<YoruEncryptedChunk> {
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH));
      const sha256 = await yoruSha256Hex(plaintext);
      const ciphertext = await globalThis.crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: toExactArrayBuffer(iv),
          additionalData: buildAad(videoId, chunkKey, version),
          tagLength: 128,
        },
        dek,
        toExactArrayBuffer(plaintext)
      );
      return {
        iv,
        ciphertext,
        sha256,
        plainBytes: plaintext.byteLength,
        cipherBytes: ciphertext.byteLength,
      };
    },
    async decryptChunk(
      chunkKey: string,
      iv: Uint8Array,
      ciphertext: ArrayBuffer,
      expectedSha256?: string
    ): Promise<Uint8Array> {
      if (!(iv instanceof Uint8Array) || iv.byteLength !== IV_LENGTH) {
        throw new Error('Encrypted chunk IV is missing or invalid.');
      }
      if (!ciphertext || ciphertext.byteLength < 16) {
        throw new Error('Encrypted chunk payload is truncated or corrupted.');
      }
      let decryptedBuffer: ArrayBuffer;
      try {
        decryptedBuffer = await globalThis.crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: toExactArrayBuffer(iv),
            additionalData: buildAad(videoId, chunkKey, version),
            tagLength: 128,
          },
          dek,
          ciphertext
        );
      } catch {
        throw new Error('Chunk authentication failed: data may be corrupted or tampered with.');
      }
      const plaintext = new Uint8Array(decryptedBuffer);
      if (expectedSha256) {
        const actualHash = await yoruSha256Hex(plaintext);
        if (actualHash !== expectedSha256) {
          throw new Error('Chunk integrity hash mismatch: data was modified.');
        }
      }
      return plaintext;
    },
  };
}

/**
 * Generates a fresh per-video 256-bit DEK, wraps it using the non-exportable
 * installation master key, and returns a non-extractable runtime cipher context.
 */
export async function createYoruCipherContext(
  videoId: string,
  scopeId?: string,
  version = YORU_CONTAINER_VERSION
): Promise<YoruCipherContext> {
  const resolvedScope = String(scopeId || activeScopeId || YORU_DEFAULT_KEY_SCOPE).trim() || YORU_DEFAULT_KEY_SCOPE;
  const masterKey = await getOrCreateYoruMasterKey(resolvedScope);

  // Temporary extractable DEK strictly to wrap it with the non-exportable master key
  const tempDek = await globalThis.crypto.subtle.generateKey(AES_GCM_256, true, ['encrypt', 'decrypt']);
  const wrapIv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const wrappedRaw = await globalThis.crypto.subtle.wrapKey('raw', tempDek, masterKey, {
    name: 'AES-GCM',
    iv: toExactArrayBuffer(wrapIv),
  });
  const wrappedKey: YoruWrappedKey = {
    keyScopeId: resolvedScope,
    wrappedKeyB64: yoruBytesToBase64(new Uint8Array(wrappedRaw)),
    wrapIvB64: yoruBytesToBase64(wrapIv),
    algorithm: 'AES-GCM',
    length: 256,
  };

  // Immediately unwrap into a non-extractable runtime CryptoKey
  const runtimeDek = await globalThis.crypto.subtle.unwrapKey(
    'raw',
    wrappedRaw,
    masterKey,
    { name: 'AES-GCM', iv: toExactArrayBuffer(wrapIv) },
    AES_GCM_256,
    false,
    ['encrypt', 'decrypt']
  );

  return createContext(resolvedScope, videoId, runtimeDek, wrappedKey, version);
}

export async function restoreYoruCipherContext(
  videoId: string,
  wrappedKey: YoruWrappedKey,
  version = YORU_CONTAINER_VERSION
): Promise<YoruCipherContext> {
  const resolvedScope = wrappedKey.keyScopeId || activeScopeId || YORU_DEFAULT_KEY_SCOPE;
  const masterKey = await getOrCreateYoruMasterKey(resolvedScope);
  const wrappedBytes = yoruBase64ToBytes(wrappedKey.wrappedKeyB64);
  const wrapIv = yoruBase64ToBytes(wrappedKey.wrapIvB64);

  let runtimeDek: CryptoKey;
  try {
    runtimeDek = await globalThis.crypto.subtle.unwrapKey(
      'raw',
      toExactArrayBuffer(wrappedBytes),
      masterKey,
      { name: 'AES-GCM', iv: toExactArrayBuffer(wrapIv) },
      AES_GCM_256,
      false,
      ['encrypt', 'decrypt']
    );
  } catch {
    throw new Error(
      'Unable to unlock YORU-ENC key. Clearing browser data or switching profiles removes the installation master key.'
    );
  }

  return createContext(resolvedScope, videoId, runtimeDek, wrappedKey, version);
}
