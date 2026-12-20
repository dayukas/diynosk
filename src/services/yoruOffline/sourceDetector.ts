/**
 * Strict source and container format detector for YORU-ENC downloads.
 *
 * Rules:
 * - Never treat `blob:` URLs as original downloadable sources.
 * - Never trust HTTP 200 alone: reject HTML/JSON error pages disguised as video.
 * - Detect real format (`mp4`, `webm`, `hls`, `dash`) from headers, opening bytes, and URL.
 * - Detect DRM (`#EXT-X-KEY` with SAMPLE-AES/FairPlay/Widevine or `<ContentProtection>`)
 *   and fail clearly instead of downloading unusable ciphertext.
 */

import type { YoruStreamFormat } from './types';

export interface DetectedSourceInfo {
  format: YoruStreamFormat;
  mimeType: string;
  contentLength: number;
  supportsRange: boolean;
  isDrmProtected: boolean;
  drmReason?: string;
}

const textDecoder = new TextDecoder('utf-8', { fatal: false });

export function isBlobUrl(rawUrl: string): boolean {
  return String(rawUrl || '').trim().toLowerCase().startsWith('blob:');
}

export function isAllowedSourceUrl(rawUrl: string): boolean {
  const clean = String(rawUrl || '').trim();
  if (!clean || isBlobUrl(clean)) return false;
  if (clean.startsWith('/api/media/proxy')) return true;
  try {
    const parsed = new URL(clean);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function looksLikeHtmlOrJsonPayload(bytes: Uint8Array, contentType?: string | null): boolean {
  const ct = String(contentType || '').toLowerCase();
  if (
    ct.includes('text/html') ||
    ct.includes('application/xhtml') ||
    ct.includes('application/json') ||
    ct.includes('text/plain') && !ct.includes('mpegurl')
  ) {
    // Allow text/plain only if the payload actually starts with #EXTM3U or <MPD
    const sample = textDecoder.decode(bytes.subarray(0, 512)).trimStart();
    if (sample.startsWith('#EXTM3U') || /<MPD[\s>]/i.test(sample)) {
      return false;
    }
    return true;
  }

  const head = textDecoder.decode(bytes.subarray(0, 512)).trimStart();
  if (!head) return false;
  if (head.startsWith('#EXTM3U') || /<MPD[\s>]/i.test(head)) return false;
  const lower = head.toLowerCase();
  if (
    lower.startsWith('<!doctype html') ||
    lower.startsWith('<html') ||
    lower.startsWith('<head') ||
    lower.startsWith('<body') ||
    lower.startsWith('<script') ||
    lower.startsWith('<error') ||
    (lower.startsWith('{') && (lower.includes('"error"') || lower.includes('"message"') || lower.includes('"status"')))
  ) {
    return true;
  }
  return false;
}

export function hasMp4Magic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const box = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  return box === 'ftyp' || box === 'styp' || box === 'moov' || box === 'moof' || box === 'free' || box === 'mdat';
}

export function hasWebmMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
}

export function hasMpegTsMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 189) {
    return bytes.byteLength >= 4 && bytes[0] === 0x47;
  }
  return bytes[0] === 0x47 && bytes[188] === 0x47;
}

