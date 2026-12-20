/**
 * Strict media payload validation helpers for offline downloads.
 * Catches common silent-failure modes before bytes are ever marked complete:
 * - Expired signed URLs returning 200 OK HTML/JSON error pages
 * - Zero-byte or truncated streams / HLS segments
 * - HTTP 206 partial-range responses that ignore the requested byte offset
 */

const textDecoder = new TextDecoder('utf-8');

export interface ParsedContentRange {
  start: number;
  end: number;
  total: number | null;
}

export function parseContentRangeHeader(header: string | null): ParsedContentRange | null {
  if (!header) return null;
  const m = String(header)
    .trim()
    .match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = m[3] === '*' ? null : Number(m[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  if (total !== null && (!Number.isFinite(total) || total <= 0)) return null;
  return { start, end, total };
}

export function isDisallowedResponseContentType(contentType: string | null): boolean {
  const ct = String(contentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!ct) return false;
  return (
    ct.includes('text/html') ||
    ct.includes('application/xhtml+xml') ||
    ct.includes('application/json') ||
    ct.includes('text/xml') ||
    ct.includes('application/xml')
  );
}

export function looksLikeTextErrorPage(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) return false;
  const headLen = Math.min(bytes.byteLength, 256);
  const head = textDecoder.decode(bytes.subarray(0, headLen)).trimStart().toLowerCase();
  if (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    head.startsWith('<script') ||
    head.startsWith('<?xml') ||
    head.startsWith('<error')
  ) {
    return true;
  }
  if ((head.startsWith('{') || head.startsWith('[')) && /"(error|message|status|code|detail)"\s*:/i.test(head)) {
    return true;
  }
  return false;
}

export function hasMp4BoxSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const tag = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  return (
    tag === 'ftyp' ||
    tag === 'styp' ||
    tag === 'moov' ||
    tag === 'moof' ||
    tag === 'mdat' ||
    tag === 'free' ||
    tag === 'wide' ||
    tag === 'skip'
  );
}

export function isFragmentedMp4Header(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  if (String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]) === 'styp') return true;
  const scanLimit = Math.min(bytes.byteLength - 4, 8192);
  for (let i = 0; i <= scanLimit; i++) {
    if (
      bytes[i] === 0x6d && // m
      bytes[i + 1] === 0x76 && // v
      bytes[i + 2] === 0x65 && // e
      bytes[i + 3] === 0x78 // x
    ) {
      return true;
    }
  }
  return false;
}

export function hasWebmEbmlSignature(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  );
}

export function hasMpegTsSync(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 188) {
    return bytes.byteLength >= 4 && bytes[0] === 0x47;
  }
  const limit = Math.min(bytes.byteLength - 377, 2048);
  if (limit >= 0) {
    for (let i = 0; i <= limit; i++) {
      if (bytes[i] === 0x47 && bytes[i + 188] === 0x47 && bytes[i + 376] === 0x47) {
        return true;
      }
    }
  }
  return bytes[0] === 0x47 && (bytes.byteLength < 189 || bytes[188] === 0x47);
}

export function hasAacAdtsSync(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  // ID3 tag sometimes precedes AAC segments
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  return bytes[0] === 0xff && (bytes[1] & 0xf0) === 0xf0;
}

export function normalizeVideoMimeType(rawContentType: string | null, firstChunk?: Uint8Array): string {
  const ct = String(rawContentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (firstChunk && hasWebmEbmlSignature(firstChunk)) return 'video/webm';
  if (firstChunk && hasMp4BoxSignature(firstChunk)) return 'video/mp4';
  if (ct.startsWith('video/')) return ct;
  if (ct === 'application/mp4') return 'video/mp4';
  return 'video/mp4';
}

export function validateProgressiveVideoStart(
  bytes: Uint8Array,
  contentType: string | null
): { ok: boolean; mimeType: string; reason?: string } {
  if (bytes.byteLength === 0) {
    return { ok: false, mimeType: 'video/mp4', reason: 'Server returned an empty video response (0 bytes).' };
  }
  if (isDisallowedResponseContentType(contentType)) {
    return {
      ok: false,
      mimeType: 'video/mp4',
      reason: `Server returned "${contentType}" instead of a video file (link may be expired or blocked).`,
    };
  }
  if (looksLikeTextErrorPage(bytes)) {
    return {
      ok: false,
      mimeType: 'video/mp4',
      reason: 'Server returned an error page instead of playable video bytes.',
    };
  }
  if (bytes.byteLength >= 8) {
    const validContainer =
      hasMp4BoxSignature(bytes) || hasWebmEbmlSignature(bytes) || hasMpegTsSync(bytes);
    if (!validContainer) {
      return {
        ok: false,
        mimeType: 'video/mp4',
        reason: 'Downloaded file header is not a valid MP4/WebM video stream.',
      };
    }
  }
  return { ok: true, mimeType: normalizeVideoMimeType(contentType, bytes) };
}

export function validateHlsSegmentPayload(
  bytes: Uint8Array,
  contentType: string | null,
  isInitSegment = false
): { ok: boolean; reason?: string } {
  if (bytes.byteLength < 16) {
    return { ok: false, reason: 'HLS segment was empty or truncated.' };
  }
  if (isDisallowedResponseContentType(contentType) || looksLikeTextErrorPage(bytes)) {
    return { ok: false, reason: 'Server returned an HTML/JSON error instead of a video segment.' };
  }
  if (isInitSegment) {
    if (!hasMp4BoxSignature(bytes) && !hasWebmEbmlSignature(bytes)) {
      return { ok: false, reason: 'HLS init segment had an unrecognized container header.' };
    }
    return { ok: true };
  }
  const ok =
    hasMpegTsSync(bytes) ||
    hasMp4BoxSignature(bytes) ||
    hasWebmEbmlSignature(bytes) ||
    hasAacAdtsSync(bytes);
  if (!ok) {
    // Allow AES-128 encrypted HLS segments if binary content-type is legitimate
    const ct = String(contentType || '').toLowerCase();
    if (ct.startsWith('video/') || ct.startsWith('audio/') || ct.includes('octet-stream')) {
      return { ok: true };
    }
    return { ok: false, reason: 'HLS segment payload was not valid video/audio data.' };
  }
  return { ok: true };
}

export function validateHlsManifestPayload(text: string): { ok: boolean; reason?: string } {
  const trimmed = String(text || '').trimStart();
  if (!trimmed) {
    return { ok: false, reason: 'HLS playlist was empty.' };
  }
  if (!trimmed.startsWith('#EXTM3U')) {
    return { ok: false, reason: 'Server returned an invalid HLS playlist (link may have expired).' };
  }
  return { ok: true };
}
