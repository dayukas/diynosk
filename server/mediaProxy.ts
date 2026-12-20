const ALLOWED_MEDIA_CONTENT_PREFIXES = [
  'video/',
  'audio/',
  'application/mp4',
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'application/mpegurl',
  'application/octet-stream',
  'binary/octet-stream',
  'text/plain',
];

const MAX_HLS_MANIFEST_BYTES = 5 * 1024 * 1024;
const MAX_DISGUISED_SEGMENT_BYTES = 16 * 1024 * 1024;

async function readBodyWithByteLimit(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const clHeader = response.headers.get('content-length');
  if (clHeader) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

export type MediaRefererPreset =
  | ''
  | 'vidrock'
  | 'vidvault'
  | 'zokoanime'
  | 'mp4upload'
  | 'uqload'
  | 'lulustream'
  | 'mixdrop'
  | 'megamax'
  | 'videa'
  | 'ok'
  | 'mail'
  | 'myseed'
  | 'aflaam'
  | 'vidmoly'
  | 'sendvid';

const REFERER_PRESETS: Record<Exclude<MediaRefererPreset, ''>, { referer: string; origin: string }> = {
  vidrock: { referer: 'https://vidrock.net/', origin: 'https://vidrock.net' },
  vidvault: { referer: 'https://vidvault.to/', origin: 'https://vidvault.to' },
  zokoanime: { referer: 'https://zokoanime.video/', origin: 'https://zokoanime.video' },
  mp4upload: { referer: 'https://www.mp4upload.com/', origin: 'https://www.mp4upload.com' },
  uqload: { referer: 'https://uqload.cx/', origin: 'https://uqload.cx' },
  lulustream: { referer: 'https://luplaylu.com/', origin: 'https://luplaylu.com' },
  mixdrop: { referer: 'https://mxdrop.click/', origin: 'https://mxdrop.click' },
  megamax: { referer: 'https://megamax.me/', origin: 'https://megamax.me' },
  videa: { referer: 'https://videa.hu/', origin: 'https://videa.hu' },
  ok: { referer: 'https://ok.ru/', origin: 'https://ok.ru' },
  mail: { referer: 'https://my.mail.ru/', origin: 'https://my.mail.ru' },
  myseed: { referer: 'https://d.myseed.tv/', origin: 'https://d.myseed.tv' },
  aflaam: { referer: 'https://aflaam.com/', origin: 'https://aflaam.com' },
  vidmoly: { referer: 'https://vidmoly.net/', origin: 'https://vidmoly.net' },
  sendvid: { referer: 'https://sendvid.com/', origin: 'https://sendvid.com' },
};

export function normalizeRefererPreset(raw: string | null | undefined): MediaRefererPreset {
  const key = String(raw || '')
    .trim()
    .toLowerCase();
  if (key && Object.prototype.hasOwnProperty.call(REFERER_PRESETS, key)) {
    return key as MediaRefererPreset;
  }
  return '';
}

const HOST_TO_REFERER_PRESET: Array<{ pattern: RegExp; preset: Exclude<MediaRefererPreset, ''> }> = [
  { pattern: /(^|\.)vidrock\.(net|to|pro|cc)$/i, preset: 'vidrock' },
  { pattern: /(^|\.)vidvault\.(to|net|cc)$/i, preset: 'vidvault' },
  { pattern: /(^|\.)zokoanime\.(video|to|cc)$/i, preset: 'zokoanime' },
  { pattern: /(^|\.)mp4upload\.com$/i, preset: 'mp4upload' },
  { pattern: /(^|\.)uqload\.(cx|to|co|io|net|ws)$/i, preset: 'uqload' },
  { pattern: /(^|\.)luplaylu\.com$|(^|\.)lulustream\.(com|to)$/i, preset: 'lulustream' },
  { pattern: /(^|\.)mxdrop\.(click|to)$|(^|\.)mixdrop\.(co|to|sx|ag|is|ps)$/i, preset: 'mixdrop' },
  { pattern: /(^|\.)megamax\.me$/i, preset: 'megamax' },
  { pattern: /(^|\.)videa\.hu$/i, preset: 'videa' },
  { pattern: /(^|\.)ok\.ru$|(^|\.)mycdn\.me$/i, preset: 'ok' },
  { pattern: /(^|\.)mail\.ru$/i, preset: 'mail' },
  { pattern: /(^|\.)myseed\.tv$/i, preset: 'myseed' },
  { pattern: /(^|\.)aflaam\.com$/i, preset: 'aflaam' },
  { pattern: /(^|\.)vidmoly\.(net|to|me)$/i, preset: 'vidmoly' },
  { pattern: /(^|\.)sendvid\.com$/i, preset: 'sendvid' },
];

export function inferRefererPresetFromUrl(targetUrl: string): MediaRefererPreset {
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    for (const entry of HOST_TO_REFERER_PRESET) {
      if (entry.pattern.test(host)) return entry.preset;
    }
  } catch {
    // ignore invalid URL
  }
  return '';
}