export function parseFormatFromUrl(rawUrl: string): YoruStreamFormat | null {
  const clean = String(rawUrl || '').trim();
  if (!clean) return null;
  if (/\.m3u8(\?|#|$)/i.test(clean)) return 'hls';
  if (/\.mpd(\?|#|$)/i.test(clean)) return 'dash';
  if (/\.webm(\?|#|$)/i.test(clean)) return 'webm';
  if (/\.mp4(\?|#|$)/i.test(clean)) return 'mp4';

  const qIdx = clean.indexOf('?');
  if (qIdx >= 0) {
    try {
      const qs = new URLSearchParams(clean.slice(qIdx + 1));
      const fmt = (qs.get('fmt') || '').toLowerCase();
      if (fmt === 'hls') return 'hls';
      if (fmt === 'dash' || fmt === 'mpd') return 'dash';
      if (fmt === 'webm') return 'webm';
      if (fmt === 'mp4') return 'mp4';
      const inner = qs.get('url');
      if (inner) return parseFormatFromUrl(inner);
    } catch {
      // ignore query parse errors
    }
  }
  return null;
}

export function detectHlsDrm(manifestText: string): { protected: boolean; reason?: string } {
  const lines = manifestText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('#EXT-X-KEY:')) continue;
    if (/METHOD=NONE/i.test(trimmed)) continue;
    if (/METHOD=SAMPLE-AES|METHOD=SAMPLE-AES-CTR|KEYFORMAT=.*(widevine|fairplay|playready|com\.apple\.streamingkeydelivery)/i.test(trimmed)) {
      return {
        protected: true,
        reason: 'This HLS stream is DRM-protected and cannot be downloaded offline.',
      };
    }
    if (/METHOD=AES-128/i.test(trimmed)) {
      return {
        protected: true,
        reason: 'This HLS stream uses external key encryption (#EXT-X-KEY) that is not supported for offline export.',
      };
    }
  }
  return { protected: false };
}

export function detectDashDrm(mpdText: string): { protected: boolean; reason?: string } {
  if (/<ContentProtection[\s>]/i.test(mpdText)) {
    return {
      protected: true,
      reason: 'This DASH stream is DRM-protected (<ContentProtection>) and cannot be downloaded offline.',
    };
  }
  return { protected: false };
}

export function parseContentRangeTotal(header: string | null): number {
  if (!header) return 0;
  const m = String(header).match(/bytes\s+(?:\d+-\d+|\*)\/(\d+|\*)/i);
  if (!m || m[1] === '*') return 0;
  const total = Number(m[1]);
  return Number.isFinite(total) && total > 0 ? total : 0;
}

export function detectSourceFromResponse(params: {
  url: string;
  contentType?: string | null;
  contentLength?: number;
  acceptRanges?: string | null;
  contentRange?: string | null;
  headBytes: Uint8Array;
}): DetectedSourceInfo {
  const { url, contentType, headBytes } = params;
  const ct = String(contentType || '').toLowerCase();
  const contentLength =
    parseContentRangeTotal(params.contentRange || null) ||
    Math.max(0, Number(params.contentLength) || 0);
  const supportsRange =
    Boolean(params.contentRange) ||
    String(params.acceptRanges || '').toLowerCase().includes('bytes');

  if (isBlobUrl(url)) {
    throw new Error('Cannot download a temporary blob: URL. Resolve the original video source first.');
  }
  if (headBytes.byteLength === 0) {
    throw new Error('Source returned an empty response (0 bytes).');
  }
  if (looksLikeHtmlOrJsonPayload(headBytes, contentType)) {
    throw new Error('Source returned an HTML/JSON error page instead of a valid video stream.');
  }

  const headText = textDecoder.decode(headBytes.subarray(0, 4096)).trimStart();

  // Manifest checks first (reliable even if disguised behind wrong Content-Type)
  if (headText.startsWith('#EXTM3U') || ct.includes('mpegurl') || parseFormatFromUrl(url) === 'hls') {
    if (!headText.startsWith('#EXTM3U')) {
      throw new Error('Source claimed to be HLS, but the playlist did not start with #EXTM3U.');
    }
    const drm = detectHlsDrm(headText);
    return {
      format: 'hls',
      mimeType: 'application/vnd.apple.mpegurl',
      contentLength: 0,
      supportsRange: false,
      isDrmProtected: drm.protected,
      drmReason: drm.reason,
    };
  }

  if (/<MPD[\s>]/i.test(headText) || ct.includes('dash+xml') || parseFormatFromUrl(url) === 'dash') {
    if (!/<MPD[\s>]/i.test(headText)) {
      throw new Error('Source claimed to be DASH, but did not contain a valid <MPD> manifest.');
    }
    const drm = detectDashDrm(headText);
    return {
      format: 'dash',
      mimeType: 'application/dash+xml',
      contentLength: 0,
      supportsRange: false,
      isDrmProtected: drm.protected,
      drmReason: drm.reason,
    };
  }

  if (hasWebmMagic(headBytes) || ct.includes('video/webm') || parseFormatFromUrl(url) === 'webm') {
    if (!hasWebmMagic(headBytes)) {
      throw new Error('WebM header magic bytes are missing or corrupted.');
    }
    return {
      format: 'webm',
      mimeType: 'video/webm',
      contentLength,
      supportsRange,
      isDrmProtected: false,
    };
  }

  if (hasMp4Magic(headBytes) || ct.includes('video/mp4') || parseFormatFromUrl(url) === 'mp4') {
    if (!hasMp4Magic(headBytes)) {
      throw new Error('MP4 header signature is missing or corrupted.');
    }
    return {
      format: 'mp4',
      mimeType: 'video/mp4',
      contentLength,
      supportsRange,
      isDrmProtected: false,
    };
  }

  throw new Error('Unsupported or unrecognized video format. Only MP4, WebM, HLS, and non-DRM DASH are supported.');
}
