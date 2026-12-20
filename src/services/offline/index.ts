/**
 * Modular encrypted offline video vault for DIYNOSK.
 *
 * Modules:
 * - crypto: Web Crypto AES-GCM 256-bit key scoping, wrapping, per-chunk IVs & AAD
 * - container: Custom `.diynosk` binary container (DIYNV1\0\0) packer & streaming unpacker
 * - mediaValidation: HTTP Range, Content-Type, magic-byte & HLS integrity validators
 * - indexedDbStore: Strict IndexedDB vault (zero silent write failures, quota reporting)
 * - opfsStore: OPFS encrypted chunk storage backend with graceful IndexedDB fallback
 * - playerResource: Decrypted playback controller (HLS loader, chunked MediaSource, Blob URL)
 */

export * from './crypto';
export * from './container';
export * from './mediaValidation';
export * from './opfsStore';
export * from './indexedDbStore';
export * from './playerResource';
export * from './mirrorProbe';