export function looksLikeHtmlOrJsonErrorPayload(bytes: Uint8Array): boolean {
  if (!bytes || bytes.byteLength === 0) return false;
  const sample = new TextDecoder('utf-8')
    .decode(bytes.subarray(0, Math.min(bytes.byteLength, 512)))
    .trimStart()
    .toLowerCase();
  if (!sample) return false;
  if (
    sample.startsWith('<!doctype html') ||
    sample.startsWith('<html') ||
    sample.startsWith('<head') ||
    sample.startsWith('<body') ||
    sample.startsWith('<script') ||
    sample.startsWith('<?xml') ||
    sample.startsWith('<error')
  ) {
    return true;
  }
  if (
    (sample.startsWith('{') || sample.startsWith('[')) &&
    /"(error|message|status|code|detail|reason)"\s*:/i.test(sample)
  ) {
    return true;
  }
  return false;
}

export function resolveRefererHeaders(preset: MediaRefererPreset): { referer: string; origin: string } | null {
  if (!preset) return null;
  return REFERER_PRESETS[preset] || null;
}

export function buildMediaProxyPath(
  targetUrl: string,
  options?: {
    ref?: MediaRefererPreset;
    download?: boolean;
    filename?: string;
    fmt?: 'hls' | 'mp4';
  }
): string {
  const params = new URLSearchParams();
  params.set('url', targetUrl);
  if (options?.ref) params.set('ref', options.ref);
  if (options?.fmt === 'hls' || options?.fmt === 'mp4') {
    params.set('fmt', options.fmt);
  }
  if (options?.download) {
    params.set('download', '1');
    if (options.filename) {
      params.set('filename', sanitizeDownloadFilename(options.filename));
    }
  }
  return `/api/media/proxy?${params.toString()}`;
}

export function sanitizeDownloadFilename(rawName: string | null | undefined, fallback = 'DIYNOSK-Video.mp4'): string {
  const cleaned = String(rawName || '')
    .replace(/[\r\n\0"\\/:*?<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  const clamped = cleaned.slice(0, 100).trim();
  if (!clamped) return fallback;
  return /\.[a-z0-9]{2,5}$/i.test(clamped) ? clamped : `${clamped}.mp4`;
}

function parseIpv4Parts(ip: string): number[] | null {
  const match = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = parseIpv4Parts(ip);
  if (!parts) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const clean = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (clean === '::' || clean === '::1') return true;
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice(7);
    if (parseIpv4Parts(mapped)) return isPrivateIpv4(mapped);
    const hexPair = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexPair) {
      const hi = parseInt(hexPair[1], 16);
      const lo = parseInt(hexPair[2], 16);
      const dotted = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateIpv4(dotted);
    }
  }
  if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) {
    return true;
  }
  return false;
}

export function isSafeMediaProxyUrl(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host) return false;
  if (BLOCKED_HOSTNAMES.has(host)) return false;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return false;
  }

  const unbracketed = host.replace(/^\[|\]$/g, '');
  if (parseIpv4Parts(unbracketed)) return !isPrivateIpv4(unbracketed);
  if (unbracketed.includes(':')) return !isPrivateIpv6(unbracketed);
  if (/^\d+$/.test(unbracketed) || /^0x[0-9a-f]+$/i.test(unbracketed)) return false;

  return host.includes('.');
}

