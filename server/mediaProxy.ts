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
  'Access-Control-Allow-Headers': 'Range, If-Range',
  'Access-Control-Expose-Headers':
    'Content-Length, Content-Range, Content-Type, Accept-Ranges, Content-Disposition, ETag, Last-Modified',
};

function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

export async function handleMediaProxyRequest(
  requestUrl: URL,
  incomingHeaders?: { range?: string | null; method?: string }
): Promise<Response> {
  const targetRaw = requestUrl.searchParams.get('url') || '';
  if (!isSafeMediaProxyUrl(targetRaw)) {
    return jsonError(400, 'Invalid or disallowed media URL.');
  }

  const preset = normalizeRefererPreset(requestUrl.searchParams.get('ref'));
  const fmtHint = requestUrl.searchParams.get('fmt');
  const refererHdrs = resolveRefererHeaders(preset);
  const downloadRequested = requestUrl.searchParams.get('download') === '1';
  const safeFilename = sanitizeDownloadFilename(requestUrl.searchParams.get('filename'));
  const method = incomingHeaders?.method === 'HEAD' ? 'HEAD' : 'GET';
  let currentUrl = targetRaw;

  try {
    let upstream: Response | null = null;
    for (let hop = 0; hop < 5; hop++) {
      let targetOrigin = '';
      try {
        targetOrigin = new URL(currentUrl).origin;
      } catch {
        targetOrigin = '';
      }

      const headerAttempts: Array<Record<string, string>> = [];
      const baseHeaders: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        Accept: '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
      };
      if (incomingHeaders?.range) {
        baseHeaders.Range = incomingHeaders.range;
      }

      if (refererHdrs) {
        headerAttempts.push({
          ...baseHeaders,
          Referer: refererHdrs.referer,
          Origin: refererHdrs.origin,
        });
        // Some CDNs reject Origin on HLS playlists/segments while requiring Referer
        headerAttempts.push({
          ...baseHeaders,
          Referer: refererHdrs.referer,
        });
        if (targetOrigin && targetOrigin !== refererHdrs.origin) {
          headerAttempts.push({
            ...baseHeaders,
            Referer: `${targetOrigin}/`,
          });
        }
        // Token-signed CDNs sometimes reject any Referer/Origin header
        headerAttempts.push({ ...baseHeaders });
      } else {
        headerAttempts.push({ ...baseHeaders });
        if (targetOrigin) {
          headerAttempts.push({
            ...baseHeaders,
            Referer: `${targetOrigin}/`,
          });
        }
      }

      let res: Response | null = null;
      for (let a = 0; a < headerAttempts.length; a++) {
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

        if (res.status !== 403 || a === headerAttempts.length - 1) {
          break;
        }
        void res.body?.cancel().catch(() => {});
      }

      if (!res) {
        return jsonError(502, 'Could not reach upstream media server.');
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          return jsonError(502, 'Upstream redirect missing target.');
        }
        const nextUrl = new URL(location, currentUrl).href;
        if (!isSafeMediaProxyUrl(nextUrl)) {
          return jsonError(400, 'Disallowed redirect target.');
        }
        currentUrl = nextUrl;
        continue;
      }

      upstream = res;
      break;
    }

    if (!upstream) {
      return jsonError(502, 'Too many upstream redirects.');
    }

    if (!upstream.ok && upstream.status !== 206) {
      void upstream.body?.cancel().catch(() => {});
      return jsonError(upstream.status >= 400 ? upstream.status : 502, 'Upstream media request failed.');
    }

    const ct = upstream.headers.get('content-type') || '';
    if (!isAllowedMediaContentType(ct, currentUrl, preset)) {
      void upstream.body?.cancel().catch(() => {});
      return jsonError(502, 'Upstream URL did not return a valid media stream.');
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
        return jsonError(502, 'Upstream playlist exceeded allowed size limit.');
      }
      const manifestText = new TextDecoder('utf-8').decode(manifestBytes);
      if (!manifestText.trimStart().startsWith('#EXTM3U')) {
        return jsonError(502, 'Upstream playlist was not valid HLS.');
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
        return jsonError(502, 'Upstream segment exceeded allowed size limit.');
      }
      const { data: cleanBuf, isMpegTs } = stripDisguisedImageWrapper(rawBuf);
      if (!isMpegTs) {
        return jsonError(502, 'Upstream image asset did not contain a valid MPEG-TS segment.');
      }
      outHeaders.set('content-type', 'video/mp2t');
      outHeaders.set('content-length', String(cleanBuf.byteLength));
      outHeaders.delete('content-range');
      return new Response(cleanBuf as BodyInit, {
        status: 200,
        headers: outHeaders,
      });
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch {
    return jsonError(502, 'Could not stream upstream media.');
  }
}
