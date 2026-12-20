/**
 * YORU-ENC Encrypted Offline Engine
 *
 * Modular architecture:
 * - types: 8-state queue machine, virtual routes, container & metadata types
 * - crypto: AES-256-GCM non-exportable master key, wrapped DEKs, per-chunk IVs & SHA-256
 * - container: Binary `.yoru` container (`YORUENC1`) packer & parser
 * - storage: Dedicated IndexedDB (`yoru-offline-db-v1`) + OPFS chunk backend
 * - sourceDetector: MP4/WebM/HLS/DASH detector with DRM & fake-200 rejection
 * - parsers: Pure TS HLS & DASH manifest parsers and local route rewriters
 * - rangeServer: HTTP 206 Range-decrypting virtual server for Service Worker
 * - downloadManager: Bounded-concurrency resumable queue + 5-point verification gate
 * - playerAdapter: Native 206 / HLS.js / MSE DASH offline playback adapter
 */

export * from './types';
export * from './crypto';
export * from './container';
export * from './storage';
export * from './sourceDetector';
export * from './parsers';
export * from './rangeServer';
export * from './downloadManager';
export * from './playerAdapter';
export * from './useYoruDownloads';