function isDisguisedSegmentImageType(ct: string, urlPath: string, preset: MediaRefererPreset): boolean {
  if (!ct.startsWith('image/')) return false;
  if (preset === 'vidrock' || preset === 'zokoanime') return true;
  return /\.(ts|ts\.jpg|ts\.png|m4s)(\?|#|$)/i.test(urlPath) || /\/seg\//i.test(urlPath);
}

export function isAllowedMediaContentType(
  contentTypeHeader: string | null,
  urlPath: string,
  preset: MediaRefererPreset = ''
): boolean {
  const ct = String(contentTypeHeader || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  if (ct.includes('text/html') || ct.includes('application/xhtml+xml') || ct.includes('application/json')) {
    return false;
  }
  if (!ct) {
    return /\.(mp4|webm|m4v|m3u8|ts|m4s|mp3|aac|vtt|srt)(\?|#|$)/i.test(urlPath);
  }
  if (isDisguisedSegmentImageType(ct, urlPath, preset)) {
    return true;
  }
  return ALLOWED_MEDIA_CONTENT_PREFIXES.some((prefix) => ct.startsWith(prefix));
}

export function findMpegTsSyncOffset(bytes: Uint8Array): number {
  const limit = Math.min(bytes.length - 377, 2048);
  for (let i = 0; i <= limit; i++) {
    if (bytes[i] === 0x47 && bytes[i + 188] === 0x47 && bytes[i + 376] === 0x47) {
      return i;
    }
  }
  return -1;
}

export function stripDisguisedImageWrapper(bytes: Uint8Array): { data: Uint8Array; isMpegTs: boolean } {
  const tsOffset = findMpegTsSyncOffset(bytes);
  if (tsOffset === 0) {
    return { data: bytes, isMpegTs: true };
  }
  if (tsOffset > 0) {
    return { data: bytes.subarray(tsOffset), isMpegTs: true };
  }
  return { data: bytes, isMpegTs: false };
}

export function rewriteHlsPlaylistUrls(
  playlistText: string,
  baseUrl: string,
  preset: MediaRefererPreset
): string {
  const rewriteUri = (rawUri: string): string => {
    const trimmed = String(rawUri || '').trim();
    if (!trimmed || trimmed.startsWith('/api/media/proxy')) return trimmed;
    try {
      const resolved = new URL(trimmed, baseUrl).href;
      if (!isSafeMediaProxyUrl(resolved)) return trimmed;
      return buildMediaProxyPath(resolved, preset ? { ref: preset } : undefined);
    } catch {
      return trimmed;
    }
  };

  return String(playlistText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        if (/\bURI="([^"]+)"/i.test(line)) {
          return line.replace(/\bURI="([^"]+)"/gi, (_m, uri) => `URI="${rewriteUri(uri)}"`);
        }
        return line;
      }
      return rewriteUri(trimmed);
    })
    .join('\n');
}

function isLikelyHlsManifest(ct: string, urlPath: string, fmtHint?: string | null): boolean {
  const lowerCt = String(ct || '').toLowerCase();
  if (lowerCt.includes('mpegurl')) return true;
  if (/\.m3u8(\?|#|$)/i.test(urlPath)) return !lowerCt.startsWith('video/') && !lowerCt.startsWith('image/');
  if (
    fmtHint === 'hls' &&
    (!lowerCt || lowerCt.includes('text/plain') || lowerCt.includes('octet-stream'))
  ) {
    return true;
  }
  return false;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, If-Range, Content-Type',
  'Access-Control-Expose-Headers':
    'Content-Length, Content-Range, Content-Type, Accept-Ranges, Content-Disposition, ETag, Last-Modified, X-Diynosk-Proxy-Reason',
};

interface ProxyErrorDetails {
  code: string;
  upstreamStatus?: number;
  contentType?: string;
  attempts?: number;
  reason?: string;
}

function jsonError(status: number, message: string, details?: ProxyErrorDetails): Response {
  const safeReason = String(details?.reason || message).slice(0, 140);
  return new Response(
    JSON.stringify({
      error: message,
      code: details?.code || `http_${status}`,
      ...(details?.upstreamStatus ? { upstreamStatus: details.upstreamStatus } : {}),
      ...(details?.contentType ? { contentType: details.contentType } : {}),
      ...(details?.attempts ? { attempts: details.attempts } : {}),
      ...(details?.reason ? { reason: safeReason } : {}),
    }),
    {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Diynosk-Proxy-Reason': safeReason,
        ...CORS_HEADERS,
      },
    }
  );
}

/**
 * Wrap an upstream ReadableStream so we can inspect the first chunk without buffering the whole video.
 * Detects disguised 200 OK HTML/JSON error pages and `#EXTM3U` HLS playlists sent with wrong MIME types.
 */
async function peekUpstreamStream(
  body: ReadableStream<Uint8Array>
): Promise<{
  firstChunk: Uint8Array;
  restReader: ReadableStreamDefaultReader<Uint8Array>;
  done: boolean;
}> {
  const reader = body.getReader();
  const { value, done } = await reader.read();
  return {
    firstChunk: value || new Uint8Array(0),
    restReader: reader,
    done: Boolean(done),
  };
}

function createReplayReadableStream(
  firstChunk: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  alreadyDone: boolean
): ReadableStream<Uint8Array> {
  let sentFirst = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!sentFirst) {
        sentFirst = true;
        if (firstChunk.byteLength > 0) {
          controller.enqueue(firstChunk);
          if (!alreadyDone) return;
        }
        if (alreadyDone) {
          controller.close();
          return;
        }
      }
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (value && value.byteLength > 0) {
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
      }
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => {});
    },
  });
}

async function readRemainingStreamWithLimit(
  firstChunk: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  alreadyDone: boolean,
  maxBytes: number
): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (firstChunk.byteLength > 0) {
    total += firstChunk.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(firstChunk);
  }
  if (!alreadyDone) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } catch {
      await reader.cancel().catch(() => {});
      return null;
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const MOBILE_CHROME_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36';

export async function handleMediaProxyRequest(
  requestUrl: URL,
  incomingHeaders?: { range?: string | null; ifRange?: string | null; method?: string }
): Promise<Response> {
  const targetRaw = requestUrl.searchParams.get('url') || '';
  if (!isSafeMediaProxyUrl(targetRaw)) {
    return jsonError(400, 'Invalid or disallowed media URL.', { code: 'invalid_url' });
  }

  const explicitPreset = normalizeRefererPreset(requestUrl.searchParams.get('ref'));
  const preset = explicitPreset || inferRefererPresetFromUrl(targetRaw);
  const fmtHint = requestUrl.searchParams.get('fmt');
  const refererHdrs = resolveRefererHeaders(preset);
  const downloadRequested = requestUrl.searchParams.get('download') === '1';
  const safeFilename = sanitizeDownloadFilename(requestUrl.searchParams.get('filename'));
  const method = incomingHeaders?.method === 'HEAD' ? 'HEAD' : 'GET';
  let currentUrl = targetRaw;
  let totalAttempts = 0;

  try {
    let upstream: Response | null = null;
    for (let hop = 0; hop < 6; hop++) {
      let targetOrigin = '';
      try {
        targetOrigin = new URL(currentUrl).origin;
      } catch {
        targetOrigin = '';
      }

      // If redirect landed on a known host and we had no preset yet, pick its allowlisted preset
      const hopPreset = explicitPreset || inferRefererPresetFromUrl(currentUrl) || preset;
      const hopRefHdrs = resolveRefererHeaders(hopPreset) || refererHdrs;

      const baseHeaders: Record<string, string> = {
        'User-Agent': DESKTOP_CHROME_UA,
        Accept: '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept-Encoding': 'identity',
      };
      if (incomingHeaders?.range) {
        baseHeaders.Range = incomingHeaders.range;
      }
      if (incomingHeaders?.ifRange) {
        baseHeaders['If-Range'] = incomingHeaders.ifRange;
      }

      const headerAttempts: Array<Record<string, string>> = [];
      if (hopRefHdrs) {
        headerAttempts.push({
          ...baseHeaders,
          Referer: hopRefHdrs.referer,
          Origin: hopRefHdrs.origin,
          'Sec-Fetch-Dest': 'video',
          'Sec-Fetch-Mode': 'cors',
          'Sec-Fetch-Site': 'cross-site',
        });
        // Some CDNs reject Origin on HLS playlists/segments while requiring Referer
        headerAttempts.push({
          ...baseHeaders,
          Referer: hopRefHdrs.referer,
          'Sec-Fetch-Dest': 'empty',
          'Sec-Fetch-Mode': 'no-cors',
          'Sec-Fetch-Site': 'cross-site',
        });
        if (targetOrigin && targetOrigin !== hopRefHdrs.origin) {
          headerAttempts.push({
            ...baseHeaders,
            Referer: `${targetOrigin}/`,
            Origin: targetOrigin,
          });
          headerAttempts.push({
            ...baseHeaders,
            Referer: `${targetOrigin}/`,
          });
        }
        // Token-signed CDNs sometimes reject any Referer/Origin header
        headerAttempts.push({ ...baseHeaders });
        // Retry once with mobile UA + preset Referer for strict anti-hotlink CDNs
        headerAttempts.push({
          ...baseHeaders,
          'User-Agent': MOBILE_CHROME_UA,
          Referer: hopRefHdrs.referer,
        });
      } else {
        headerAttempts.push({ ...baseHeaders });
        if (targetOrigin) {
          headerAttempts.push({
            ...baseHeaders,
            Referer: `${targetOrigin}/`,
            Origin: targetOrigin,
          });
          headerAttempts.push({
            ...baseHeaders,
            Referer: `${targetOrigin}/`,
          });
        }
        headerAttempts.push({
          ...baseHeaders,
          'User-Agent': MOBILE_CHROME_UA,
          ...(targetOrigin ? { Referer: `${targetOrigin}/` } : {}),
        });
      }

      let res: Response | null = null;
      for (let a = 0; a < headerAttempts.length; a++) {
        totalAttempts++;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 25000);
        try {
          res = await fetch(currentUrl, {
            method,
            headers: headerAttempts[a],
            redirect: 'manual',
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeout);
        }

        const retryableHotlink = res.status === 403 || res.status === 401 || res.status === 406;
        if (!retryableHotlink || a === headerAttempts.length - 1) {
          break;
        }
        void res.body?.cancel().catch(() => {});
      }

      if (!res) {
        return jsonError(502, 'Could not reach upstream media server.', {
          code: 'upstream_unreachable',
          attempts: totalAttempts,
        });
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        void res.body?.cancel().catch(() => {});
        if (!location) {
          return jsonError(502, 'Upstream redirect missing target.', {
            code: 'redirect_missing',
            upstreamStatus: res.status,
          });
        }
        const nextUrl = new URL(location, currentUrl).href;
        if (!isSafeMediaProxyUrl(nextUrl)) {
          return jsonError(400, 'Disallowed redirect target.', {
            code: 'redirect_blocked',
          });
        }
        currentUrl = nextUrl;
        continue;
      }

      upstream = res;
      break;
    }

    if (!upstream) {
      return jsonError(502, 'Too many upstream redirects.', {
        code: 'redirect_loop',
        attempts: totalAttempts,
      });
    }

    if (!upstream.ok && upstream.status !== 206) {
      void upstream.body?.cancel().catch(() => {});
      const isHotlink = upstream.status === 403 || upstream.status === 401;
      return jsonError(
        upstream.status >= 400 ? upstream.status : 502,
        isHotlink
          ? `Upstream server blocked proxy request (${upstream.status}) after ${totalAttempts} header profiles.`
          : `Upstream media request failed (${upstream.status}).`,
        {
          code: isHotlink ? 'upstream_hotlink_blocked' : 'upstream_http_error',
          upstreamStatus: upstream.status,
          attempts: totalAttempts,
          reason: isHotlink
            ? `Hotlink/IP block (${upstream.status}) after ${totalAttempts} attempts`
            : `Upstream HTTP ${upstream.status}`,
        }
      );
    }

    const ct = upstream.headers.get('content-type') || '';
    if (!isAllowedMediaContentType(ct, currentUrl, preset)) {
      void upstream.body?.cancel().catch(() => {});
      return jsonError(502, `Upstream URL returned "${ct || 'unknown'}" instead of a valid media stream.`, {
        code: 'invalid_content_type',
        upstreamStatus: upstream.status,
        contentType: ct.split(';')[0].trim().slice(0, 64),
        attempts: totalAttempts,
        reason: `Disallowed content-type: ${ct.split(';')[0].trim() || 'empty'}`,
      });
    }

    const outHeaders = new Headers(CORS_HEADERS);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      const val = upstream.headers.get(h);
      if (val) outHeaders.set(h, val);
    }
    if (!outHeaders.has('content-type') && /\.m3u8(\?|#|$)/i.test(currentUrl)) {
      outHeaders.set('content-type', 'application/vnd.apple.mpegurl');
    } else if (
      (fmtHint === 'mp4' || (downloadRequested && /\.mp4(\?|#|$)/i.test(currentUrl))) &&
      (!outHeaders.has('content-type') || /octet-stream/i.test(outHeaders.get('content-type') || ''))
    ) {
      outHeaders.set('content-type', 'video/mp4');
    }
    if (!outHeaders.has('accept-ranges') && !isLikelyHlsManifest(ct, currentUrl, fmtHint)) {
      outHeaders.set('accept-ranges', 'bytes');
    }
    outHeaders.set('Cache-Control', 'private, max-age=300');

    if (downloadRequested) {
      outHeaders.set('Content-Disposition', `attachment; filename="${safeFilename}"`);
    }

    if (method === 'HEAD' || !upstream.body) {
      return new Response(null, {
        status: upstream.status,
        headers: outHeaders,
      });
    }

    // Rewrite HLS playlists so child manifests and segments stay routed safely through /api/media/proxy
    if (isLikelyHlsManifest(ct, currentUrl, fmtHint)) {
      const manifestBytes = await readBodyWithByteLimit(upstream, MAX_HLS_MANIFEST_BYTES);
      if (!manifestBytes) {
        return jsonError(502, 'Upstream playlist exceeded allowed size limit.', {
          code: 'manifest_too_large',
        });
      }
      const manifestText = new TextDecoder('utf-8').decode(manifestBytes);
      if (!manifestText.trimStart().startsWith('#EXTM3U')) {
        return jsonError(502, 'Upstream playlist was not valid HLS (may be expired or HTML error page).', {
          code: 'invalid_hls_manifest',
          contentType: ct.split(';')[0].trim().slice(0, 64),
          reason: 'Disguised non-HLS response (200)',
        });
      }
      const rewritten = rewriteHlsPlaylistUrls(manifestText, currentUrl, preset);
      outHeaders.set('content-type', 'application/vnd.apple.mpegurl; charset=utf-8');
      outHeaders.delete('content-length');
      outHeaders.delete('content-disposition');
      return new Response(rewritten, {
        status: 200,
        headers: outHeaders,
      });
    }

    // Verify disguised image/* HLS segments really contain MPEG-TS and strip fake PNG/image wrapper bytes
    if (ct.toLowerCase().startsWith('image/')) {
      const rawBuf = await readBodyWithByteLimit(upstream, MAX_DISGUISED_SEGMENT_BYTES);
      if (!rawBuf) {
        return jsonError(502, 'Upstream segment exceeded allowed size limit.', {
          code: 'segment_too_large',
        });
      }
      const { data: cleanBuf, isMpegTs } = stripDisguisedImageWrapper(rawBuf);
      if (!isMpegTs) {
        return jsonError(502, 'Upstream image asset did not contain a valid MPEG-TS segment.', {
          code: 'invalid_disguised_segment',
        });
      }
      outHeaders.set('content-type', 'video/mp2t');
      outHeaders.set('content-length', String(cleanBuf.byteLength));
      outHeaders.delete('content-range');
      return new Response(cleanBuf as BodyInit, {
        status: 200,
        headers: outHeaders,
      });
    }

    // Peek first chunk on binary/video streams to reject disguised 200 OK HTML/JSON error pages
    // and auto-rewrite HLS manifests returned with generic content-type.
    const { firstChunk, restReader, done } = await peekUpstreamStream(upstream.body);
    if (firstChunk.byteLength === 0 && done) {
      return jsonError(502, 'Upstream server returned an empty response (0 bytes).', {
        code: 'empty_body',
        upstreamStatus: upstream.status,
      });
    }
    if (looksLikeHtmlOrJsonErrorPayload(firstChunk)) {
      await restReader.cancel().catch(() => {});
      return jsonError(502, 'Upstream returned an HTML/JSON error page instead of video bytes.', {
        code: 'disguised_error_page',
        upstreamStatus: upstream.status,
        contentType: ct.split(';')[0].trim().slice(0, 64),
        reason: 'HTML/JSON error disguised as 200',
      });
    }

    const headAscii = new TextDecoder('utf-8')
      .decode(firstChunk.subarray(0, Math.min(firstChunk.byteLength, 32)))
      .trimStart();
    if (headAscii.startsWith('#EXTM3U')) {
      const fullManifest = await readRemainingStreamWithLimit(
        firstChunk,
        restReader,
        done,
        MAX_HLS_MANIFEST_BYTES
      );
      if (!fullManifest) {
        return jsonError(502, 'Upstream playlist exceeded allowed size limit.', {
          code: 'manifest_too_large',
        });
      }
      const rewritten = rewriteHlsPlaylistUrls(
        new TextDecoder('utf-8').decode(fullManifest),
        currentUrl,
        preset
      );
      outHeaders.set('content-type', 'application/vnd.apple.mpegurl; charset=utf-8');
      outHeaders.delete('content-length');
      outHeaders.delete('content-disposition');
      return new Response(rewritten, {
        status: 200,
        headers: outHeaders,
      });
    }

    const replayStream = createReplayReadableStream(firstChunk, restReader, done);
    return new Response(replayStream, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch {
    return jsonError(502, 'Could not stream upstream media.', {
      code: 'proxy_stream_error',
      attempts: totalAttempts,
    });
  }
}
