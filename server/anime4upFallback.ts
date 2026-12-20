import {
  buildSearchQueries,
  extractMailRuStreams,
  fetchAniListAltTitlesForQuery,
  pickBestWitAnimeCandidate,
  type WitAnimeCatalogEntry,
  type WitAnimeDetail,
  type WitAnimeEpisodeLink,
  type WitAnimeMirrorOption,
  type WitAnimeResolvedSource,
  type WitAnimeStreamResult,
} from './witanimeProxy.ts';
import { buildMediaProxyPath, isSafeMediaProxyUrl } from './mediaProxy.ts';
import {
  resetArabicFilmCachesForTests,
  resolveArabicFilmSeriesSources,
} from './arabicFilms.ts';

export const ANIME4UP_BASE_URL = 'https://animee4up.com';
export const RISTOANIME_BASE_URL = 'https://ristoanime.cc';

const A4U_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
};

const searchCache = new Map<string, { expiresAt: number; items: WitAnimeCatalogEntry[] }>();
const slugCache = new Map<string, { expiresAt: number; slug: string }>();
const detailCache = new Map<string, { expiresAt: number; detail: WitAnimeDetail }>();
const episodeHtmlCache = new Map<string, { expiresAt: number; html: string; epUrl: string }>();
const resolvedMirrorCache = new Map<string, { expiresAt: number; source: WitAnimeResolvedSource }>();
const directExtractCache = new Map<string, { expiresAt: number; value: unknown }>();
const arabicResultCache = new Map<string, { expiresAt: number; result: WitAnimeStreamResult }>();
const inFlightArabicSources = new Map<string, Promise<WitAnimeStreamResult>>();

export function resetAnime4upMemoryCachesForTests(): void {
  searchCache.clear();
  slugCache.clear();
  detailCache.clear();
  episodeHtmlCache.clear();
  resolvedMirrorCache.clear();
  directExtractCache.clear();
  arabicResultCache.clear();
  resetArabicFilmCachesForTests();
}

function pruneCache<T extends { expiresAt: number }>(map: Map<string, T>, maxEntries: number): void {
  const now = Date.now();
  for (const [k, v] of map) {
    if (v.expiresAt <= now) map.delete(k);
  }
  if (map.size > maxEntries) {
    let removed = 0;
    const excess = map.size - maxEntries;
    for (const k of map.keys()) {
      map.delete(k);
      removed++;
      if (removed >= excess) break;
    }
  }
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 7000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(raw: string): string {
  return decodeHtml(String(raw || '').replace(/<[^>]*>/g, ' '));
}

function safeDecodeUri(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

const DEAD_OR_BLOCKED_HOST_PATTERNS = [
  'anime4up.',
  'animee4up.com',
  'ristoanime.cc',
  'sibnet.ru',
  'verystream.com',
  'gounlimited.to',
  'uptostream.com',
  'uptobox.com',
  'openload.co',
  'oload.',
  'streamango.com',
];

function isDisallowedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || hostIsPrivateIp(h) || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h.includes('anime4up.')) return true;
  for (const pat of DEAD_OR_BLOCKED_HOST_PATTERNS) {
    if (pat.endsWith('.')) {
      if (h.includes(pat)) return true;
    } else if (h === pat || h.endsWith(`.${pat}`)) {
      return true;
    }
  }
  return false;
}

function hostIsPrivateIp(rawHost: string): boolean {
  const h = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
  if (h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;
  if (h.startsWith('::ffff:')) {
    const mapped = h.slice(7);
    if (mapped.includes('.')) return hostIsPrivateIp(mapped);
    return true;
  }
  return false;
}

function isEmbeddableStreamUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    return !isDisallowedHost(u.hostname);
  } catch {
    return false;
  }
}

function normalizeStreamUrl(rawUrl: string): string {
  const clean = decodeHtml(String(rawUrl || '').trim());
  if (!clean) return '';
  const withProto = clean.startsWith('//') ? `https:${clean}` : clean;
  return isEmbeddableStreamUrl(withProto) ? withProto : '';
}

function encodePackerToken(index: number, radix: number): string {
  const first = index < radix ? '' : encodePackerToken(Math.floor(index / radix), radix);
  const rem = index % radix;
  const tail = rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36);
  return first + tail;
}

function unescapeJsString(raw: string): string {
  return String(raw || '')
    .replace(/\\([\\'"/bfnrt])/g, (_m, ch: string) => {
      if (ch === 'n') return '\n';
      if (ch === 'r') return '\r';
      if (ch === 't') return '\t';
      if (ch === 'b') return '\b';
      if (ch === 'f') return '\f';
      return ch;
    })
    .replace(/\\x([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

export function unpackPackerScripts(html: string): string[] {
  const out: string[] = [];
  const packerRe =
    /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\((['"])((?:\\.|(?!\1).)*)\1,\s*(\d+),\s*(\d+),\s*(['"])((?:\\.|(?!\5).)*)\5\.split\(['"]\|['"]\)/g;

  const unpackPass = (input: string): string[] => {
    const passResults: string[] = [];
    let match: RegExpExecArray | null;
    packerRe.lastIndex = 0;
    while ((match = packerRe.exec(input)) !== null) {
      const payload = unescapeJsString(match[2] || '');
      const radix = Math.max(2, Math.min(62, Number(match[3]) || 36));
      const count = Math.max(0, Math.min(10000, Number(match[4]) || 0));
      const words = unescapeJsString(match[6] || '').split('|');
      if (!payload || words.length === 0) continue;

      const dict: Record<string, string> = Object.create(null);
      const limit = Math.min(count, words.length);
      for (let i = 0; i < limit; i++) {
        if (words[i]) {
          dict[encodePackerToken(i, radix)] = words[i];
        }
      }

      const decoded = payload.replace(/\b[0-9a-zA-Z_]+\b/g, (tok) => dict[tok] ?? tok);
      passResults.push(decoded);
    }
    return passResults;
  };

  let frontier = unpackPass(html);
  for (let depth = 0; depth < 3 && frontier.length > 0; depth++) {
    const nextFrontier: string[] = [];
    for (const block of frontier) {
      out.push(block);
      const nested = unpackPass(block);
      if (nested.length > 0) nextFrontier.push(...nested);
    }
    frontier = nextFrontier;
  }

  return out;
}

function getDirectCache<T>(key: string): T | undefined {
  const hit = directExtractCache.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.value as T;
  }
  if (hit) directExtractCache.delete(key);
  return undefined;
}

function setDirectCache<T>(key: string, value: T, ttlMs = 15 * 60 * 1000): void {
  directExtractCache.set(key, { expiresAt: Date.now() + ttlMs, value });
  pruneCache(directExtractCache, 400);
}

export async function extractLuluStreamHls(rawUrl: string): Promise<string> {
  const cleanUrl = normalizeStreamUrl(rawUrl);
  if (!cleanUrl) return '';
  const cacheKey = `lulu::${cleanUrl}`;
  const cached = getDirectCache<string>(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const res = await fetchWithTimeout(
      cleanUrl,
      {
        headers: {
          'User-Agent': A4U_HEADERS['User-Agent'],
          Accept: '*/*',
          Referer: 'https://megamax.me/',
        },
      },
      5500
    );
    if (!res.ok) return '';
    const html = await res.text();
    const candidates = [html, ...unpackPackerScripts(html)];
    for (const src of candidates) {
      const m =
        src.match(/file\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i) ||
        src.match(/(https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*)/i);
      const hlsUrl = normalizeStreamUrl(m?.[1] || '');
      if (hlsUrl) {
        setDirectCache(cacheKey, hlsUrl);
        return hlsUrl;
      }
    }
  } catch {
    // fallback cleanly
  }
  return '';
}

export async function verifyPlayableStreamUrl(
  streamUrl: string,
  referer?: string,
  expectedKind: 'hls' | 'mp4' = 'hls'
): Promise<boolean> {
  const clean = normalizeStreamUrl(streamUrl);
  if (!clean) return false;
  try {
    const headers: Record<string, string> = {
      'User-Agent': A4U_HEADERS['User-Agent'],
      Accept: '*/*',
    };
    if (referer) headers.Referer = referer;
    if (expectedKind === 'mp4') headers.Range = 'bytes=0-1';
    const res = await fetchWithTimeout(clean, { headers }, 4500);
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (expectedKind === 'hls') {
      if (!res.ok || ct.includes('text/html')) {
        await res.body?.cancel().catch(() => {});
        return false;
      }
      const reader = res.body?.getReader();
      if (!reader) return false;
      let combined = '';
      const decoder = new TextDecoder('utf-8');
      try {
        while (combined.length < 65536) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) combined += decoder.decode(value, { stream: true });
          if (combined.includes('#EXTM3U')) {
            await reader.cancel().catch(() => {});
            return true;
          }
        }
        await reader.cancel().catch(() => {});
      } catch {
        await reader.cancel().catch(() => {});
        return false;
      }
      return combined.includes('#EXTM3U');
    }
    try {
      await res.body?.cancel();
    } catch {
      // ignore
    }
    return (res.status === 200 || res.status === 206) && !ct.includes('text/html');
  } catch {
    return false;
  }
}

const DEAD_EMBED_TEXT_RE =
  /Request forbidden by administrative rules|This video not found!?|Video not found|File Not Found|File was deleted|This file has been deleted|File is no longer available|expired or has been deleted|Video removed|This video has been removed|This video has been deleted|has left the building|no longer available|does not exist|Автор данного видео не найден|Видео удалено|заблокировано|The author of this video has not been found|Video has been blocked|Error\.\s*Page cannot be displayed|Please contact your service provider for more details/i;

export type ArabicMirrorHealthStatus = 'ok' | 'challenge' | 'dead';

export async function probeArabicMirrorHealth(
  embedUrl: string,
  referer = `${ANIME4UP_BASE_URL}/`
): Promise<ArabicMirrorHealthStatus> {
  const cleanUrl = normalizeStreamUrl(embedUrl);
  if (!cleanUrl) return 'dead';

  const cacheKey = `probe::${cleanUrl}`;
  const cached = getDirectCache<ArabicMirrorHealthStatus>(cacheKey);
  if (cached !== undefined) return cached;

  let host = '';
  try {
    host = new URL(cleanUrl).hostname.toLowerCase();
  } catch {
    return 'dead';
  }

  try {
    const res = await fetchWithTimeout(
      cleanUrl,
      {
        headers: {
          ...A4U_HEADERS,
          Referer: referer,
        },
      },
      4500
    );

    const cfMitigated = String(res.headers.get('cf-mitigated') || '').toLowerCase();
    const html = await res.text().catch(() => '');

    const isBotChallenge =
      cfMitigated === 'challenge' ||
      ((res.status === 403 || res.status === 503) &&
        (/Just a moment\.\.\.|DDoS-Guard|Checking your browser before accessing/i.test(html) ||
          /<title>\s*Just a moment\.\.\.\s*<\/title>/i.test(html)) &&
        !/Access denied\s*\||Request forbidden by administrative rules/i.test(html));

    if (isBotChallenge) {
      setDirectCache(cacheKey, 'challenge', 10 * 60 * 1000);
      return 'challenge';
    }

    if (res.status === 404 || res.status === 410 || res.status === 451) {
      setDirectCache(cacheKey, 'dead', 20 * 60 * 1000);
      return 'dead';
    }

    if (res.status === 401 || res.status === 403) {
      // Many video hosts block datacenter/Worker IPs while still playing cleanly in the user's browser iframe.
      const explicitlyDeleted = DEAD_EMBED_TEXT_RE.test(html);
      const outcome: ArabicMirrorHealthStatus = explicitlyDeleted ? 'dead' : 'challenge';
      setDirectCache(cacheKey, outcome, explicitlyDeleted ? 20 * 60 * 1000 : 5 * 60 * 1000);
      return outcome;
    }

    if (res.status >= 520) {
      setDirectCache(cacheKey, 'challenge', 3 * 60 * 1000);
      return 'challenge';
    }

    if (host.includes('ok.ru')) {
      const okDead = !html.includes('data-options=') || DEAD_EMBED_TEXT_RE.test(html);
      const outcome: ArabicMirrorHealthStatus = okDead ? 'dead' : 'ok';
      setDirectCache(cacheKey, outcome, okDead ? 20 * 60 * 1000 : 10 * 60 * 1000);
      return outcome;
    }

    if (DEAD_EMBED_TEXT_RE.test(html)) {
      setDirectCache(cacheKey, 'dead', 20 * 60 * 1000);
      return 'dead';
    }

    // Blank JS challenge interstitials (e.g. listeamed ?ch=1&js=...) render white/broken inside cross-origin iframes.
    const isBlankJsChallenge =
      html.length < 2500 &&
      /<title>\s*Loading\.\.\.\s*<\/title>/i.test(html) &&
      /window\.location\.replace\([^)]*[?&]ch=1&js=/i.test(html);
    if (isBlankJsChallenge && host.includes('listeamed')) {
      setDirectCache(cacheKey, 'dead', 15 * 60 * 1000);
      return 'dead';
    }

    setDirectCache(cacheKey, 'ok', 10 * 60 * 1000);
    return 'ok';
  } catch {
    // Transient network/timeout errors from edge servers shouldn't permanently hide working browser embeds.
    setDirectCache(cacheKey, 'challenge', 2 * 60 * 1000);
    return 'challenge';
  }
}

export async function extractMixDropMp4(rawUrl: string): Promise<string> {
  const cleanUrl = normalizeStreamUrl(rawUrl);
  if (!cleanUrl) return '';
  const cacheKey = `mixdrop::${cleanUrl}`;
  const cached = getDirectCache<string>(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const res = await fetchWithTimeout(
      cleanUrl,
      {
        headers: {
          'User-Agent': A4U_HEADERS['User-Agent'],
          Accept: '*/*',
          Referer: 'https://megamax.me/',
        },
      },
      5500
    );
    if (!res.ok) return '';
    const html = await res.text();
    if (DEAD_EMBED_TEXT_RE.test(html)) {
      setDirectCache(cacheKey, '', 20 * 60 * 1000);
      return '';
    }
    const candidates = [...unpackPackerScripts(html), html];
    for (const src of candidates) {
      const m =
        src.match(/MDCore\.wurl\s*=\s*["']((?:https?:)?\/\/[^"']+)["']/i) ||
        src.match(/\bwurl\s*=\s*["']((?:https?:)?\/\/[^"']+)["']/i);
      const mp4Url = normalizeStreamUrl(m?.[1] || '');
      if (mp4Url && /\.(mp4|m4v|webm)(\?|#|$)/i.test(mp4Url)) {
        setDirectCache(cacheKey, mp4Url);
        return mp4Url;
      }
    }
  } catch {
    // fallback cleanly
  }
  return '';
}

export async function extractUqloadHls(
  embedUrl: string
): Promise<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }> {
  const cleanUrl = normalizeStreamUrl(embedUrl);
  if (!cleanUrl) return { dead: false, directUrl: '', mediaType: 'iframe' };
  const cacheKey = `uqload::${cleanUrl}`;
  const cached = getDirectCache<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }>(cacheKey);
  if (cached !== undefined) return cached;

  const parseUqloadHtml = (html: string): { dead: boolean; directUrl: string } => {
    if (DEAD_EMBED_TEXT_RE.test(html)) {
      return { dead: true, directUrl: '' };
    }
    const candidates = [...unpackPackerScripts(html), html];
    for (const src of candidates) {
      const m =
        src.match(/sources\s*:\s*\[\s*["'](https?:\/\/[^"']+\.(?:m3u8|mp4)[^"']*)["']/i) ||
        src.match(/(https?:\/\/[^"'\s<>]+\/hls2?\/[^"'\s<>]+\.m3u8[^"'\s<>]*)/i) ||
        src.match(/(https?:\/\/[^"'\s<>]+\/v\.mp4(?:\?[^"'\s<>]*)?)/i);
      const directUrl = normalizeStreamUrl(m?.[1] || '');
      if (directUrl) {
        return { dead: false, directUrl };
      }
    }
    return { dead: false, directUrl: '' };
  };

  try {
    const res = await fetchWithTimeout(
      cleanUrl,
      {
        headers: {
          ...A4U_HEADERS,
          Referer: `${ANIME4UP_BASE_URL}/`,
        },
      },
      5500
    );
    const resolvedUrl = normalizeStreamUrl(res.url || cleanUrl) || cleanUrl;
    if (res.status === 404 || res.status === 410) {
      const deadOutcome = { dead: true, directUrl: '', mediaType: 'iframe' as const };
      setDirectCache(cacheKey, deadOutcome, 20 * 60 * 1000);
      return deadOutcome;
    }

    const inspectParsed = async (parsed: { dead: boolean; directUrl: string }) => {
      if (parsed.dead) {
        const deadOutcome = { dead: true, directUrl: '', mediaType: 'iframe' as const };
        setDirectCache(cacheKey, deadOutcome, 30 * 60 * 1000);
        return deadOutcome;
      }
      if (parsed.directUrl) {
        const isHls = /\.m3u8(\?|$)/i.test(parsed.directUrl);
        const alive = await verifyPlayableStreamUrl(parsed.directUrl, 'https://uqload.cx/', isHls ? 'hls' : 'mp4');
        if (!alive) {
          const deadOutcome = { dead: true, directUrl: '', mediaType: 'iframe' as const };
          setDirectCache(cacheKey, deadOutcome, 20 * 60 * 1000);
          return deadOutcome;
        }
        const outcome = { dead: false, directUrl: parsed.directUrl, mediaType: 'video' as const };
        setDirectCache(cacheKey, outcome);
        return outcome;
      }
      return null;
    };

    if (res.ok) {
      const html = await res.text();
      const out = await inspectParsed(parseUqloadHtml(html));
      if (out) return out;
    }

    // Uqload /e/<id> serves a click-to-play stub without sources; /embed-<id>.html holds the player manifest.
    const eMatch = resolvedUrl.match(/^(https:\/\/[^/]+)\/e\/([a-z0-9_-]+)(?:\/|\?.*)?$/i);
    if (eMatch) {
      const embedPageUrl = `${eMatch[1]}/embed-${eMatch[2]}.html`;
      const embedRes = await fetchWithTimeout(
        embedPageUrl,
        {
          headers: {
            ...A4U_HEADERS,
            Referer: resolvedUrl,
          },
        },
        5500
      );
      if (embedRes.status === 404 || embedRes.status === 410) {
        const deadOutcome = { dead: true, directUrl: '', mediaType: 'iframe' as const };
        setDirectCache(cacheKey, deadOutcome, 20 * 60 * 1000);
        return deadOutcome;
      }
      if (embedRes.ok) {
        const embedHtml = await embedRes.text();
        const out = await inspectParsed(parseUqloadHtml(embedHtml));
        if (out) return out;
      }
    }
  } catch {
    // keep iframe fallback on network error
  }
  return { dead: false, directUrl: '', mediaType: 'iframe' };
}

export async function extractVidmolyHls(
  embedUrl: string
): Promise<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }> {
  const cleanUrl = normalizeStreamUrl(embedUrl);
  if (!cleanUrl) return { dead: true, directUrl: '', mediaType: 'iframe' };
  const cacheKey = `vidmoly::${cleanUrl}`;
  const cached = getDirectCache<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }>(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const res = await fetchWithTimeout(
      cleanUrl,
      {
        headers: {
          ...A4U_HEADERS,
          Referer: `${ANIME4UP_BASE_URL}/`,
        },
      },
      5500
    );
    const cfMitigated = String(res.headers.get('cf-mitigated') || '').toLowerCase();
    const html = await res.text().catch(() => '');

    if (
      res.status === 404 ||
      res.status === 410 ||
      DEAD_EMBED_TEXT_RE.test(html)
    ) {
      const deadOutcome = { dead: true, directUrl: '', mediaType: 'iframe' as const };
      setDirectCache(cacheKey, deadOutcome, 20 * 60 * 1000);
      return deadOutcome;
    }

    if (res.status === 403) {
      if (cfMitigated === 'challenge' || /Just a moment\.\.\./i.test(html)) {
        return { dead: false, directUrl: '', mediaType: 'iframe' };
      }
      const deadOutcome = { dead: true, directUrl: '', mediaType: 'iframe' as const };
      setDirectCache(cacheKey, deadOutcome, 20 * 60 * 1000);
      return deadOutcome;
    }

    if (res.ok) {
      const candidates = [html, ...unpackPackerScripts(html)];
      for (const src of candidates) {
        const m =
          src.match(/file\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i) ||
          src.match(/(https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*)/i);
        const hlsUrl = normalizeStreamUrl(m?.[1] || '');
        if (hlsUrl && (await verifyPlayableStreamUrl(hlsUrl, 'https://vidmoly.net/', 'hls'))) {
          const outcome = {
            dead: false,
            directUrl: buildMediaProxyPath(hlsUrl, { ref: 'vidmoly', fmt: 'hls' }),
            mediaType: 'video' as const,
          };
          setDirectCache(cacheKey, outcome, 15 * 60 * 1000);
          return outcome;
        }
      }
    }
  } catch {
    // treat timeout on unknown node safely
  }
  return { dead: false, directUrl: '', mediaType: 'iframe' };
}

export async function extractSendvidMp4(
  embedUrl: string
): Promise<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }> {
  const cleanUrl = normalizeStreamUrl(embedUrl);
  if (!cleanUrl) return { dead: true, directUrl: '', mediaType: 'iframe' };
  const cacheKey = `sendvid::${cleanUrl}`;
  const cached = getDirectCache<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }>(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const res = await fetchWithTimeout(
      cleanUrl,
      {
        headers: {
          ...A4U_HEADERS,
          Referer: `${ANIME4UP_BASE_URL}/`,
        },
      },
      5500
    );
    const html = await res.text().catch(() => '');
    if (res.status === 404 || res.status === 410 || DEAD_EMBED_TEXT_RE.test(html)) {
      const deadOutcome = { dead: true, directUrl: '', mediaType: 'iframe' as const };
      setDirectCache(cacheKey, deadOutcome, 20 * 60 * 1000);
      return deadOutcome;
    }
    if (res.ok) {
      const m =
        html.match(/video_source\s*=\s*["']((?:https?:)?\/\/[^"']+)["']/i) ||
        html.match(/<source[^>]+src=["']((?:https?:)?\/\/[^"']+)["']/i);
      const mp4Url = normalizeStreamUrl(m?.[1] || '');
      if (mp4Url && (await verifyPlayableStreamUrl(mp4Url, 'https://sendvid.com/', 'mp4'))) {
        const outcome = {
          dead: false,
          directUrl: buildMediaProxyPath(mp4Url, { ref: 'sendvid', fmt: 'mp4' }),
          mediaType: 'video' as const,
        };
        setDirectCache(cacheKey, outcome, 15 * 60 * 1000);
        return outcome;
      }
    }
  } catch {
    // ignore transient error
  }
  return { dead: false, directUrl: '', mediaType: 'iframe' };
}

export async function extractEarnVidsStreamWishHls(
  embedUrl: string
): Promise<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }> {
  const cleanUrl = normalizeStreamUrl(embedUrl);
  if (!cleanUrl) return { dead: true, directUrl: '', mediaType: 'iframe' };
  const cacheKey = `earnvids::${cleanUrl}`;
  const cached = getDirectCache<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }>(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const res = await fetchWithTimeout(
      cleanUrl,
      {
        headers: {
          ...A4U_HEADERS,
          Referer: 'https://cimaaclub.net/',
        },
      },
      5500
    );
    const html = await res.text().catch(() => '');
    if (res.status === 404 || res.status === 410 || DEAD_EMBED_TEXT_RE.test(html)) {
      const deadOutcome = { dead: true, directUrl: '', mediaType: 'iframe' as const };
      setDirectCache(cacheKey, deadOutcome, 20 * 60 * 1000);
      return deadOutcome;
    }
    if (res.ok) {
      const resolvedPage = normalizeStreamUrl(res.url || cleanUrl) || cleanUrl;
      const candidates = [...unpackPackerScripts(html), html];
      const hlsCandidates: string[] = [];

      for (const src of candidates) {
        const linksMatch = src.match(/\blinks\s*=\s*(\{[^}]+\})/i);
        if (linksMatch) {
          try {
            const parsed = JSON.parse(linksMatch[1]) as Record<string, string>;
            for (const key of ['hls4', 'hls2', 'hls3']) {
              const raw = parsed[key];
              if (!raw) continue;
              const resolved = normalizeStreamUrl(new URL(raw, resolvedPage).href);
              if (resolved && !hlsCandidates.includes(resolved)) {
                hlsCandidates.push(resolved);
              }
            }
          } catch {
            // ignore partial JSON match
          }
        }
        const m =
          src.match(/file\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i) ||
          src.match(/["'](\/stream\/[^"']+\.m3u8[^"']*)["']/i);
        if (m?.[1]) {
          try {
            const resolved = normalizeStreamUrl(new URL(m[1], resolvedPage).href);
            if (resolved && !hlsCandidates.includes(resolved)) {
              hlsCandidates.push(resolved);
            }
          } catch {
            // ignore invalid URL
          }
        }
      }

      for (const hlsUrl of hlsCandidates.slice(0, 3)) {
        if (await verifyPlayableStreamUrl(hlsUrl, undefined, 'hls')) {
          const outcome = {
            dead: false,
            directUrl: buildMediaProxyPath(hlsUrl, { fmt: 'hls' }),
            mediaType: 'video' as const,
          };
          setDirectCache(cacheKey, outcome, 15 * 60 * 1000);
          return outcome;
        }
      }
    }
  } catch {
    // keep iframe fallback on transient error
  }
  return { dead: false, directUrl: '', mediaType: 'iframe' };
}

export async function isMp4uploadDead(embedUrl: string): Promise<boolean> {
  const cleanUrl = normalizeStreamUrl(embedUrl);
  if (!cleanUrl) return false;
  const cacheKey = `mp4dead::${cleanUrl}`;
  const cached = getDirectCache<boolean>(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const res = await fetchWithTimeout(
      cleanUrl,
      {
        headers: {
          ...A4U_HEADERS,
          Referer: `${ANIME4UP_BASE_URL}/`,
        },
      },
      4500
    );
    if (res.status === 404 || res.status === 410) {
      setDirectCache(cacheKey, true, 30 * 60 * 1000);
      return true;
    }
    if (!res.ok) return false;
    const html = await res.text();
    const dead =
      /<title>\s*Video removed\s*<\/title>/i.test(html) ||
      DEAD_EMBED_TEXT_RE.test(html);
    setDirectCache(cacheKey, dead, dead ? 30 * 60 * 1000 : 10 * 60 * 1000);
    return dead;
  } catch {
    return false;
  }
}

function mapTierQualityLabel(rawLabel: string, fallbackQuality: string): { label: string; score: number } {
  const upper = String(rawLabel || '').toUpperCase();
  const pxMatch = upper.match(/(\d{3,4})P/);
  const px = pxMatch ? Number(pxMatch[1]) : 0;
  if (px >= 2160 || upper.includes('4K')) return { label: '4K', score: 2160 };
  if (px >= 1080 || upper.includes('FHD')) return { label: 'FHD', score: 1080 };
  if (px >= 720 || upper.includes('HD')) return { label: 'HD', score: 720 };
  if (px > 0 || upper.includes('SD')) return { label: 'SD', score: px || 480 };
  return { label: fallbackQuality || 'HD', score: 700 };
}

interface MegaMaxStreamTier {
  label?: string;
  mirrors?: Array<{ driver?: string; link?: string }>;
}

function normalizeMegaMaxMirrorPageUrl(rawUrl: string): string {
  const clean = normalizeStreamUrl(rawUrl);
  if (!clean) return '';
  try {
    const u = new URL(clean);
    if (u.hostname.includes('megamax')) {
      const m = u.pathname.match(/^\/(?:e|d|embed)\/([a-z0-9_-]+)/i);
      if (m) {
        u.pathname = `/iframe/${m[1]}`;
        return u.href;
      }
    }
  } catch {
    // ignore
  }
  return clean;
}

export async function unwrapMegaMaxDirectStreams(
  iframeUrl: string,
  serverId: string,
  serverLabel: string,
  fallbackQuality: string
): Promise<WitAnimeResolvedSource[]> {
  const cleanUrl = normalizeMegaMaxMirrorPageUrl(iframeUrl);
  if (!cleanUrl) return [];
  const cacheKey = `megamax::${serverId}::${cleanUrl}`;
  const cached = getDirectCache<WitAnimeResolvedSource[]>(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const pageRes = await fetchWithTimeout(
      cleanUrl,
      {
        headers: {
          ...A4U_HEADERS,
          Referer: `${ANIME4UP_BASE_URL}/`,
        },
      },
      5500
    );
    if (!pageRes.ok) return [];
    const html = await pageRes.text();
    const scriptJsonMatch = html.match(/<script[^>]*data-page=["']app["'][^>]*>([\s\S]*?)<\/script>/i);
    const attrJsonMatch =
      html.match(/id=["']app["'][^>]*data-page=["']([^"']+)["']/i) ||
      html.match(/data-page=["'](\{[^"']+\}|&quot;[^"']+)["']/i);
    const rawJsonText = scriptJsonMatch?.[1] || attrJsonMatch?.[1] || '';
    if (!rawJsonText) return [];

    let dataPage: { version?: string; component?: string; props?: { streams?: { data?: MegaMaxStreamTier[] | string } } } | null = null;
    try {
      dataPage = JSON.parse(scriptJsonMatch ? rawJsonText : decodeHtml(rawJsonText));
    } catch {
      try {
        dataPage = JSON.parse(decodeHtml(rawJsonText));
      } catch {
        return [];
      }
    }

    let tiers: MegaMaxStreamTier[] = Array.isArray(dataPage?.props?.streams?.data)
      ? (dataPage!.props!.streams!.data as MegaMaxStreamTier[])
      : [];

    if (tiers.length === 0 && dataPage?.version) {
      const partialRes = await fetchWithTimeout(
        cleanUrl,
        {
          headers: {
            'User-Agent': A4U_HEADERS['User-Agent'],
            Accept: 'text/html, application/xhtml+xml',
            'X-Requested-With': 'XMLHttpRequest',
            'X-Inertia': 'true',
            'X-Inertia-Version': String(dataPage.version),
            'X-Inertia-Partial-Component': String(dataPage.component || 'files/mirror/video'),
            'X-Inertia-Partial-Data': 'streams',
            Referer: cleanUrl,
          },
        },
        5500
      );
      if (partialRes.ok) {
        const partialJson = (await partialRes.json()) as { props?: { streams?: { data?: MegaMaxStreamTier[] | string } } };
        if (Array.isArray(partialJson?.props?.streams?.data)) {
          tiers = partialJson.props.streams.data;
        }
      }
    }

    if (tiers.length === 0) return [];

    const rankedTiers = tiers
      .map((tier) => ({
        tier,
        mapped: mapTierQualityLabel(tier.label || '', fallbackQuality),
      }))
      .sort((a, b) => b.mapped.score - a.mapped.score);

    const luluCandidates: Array<{ link: string; quality: string }> = [];
    const mixdropCandidates: Array<{ link: string; quality: string }> = [];
    const vidmolyCandidates: Array<{ link: string; quality: string }> = [];

    for (const { tier, mapped } of rankedTiers) {
      for (const mirror of Array.isArray(tier.mirrors) ? tier.mirrors : []) {
        const driver = String(mirror?.driver || '').toLowerCase();
        const link = normalizeStreamUrl(String(mirror?.link || ''));
        if (!link) continue;
        if (driver === 'lulustream' || /lulustream|luplaylu/i.test(link)) {
          if (!luluCandidates.some((c) => c.link === link)) {
            luluCandidates.push({ link, quality: mapped.label });
          }
        } else if (driver === 'mixdrop' || /mixdrop|mxdrop/i.test(link)) {
          if (!mixdropCandidates.some((c) => c.link === link)) {
            mixdropCandidates.push({ link, quality: mapped.label });
          }
        } else if (driver === 'vidmoly' || /vidmoly/i.test(link)) {
          if (!vidmolyCandidates.some((c) => c.link === link)) {
            vidmolyCandidates.push({ link, quality: mapped.label });
          }
        }
      }
    }

    const resolveFirstLulu = async (): Promise<WitAnimeResolvedSource | null> => {
      for (const cand of luluCandidates.slice(0, 2)) {
        const hlsUrl = await extractLuluStreamHls(cand.link);
        if (hlsUrl) {
          return {
            id: `${serverId}_hls`,
            label: `${serverLabel} Direct`,
            url: buildMediaProxyPath(hlsUrl, { ref: 'lulustream', fmt: 'hls' }),
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          };
        }
      }
      return null;
    };

    const resolveFirstMixDrop = async (): Promise<WitAnimeResolvedSource | null> => {
      for (const cand of mixdropCandidates.slice(0, 2)) {
        const mp4Url = await extractMixDropMp4(cand.link);
        if (mp4Url) {
          return {
            id: `${serverId}_mp4`,
            label: `${serverLabel} MP4`,
            url: buildMediaProxyPath(mp4Url, { ref: 'mixdrop', fmt: 'mp4' }),
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          };
        }
      }
      return null;
    };

    const [luluSource, mixdropSource] = await Promise.all([resolveFirstLulu(), resolveFirstMixDrop()]);
    const extracted = [luluSource, mixdropSource].filter((x): x is WitAnimeResolvedSource => Boolean(x));

    if (extracted.length === 0 && vidmolyCandidates.length > 0) {
      for (const cand of vidmolyCandidates.slice(0, 2)) {
        const vm = await extractVidmolyHls(cand.link);
        if (!vm.dead && vm.directUrl) {
          extracted.push({
            id: `${serverId}_hls`,
            label: `${serverLabel} Direct`,
            url: vm.directUrl,
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          });
          break;
        }
      }
    }

    if (extracted.length > 0) {
      setDirectCache(cacheKey, extracted, 15 * 60 * 1000);
    }
    return extracted;
  } catch {
    return [];
  }
}

function normalizeFormat(raw: string): string {
  const upper = stripTags(raw).toUpperCase();
  if (upper.includes('MOVIE') || upper.includes('فيلم')) return 'MOVIE';
  if (upper.includes('OVA')) return 'OVA';
  if (upper.includes('ONA')) return 'ONA';
  if (upper.includes('SPECIAL')) return 'SPECIAL';
  return 'TV';
}

function normalizeA4uImage(raw: string): string {
  const clean = decodeHtml(raw);
  try {
    const u = new URL(clean, ANIME4UP_BASE_URL);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      u.protocol === 'https:' &&
      h &&
      h !== 'localhost' &&
      !h.endsWith('.local') &&
      !h.endsWith('.internal') &&
      !hostIsPrivateIp(h)
    ) {
      return u.href;
    }
  } catch {
    // ignore invalid image URL
  }
  return '';
}

export function parseAnime4upSearchHtml(html: string): WitAnimeCatalogEntry[] {
  const out: WitAnimeCatalogEntry[] = [];
  const seen = new Set<string>();

  const cardSplit = html.split(/class="anime-card-container"/i).slice(1);
  for (const chunk of cardSplit) {
    const card = chunk.slice(0, 3200);
    const linkMatch = card.match(/href="https:\/\/animee4up\.com\/anime\/([^"/?#]+)\/?"/i);
    const rawSlug = safeDecodeUri(String(linkMatch?.[1] || '').trim());
    if (!rawSlug || seen.has(rawSlug)) continue;

    const h3Match = card.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const altMatch = card.match(/<img[^>]+alt="([^"]*)"/i);
    const title = stripTags(h3Match?.[1] || '') || decodeHtml(altMatch?.[1] || '') || rawSlug.replace(/-/g, ' ');
    if (!title) continue;

    const imgMatch =
      card.match(/data-image="([^"]+)"/i) ||
      card.match(/<img[^>]+src="([^"]+)"/i);
    const poster = normalizeA4uImage(imgMatch?.[1] || '');

    const typeMatch = card.match(/class="anime-card-type"[^>]*>([\s\S]*?)<\/div>/i);
    const format = normalizeFormat(typeMatch?.[1] || 'TV');

    seen.add(rawSlug);
    out.push({
      slug: `a4u--${rawSlug}`,
      title,
      poster,
      url: `${ANIME4UP_BASE_URL}/anime/${encodeURIComponent(rawSlug)}/`,
      format,
      rating: '',
    });
  }

  return out;
}

export function parseAnime4upEpisodesHtml(html: string): {
  episodes: Array<{ number: number; url: string; isMovie: boolean }>;
  maxPage: number;
  firstEpUrl?: string;
} {
  const epMap = new Map<string, { number: number; url: string; isMovie: boolean }>();
  let firstEpUrl = '';
  const epRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  while ((m = epRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const hrefMatch = attrs.match(/\bhref=["'](https:\/\/animee4up\.com\/episode\/([^"'?#]+)\/?)[^"']*["']/i);
    if (!hrefMatch) continue;

    const fullUrl = hrefMatch[1];
    const rawSeg = safeDecodeUri(hrefMatch[2] || '').replace(/\/+$/, '');
    if (!rawSeg || fullUrl.includes('/feed/')) continue;

    const innerText = stripTags(m[2] || '');
    const ariaLabel = decodeHtml(attrs.match(/\baria-label=["']([^"']*)["']/i)?.[1] || '');
    const titleAttr = decodeHtml(attrs.match(/\btitle=["']([^"']*)["']/i)?.[1] || '');
    const isShortcut = /\banime-first-ep\b/i.test(attrs);
    if (isShortcut && !firstEpUrl) {
      firstEpUrl = fullUrl;
    }

    const labelText = [innerText, ariaLabel, titleAttr].filter(Boolean).join(' ');
    const isMovie = /(?:^|[\s-])(?:فيلم|فلم|movie|film)(?:$|[\s-])/i.test(`${rawSeg} ${labelText}`);
    const epMatch =
      labelText.match(/(?:الحلقة|حلقة|episode|ep)\s*(\d{1,4})(?!\w)/i) ||
      rawSeg.match(/(?:الحلقة|حلقة|episode|ep)[-_\s]*(\d{1,4})(?=$|[-_\s])/i) ||
      innerText.match(/^\s*(\d{1,4})\s*$/) ||
      rawSeg.match(/-(\d{1,4})(?:-مترجمة|-والاخيرة|-الأخيرة)?$/i);
    const num = epMatch ? Number(epMatch[1]) : isMovie ? 1 : 0;

    const normKey = fullUrl.replace(/\/+$/, '');
    const existing = epMap.get(normKey);
    if (!existing) {
      epMap.set(normKey, { number: num, url: fullUrl, isMovie });
    } else {
      if (existing.number <= 0 && num > 0) existing.number = num;
      if (!existing.isMovie && isMovie) existing.isMovie = true;
    }
  }

  let maxPage = 1;
  const pageRe = /(?:\/page\/(\d+)\/|data-max-pages=["'](\d+)["'])/gi;
  let pm: RegExpExecArray | null;
  while ((pm = pageRe.exec(html)) !== null) {
    const p = Number(pm[1] || pm[2]);
    if (Number.isFinite(p) && p > maxPage) maxPage = p;
  }

  return { episodes: [...epMap.values()], maxPage, ...(firstEpUrl ? { firstEpUrl } : {}) };
}

export interface Anime4upServerCandidate {
  id: string;
  hostKey: string;
  token: string;
  label: string;
  quality: string;
  priority: number;
}

export function canonicalA4uHost(rawName: string): { key: string; label: string; priority: number; blocked: boolean } {
  const lower = String(rawName || '').trim().toLowerCase();
  if (!lower) return { key: 'other', label: 'Mirror', priority: 30, blocked: false };
  // anime4up1/2 enforce frame-ancestors 'self'; 4shared and sibnet fail in external embeds
  if (lower.includes('anime4up') || lower.includes('4shared') || lower.includes('sibnet')) {
    return { key: lower.replace(/[^a-z0-9]+/g, ''), label: rawName, priority: 0, blocked: true };
  }
  if (lower.includes('megamax')) {
    const isAlt = /\b2\b/.test(lower);
    return {
      key: 'megamax',
      label: isAlt ? 'MegaMax 2' : 'MegaMax',
      priority: isAlt ? 98 : 100,
      blocked: false,
    };
  }
  if (lower.includes('uqload')) return { key: 'uqload', label: 'Uqload', priority: 95, blocked: false };
  if (lower.includes('lulustream') || lower.includes('luluvdo') || lower.includes('luplaylu') || lower.includes('lulu')) {
    return { key: 'lulustream', label: 'LuluStream', priority: 94, blocked: false };
  }
  if (lower.includes('vidmoly')) return { key: 'vidmoly', label: 'Vidmoly', priority: 93, blocked: false };
  if (
    lower.includes('streamwish') ||
    lower.includes('earnvids') ||
    lower.includes('vidhide') ||
    lower.includes('filelions') ||
    lower.includes('wish')
  ) {
    return { key: 'streamwish', label: rawName.trim() || 'StreamWish', priority: 92, blocked: false };
  }
  if (lower.includes('sendvid')) return { key: 'sendvid', label: 'Sendvid', priority: 91, blocked: false };
  if (lower.includes('mixdrop') || lower.includes('mxdrop') || lower.includes('m1xdrop')) {
    return { key: 'mixdrop', label: 'MixDrop', priority: 90, blocked: false };
  }
  if (lower.includes('mp4upload')) return { key: 'mp4upload', label: 'Mp4upload', priority: 89, blocked: false };
  if (lower.includes('mega')) return { key: 'mega', label: 'Mega', priority: 87, blocked: false };
  if (lower.includes('mail')) return { key: 'mail', label: 'Mail.ru', priority: 85, blocked: false };
  if (lower.includes('google') || lower.includes('gdrive')) return { key: 'google', label: 'Google Drive', priority: 83, blocked: false };
  if (lower.includes('dailymotion')) return { key: 'dailymotion', label: 'Dailymotion', priority: 78, blocked: false };
  if (lower === 'vk' || lower.includes('vk.com')) return { key: 'vk', label: 'VK', priority: 76, blocked: false };
  if (lower === 'ok' || lower.includes('ok.ru')) return { key: 'ok', label: 'OK.ru', priority: 74, blocked: false };
  if (lower.includes('videa')) return { key: 'videa', label: 'Videa', priority: 68, blocked: false };
  if (lower.includes('filemoon')) return { key: 'filemoon', label: 'Filemoon', priority: 64, blocked: false };
  if (lower.includes('voe')) return { key: 'voe', label: 'Voe', priority: 62, blocked: false };
  if (lower.includes('dood') || lower.includes('playmogo')) return { key: 'doodstream', label: 'DoodStream', priority: 60, blocked: false };
  return { key: lower.replace(/[^a-z0-9_-]/g, '') || 'mirror', label: rawName.trim(), priority: 50, blocked: false };
}

function normalizeQualityLabel(raw: string): { label: string; bonus: number } {
  const clean = stripTags(raw);
  const upper = clean.toUpperCase();
  if (upper.includes('4K')) return { label: '4K', bonus: 25 };
  if (upper.includes('FHD') || upper.includes('1080')) return { label: 'FHD', bonus: 40 };
  if (upper.includes('HD') || upper.includes('720')) return { label: 'HD', bonus: 30 };
  if (upper.includes('SD') || upper.includes('480') || upper.includes('360')) return { label: 'SD', bonus: 15 };
  if (clean.includes('متعدد') || upper.includes('MULTI')) return { label: 'MULTI', bonus: 32 };
  return { label: clean ? clean.slice(0, 12) : 'HD', bonus: 20 };
}

function isSafeAnime4upWrapperUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return isSafeMediaProxyUrl(parsed.href);
  } catch {
    return false;
  }
}

export async function extractAnime4upDirectStream(
  wrapperUrl: string,
  referer = `${ANIME4UP_BASE_URL}/`
): Promise<{
  streamUrl: string;
  subtitleTracks: Array<{ label: string; url: string; lang: 'ar' }>;
} | null> {
  const cleanUrl = normalizeStreamUrl(wrapperUrl);
  if (!cleanUrl || !isSafeAnime4upWrapperUrl(cleanUrl)) return null;

  const cacheKey = `a4uwrap::${cleanUrl}`;
  const cached = getDirectCache<{
    streamUrl: string;
    subtitleTracks: Array<{ label: string; url: string; lang: 'ar' }>;
  } | null>(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const res = await fetchWithTimeout(
      cleanUrl,
      {
        headers: {
          'User-Agent': A4U_HEADERS['User-Agent'],
          Referer: referer,
        },
      },
      6500
    );
    if (!res.ok) return null;
    const html = await res.text();
    const streamMatch =
      html.match(/\b(?:const|let|var)\s+streamUrl\s*=\s*["']([^"']+)["']/i) ||
      html.match(/\bstreamUrl\s*=\s*["'](https?:\/\/[^"']+)["']/i);
    const rawStreamUrl = streamMatch?.[1] ? decodeHtml(streamMatch[1]).replace(/\\\//g, '/').trim() : '';
    if (!rawStreamUrl || !/^https:\/\//i.test(rawStreamUrl) || !isSafeMediaProxyUrl(rawStreamUrl)) {
      setDirectCache(cacheKey, null, 5 * 60 * 1000);
      return null;
    }

    const subtitleTracks: Array<{ label: string; url: string; lang: 'ar' }> = [];
    const seenSubs = new Set<string>();
    const subRe = /"file"\s*:\s*"(https?:\\?\/\\?\/[^"]+\.vtt[^"]*)"/gi;
    let sm: RegExpExecArray | null;
    while ((sm = subRe.exec(html)) !== null) {
      const subUrl = sm[1].replace(/\\\//g, '/').trim();
      if (!/^https:\/\//i.test(subUrl) || !isSafeMediaProxyUrl(subUrl) || seenSubs.has(subUrl)) continue;
      seenSubs.add(subUrl);
      subtitleTracks.push({
        label: 'Anime4up · العربية',
        url: subUrl,
        lang: 'ar',
      });
    }

    const extracted = {
      streamUrl: buildMediaProxyPath(rawStreamUrl, { fmt: 'hls' }),
      subtitleTracks: subtitleTracks.slice(0, 3),
    };
    setDirectCache(cacheKey, extracted, 15 * 60 * 1000);
    return extracted;
  } catch {
    return null;
  }
}

export function parseAnime4upServersFromEpisodeHtml(html: string): {
  episodeId: string;
  servers: Anime4upServerCandidate[];
  directWrappers: Anime4upServerCandidate[];
} {
  const epIdMatch = html.match(/(?:const|let|var)\s+episodeId\s*=\s*(\d+)/i);
  const episodeId = epIdMatch?.[1] || '';

  const ulMatch = html.match(/<ul[^>]+id=["']episode-servers["'][^>]*>([\s\S]*?)<\/ul>/i);
  const listHtml = ulMatch?.[1] || '';
  if (!listHtml) return { episodeId, servers: [], directWrappers: [] };

  const out: Anime4upServerCandidate[] = [];
  const directWrappers: Anime4upServerCandidate[] = [];
  const seenIds = new Set<string>();
  const seenWrapperIds = new Set<string>();
  const liRe = /<li\b[^>]*data-watch=["']([a-f0-9]{16,128})["'][^>]*>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;

  while ((m = liRe.exec(listHtml)) !== null) {
    const token = m[1];
    const inner = m[2] || '';
    const nameMatch = inner.match(/class=["']watch-server-name["'][^>]*>([\s\S]*?)<\/bdi>/i);
    const qualMatch = inner.match(/class=["']quality["'][^>]*>([\s\S]*?)<\/span>/i);
    const rawName = stripTags(nameMatch?.[1] || '');
    const lowerName = rawName.trim().toLowerCase();
    const qual = normalizeQualityLabel(qualMatch?.[1] || '');

    // Keep anime4up1/2 separately so we can extract their direct HLS streamUrl + Arabic VTT subtitles
    // without ever emitting their frame-ancestors 'self' HTML wrapper as an iframe.
    if (lowerName.includes('anime4up')) {
      const idxMatch = lowerName.match(/anime4up\s*(\d+)/);
      const num = idxMatch?.[1] || String(directWrappers.length + 1);
      const id = `a4u_s${num}`;
      if (!seenWrapperIds.has(id)) {
        seenWrapperIds.add(id);
        directWrappers.push({
          id,
          hostKey: 'a4udirect',
          token,
          label: `Anime4up S${num} Direct`,
          quality: qual.label === 'MULTI' ? 'FHD' : qual.label,
          priority: 110 - Number(num),
        });
      }
      continue;
    }

    const host = canonicalA4uHost(rawName);
    if (host.blocked) continue;

    const qualIdPart = qual.label.toLowerCase().replace(/[^a-z0-9]/g, '') || 'hd';
    let id = host.label === 'MegaMax 2' ? 'megamax2' : host.key;
    if (seenIds.has(id)) id = `${id}_${qualIdPart}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    out.push({
      id,
      hostKey: host.key,
      token,
      label: host.label,
      quality: qual.label,
      priority: host.priority + qual.bonus,
    });
  }

  out.sort((a, b) => b.priority - a.priority);
  directWrappers.sort((a, b) => b.priority - a.priority);
  return { episodeId, servers: out, directWrappers };
}

async function fetchAnime4upSearch(query: string): Promise<WitAnimeCatalogEntry[]> {
  const clean = String(query || '').trim();
  const key = clean.toLowerCase();
  const cached = searchCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.items;

  const url = clean
    ? `${ANIME4UP_BASE_URL}/?search_param=animes&s=${encodeURIComponent(clean)}`
    : `${ANIME4UP_BASE_URL}/`;
  const res = await fetchWithTimeout(url, { headers: A4U_HEADERS }, 7000);
  if (!res.ok) return [];
  const html = await res.text();
  const items = parseAnime4upSearchHtml(html).slice(0, 36);
  if (items.length > 0) {
    searchCache.set(key, { expiresAt: Date.now() + 20 * 60 * 1000, items });
    pruneCache(searchCache, 120);
  }
  return items;
}

export async function fetchAnime4upCatalogFallback(
  query = '',
  page = 1
): Promise<{ items: WitAnimeCatalogEntry[]; source: 'WitAnime'; page: number; query: string }> {
  const cleanQuery = String(query || '').trim();
  const safePage = Math.max(1, Math.min(20, Number(page) || 1));
  try {
    const items = cleanQuery
      ? await fetchAnime4upSearch(cleanQuery)
      : await fetchAnime4upSearch('');
    return {
      items,
      source: 'WitAnime',
      page: safePage,
      query: cleanQuery,
    };
  } catch {
    return { items: [], source: 'WitAnime', page: safePage, query: cleanQuery };
  }
}

export async function fetchAnime4upDetailFallback(rawSlug: string): Promise<WitAnimeDetail | null> {
  const cleanSlug = String(rawSlug || '').trim().replace(/^a4u--/, '').replace(/^\/+|\/+$/g, '');
  if (!cleanSlug) return null;
  const fullSlug = `a4u--${cleanSlug}`;
  const cached = detailCache.get(fullSlug);
  if (cached && cached.expiresAt > Date.now()) return cached.detail;

  try {
    const res = await fetchWithTimeout(`${ANIME4UP_BASE_URL}/anime/${encodeURIComponent(cleanSlug)}/`, {
      headers: A4U_HEADERS,
    });
    if (!res.ok) return null;
    const html = await res.text();
    const h1 = stripTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
    const title = h1 || cleanSlug.replace(/-/g, ' ');
    const posterMatch = html.match(/<img[^>]+class="[^"]*thumbnail[^"]*"[^>]+src="([^"]+)"/i) ||
      html.match(/property="og:image"[^>]+content="([^"]+)"/i);
    const poster = normalizeA4uImage(posterMatch?.[1] || '');
    const storyMatch = html.match(/class="anime-story"[^>]*>([\s\S]*?)<\/p>/i);
    const overview = stripTags(storyMatch?.[1] || '');
    const parsed = parseAnime4upEpisodesHtml(html);
    const episodes: WitAnimeEpisodeLink[] = parsed.episodes
      .filter((e) => e.number > 0)
      .sort((a, b) => a.number - b.number)
      .map((e) => ({ number: e.number, url: e.url }));
    const maxEp = episodes.length ? episodes[episodes.length - 1].number : 0;
    const format = /(?:فيلم|movie)/i.test(title) ? 'MOVIE' : 'TV';
    const detail: WitAnimeDetail = {
      slug: fullSlug,
      title,
      altTitle: '',
      overview,
      poster,
      backdrop: '',
      genres: [],
      year: '',
      numberOfEpisodes: Math.max(maxEp, episodes.length, parsed.maxPage > 1 ? parsed.maxPage * 40 : 0),
      episodes,
      format,
    };
    detailCache.set(fullSlug, { expiresAt: Date.now() + 6 * 60 * 60 * 1000, detail });
    pruneCache(detailCache, 150);
    return detail;
  } catch {
    return null;
  }
}

function getRobustPageEpisodeBounds(episodes: Array<{ number: number }>): { minEp: number; maxEp: number } {
  const sorted = episodes.map((e) => e.number).filter((n) => n > 0).sort((a, b) => a - b);
  if (!sorted.length) return { minEp: 0, maxEp: 0 };
  // Drop pinned "Episode 1" shortcut at the top of paginated series lists when there's a large jump
  const list = sorted.length > 6 && sorted[1] - sorted[0] > 60 ? sorted.slice(1) : sorted;
  return {
    minEp: list[0],
    maxEp: list[list.length - 1],
  };
}

async function findEpisodePageUrl(
  animeSlug: string,
  episode: number,
  desiredFormat?: string
): Promise<string> {
  const cleanSlug = animeSlug.replace(/^a4u--/, '').replace(/^\/+|\/+$/g, '');
  if (!cleanSlug) return '';
  const baseAnimeUrl = `${ANIME4UP_BASE_URL}/anime/${encodeURIComponent(cleanSlug)}/`;
  const isMovie = desiredFormat === 'MOVIE';

  const pickMatch = (episodes: Array<{ number: number; url: string; isMovie: boolean }>) => {
    if (isMovie) {
      return (
        episodes.find((e) => e.isMovie)?.url ||
        episodes.find((e) => e.number === episode)?.url ||
        (episodes.length === 1 ? episodes[0].url : '')
      );
    }
    return episodes.find((e) => e.number === episode)?.url || '';
  };

  const p1Res = await fetchWithTimeout(baseAnimeUrl, { headers: A4U_HEADERS }, 7000);
  if (!p1Res.ok) return '';
  const p1Html = await p1Res.text();
  const p1 = parseAnime4upEpisodesHtml(p1Html);
  const directHit = pickMatch(p1.episodes);
  if (directHit) return directHit;
  if (isMovie) {
    return p1.firstEpUrl || '';
  }
  if (p1.episodes.length === 0) {
    return episode === 1 && p1.firstEpUrl ? p1.firstEpUrl : '';
  }

  // Low episode numbers (1..48) are listed directly on ?ep_order=asc page 1
  if (episode <= 48) {
    const ascRes = await fetchWithTimeout(`${baseAnimeUrl}?ep_order=asc`, { headers: A4U_HEADERS }, 7000);
    if (ascRes.ok) {
      const ascParsed = parseAnime4upEpisodesHtml(await ascRes.text());
      const ascHit = pickMatch(ascParsed.episodes);
      if (ascHit) return ascHit;
    }
  }

  // Guided binary search across descending paginated pages (e.g. One Piece 26 pages)
  if (p1.maxPage > 1) {
    const { minEp, maxEp } = getRobustPageEpisodeBounds(p1.episodes);
    const perPage = Math.max(24, maxEp > minEp ? Math.min(60, maxEp - minEp + 1) : 48);
    let lo = 2;
    let hi = p1.maxPage;
    let nextProbe =
      maxEp > episode
        ? Math.max(lo, Math.min(hi, Math.floor((maxEp - episode) / perPage) + 1))
        : Math.floor((lo + hi) / 2);

    const visited = new Set<number>();
    for (let step = 0; step < 6 && lo <= hi; step++) {
      const pg = visited.has(nextProbe) ? Math.floor((lo + hi) / 2) : nextProbe;
      if (visited.has(pg) || pg < 2 || pg > p1.maxPage) break;
      visited.add(pg);

      const pgRes = await fetchWithTimeout(`${baseAnimeUrl}page/${pg}/`, { headers: A4U_HEADERS }, 6500);
      if (!pgRes.ok) break;
      const pgParsed = parseAnime4upEpisodesHtml(await pgRes.text());
      const pgHit = pickMatch(pgParsed.episodes);
      if (pgHit) return pgHit;

      const bounds = getRobustPageEpisodeBounds(pgParsed.episodes);
      if (!bounds.maxEp) break;
      if (episode > bounds.maxEp) {
        hi = pg - 1;
      } else if (episode < bounds.minEp) {
        lo = pg + 1;
      } else {
        break;
      }
      nextProbe = Math.floor((lo + hi) / 2);
    }

    if (episode <= 48 && !visited.has(p1.maxPage)) {
      const lastRes = await fetchWithTimeout(`${baseAnimeUrl}page/${p1.maxPage}/`, { headers: A4U_HEADERS }, 6500);
      if (lastRes.ok) {
        const lastHit = pickMatch(parseAnime4upEpisodesHtml(await lastRes.text()).episodes);
        if (lastHit) return lastHit;
      }
    }
  }

  if (episode === 1 && p1.firstEpUrl) {
    return p1.firstEpUrl;
  }

  return '';
}

export async function resolveAnime4upFallbackSources(
  opts: {
    slug?: string;
    title?: string;
    titles?: string[];
    format?: string;
    episode: number;
    prefer?: string;
    refresh?: boolean;
  },
  helpers: {
    buildSearchQueries: (titles: string[]) => string[];
    pickBestCandidate: (
      candidates: Array<{ entry: WitAnimeCatalogEntry; queryIndex: number; rank: number }>,
      targetTitles: string[],
      desiredFormat?: string
    ) => string;
    fetchAniListAltTitles: (title: string) => Promise<string[]>;
  }
): Promise<WitAnimeStreamResult | null> {
  const episode = Math.max(1, Number(opts.episode) || 1);
  const rawSlug = String(opts.slug || '').trim();
  const titles = [
    ...(Array.isArray(opts.titles) ? opts.titles : []),
    ...(opts.title ? [opts.title] : []),
    ...(rawSlug && !rawSlug.startsWith('a4u--') ? [rawSlug.replace(/-/g, ' ')] : []),
  ]
    .map((t) => String(t || '').trim())
    .filter(Boolean);

  let a4uSlug = rawSlug.startsWith('a4u--') ? rawSlug.slice(5) : '';

  if (!a4uSlug && titles.length > 0) {
    const queries = helpers.buildSearchQueries(titles);
    const slugCacheKey = `${queries.map((q) => q.toLowerCase()).join('|')}::${String(opts.format || '').toUpperCase()}`;
    const cachedSlug = slugCache.get(slugCacheKey);
    if (cachedSlug && cachedSlug.expiresAt > Date.now()) {
      a4uSlug = cachedSlug.slug;
    } else {
      const candMap = new Map<string, { entry: WitAnimeCatalogEntry; queryIndex: number; rank: number }>();
      const addEntries = (entries: WitAnimeCatalogEntry[], qi: number) => {
        entries.forEach((entry, rank) => {
          if (!candMap.has(entry.slug)) {
            candMap.set(entry.slug, { entry, queryIndex: qi, rank });
          }
        });
      };

      for (let qi = 0; qi < Math.min(3, queries.length); qi++) {
        const list = await fetchAnime4upSearch(queries[qi]).catch(() => []);
        addEntries(list, qi);
        if (list.length > 0) {
          const quick = helpers.pickBestCandidate([...candMap.values()], titles, opts.format);
          if (quick) {
            a4uSlug = quick.replace(/^a4u--/, '');
            break;
          }
        }
      }

      let effectiveTitles = [...titles];
      if (!a4uSlug && queries[0]) {
        const aniTitles = await helpers.fetchAniListAltTitles(queries[0]).catch(() => []);
        const extra = helpers.buildSearchQueries(aniTitles).filter(
          (q) => !queries.some((existing) => existing.toLowerCase() === q.toLowerCase())
        );
        if (extra.length > 0) {
          effectiveTitles = [...effectiveTitles, ...aniTitles];
          for (let ei = 0; ei < Math.min(2, extra.length); ei++) {
            const list = await fetchAnime4upSearch(extra[ei]).catch(() => []);
            addEntries(list, queries.length + ei);
            const quick = helpers.pickBestCandidate([...candMap.values()], effectiveTitles, opts.format);
            if (quick) {
              a4uSlug = quick.replace(/^a4u--/, '');
              break;
            }
          }
        }
      }

      if (!a4uSlug && candMap.size > 0) {
        a4uSlug = helpers
          .pickBestCandidate([...candMap.values()], effectiveTitles, opts.format)
          .replace(/^a4u--/, '');
      }

      if (a4uSlug) {
        slugCache.set(slugCacheKey, { expiresAt: Date.now() + 24 * 60 * 60 * 1000, slug: a4uSlug });
        pruneCache(slugCache, 400);
      }
    }
  }

  if (!a4uSlug) return null;

  const epCacheKey = `${a4uSlug}::${episode}::${opts.format || ''}`;
  if (opts.refresh) {
    episodeHtmlCache.delete(epCacheKey);
    for (const k of resolvedMirrorCache.keys()) {
      if (k.startsWith(`${epCacheKey}::`)) {
        resolvedMirrorCache.delete(k);
      }
    }
  }
  let epHtml = '';
  let epUrl = '';
  const cachedEp = episodeHtmlCache.get(epCacheKey);
  if (cachedEp && cachedEp.expiresAt > Date.now()) {
    epHtml = cachedEp.html;
    epUrl = cachedEp.epUrl;
  } else {
    epUrl = await findEpisodePageUrl(a4uSlug, episode, opts.format).catch(() => '');
    if (!epUrl) return null;
    const epRes = await fetchWithTimeout(epUrl, { headers: A4U_HEADERS }, 7000).catch(() => null);
    if (!epRes || !epRes.ok) return null;
    epHtml = await epRes.text();
    if (epHtml) {
      episodeHtmlCache.set(epCacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, html: epHtml, epUrl });
      pruneCache(episodeHtmlCache, 150);
    }
  }

  const { episodeId, servers, directWrappers } = parseAnime4upServersFromEpisodeHtml(epHtml);
  if (!episodeId || (servers.length === 0 && directWrappers.length === 0)) return null;

  const preferClean = String(opts.prefer || '').trim().toLowerCase();
  const preferBaseId = preferClean.replace(/_(?:hls|mp4|embed)$/i, '');
  const exactPreferred = preferClean
    ? directWrappers.find((s) => s.id === preferClean) ||
      servers.find((s) => s.id === preferClean) ||
      servers.find((s) => s.id === preferBaseId) ||
      servers.find((s) => s.hostKey === preferClean.split('_')[0])
    : undefined;
  const targets = exactPreferred ? [exactPreferred] : servers;

  const resolveEndpoint = new URL(epUrl);
  resolveEndpoint.searchParams.set('a4sl_media', '1');

  const resolvedMap = new Map<string, WitAnimeResolvedSource>();
  const extraDirectMirrors: WitAnimeResolvedSource[] = [];
  const extractedSubtitles: Array<{ label: string; url: string; lang: 'ar' }> = [];
  const seenSubUrls = new Set<string>();
  const deadMirrorIds = new Set<string>();
  const cleanSources: WitAnimeResolvedSource[] = [];
  const challengeSources: WitAnimeResolvedSource[] = [];
  const seenHosts = new Set<string>();
  const limit = exactPreferred ? 1 : 3;

  // First extract direct ad-free multi-quality HLS streams + synced Arabic VTT subtitles from anime4up1/2
  const wrapperTargets = exactPreferred
    ? exactPreferred.hostKey === 'a4udirect'
      ? [exactPreferred]
      : []
    : directWrappers;

  if (wrapperTargets.length > 0) {
    const wrapperResults = await Promise.all(
      wrapperTargets.map(async (w) => {
        const wCacheKey = `${epCacheKey}::${w.id}`;
        const cachedW = !opts.refresh ? resolvedMirrorCache.get(wCacheKey) : undefined;
        if (cachedW && cachedW.expiresAt > Date.now() && cachedW.source.url) {
          return { cand: w, source: cachedW.source, subtitleTracks: [] as Array<{ label: string; url: string; lang: 'ar' }> };
        }
        try {
          const playRes = await fetchWithTimeout(
            resolveEndpoint.href,
            {
              method: 'POST',
              headers: {
                ...A4U_HEADERS,
                Accept: 'application/json',
                Origin: ANIME4UP_BASE_URL,
                Referer: epUrl,
              },
              body: new URLSearchParams({ ep: episodeId, kind: 'watch', id: w.token }),
            },
            6000
          );
          if (!playRes.ok) return null;
          const playJson = (await playRes.json().catch(() => null)) as { play?: string } | null;
          const wrapUrl = normalizeStreamUrl(String(playJson?.play || ''));
          if (!wrapUrl) return null;
          const direct = await extractAnime4upDirectStream(wrapUrl, epUrl);
          if (!direct?.streamUrl) return null;
          const src: WitAnimeResolvedSource = {
            id: w.id,
            label: w.label,
            url: direct.streamUrl,
            quality: w.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          };
          resolvedMirrorCache.set(wCacheKey, {
            expiresAt: Date.now() + 15 * 60 * 1000,
            source: src,
          });
          pruneCache(resolvedMirrorCache, 400);
          return { cand: w, source: src, subtitleTracks: direct.subtitleTracks };
        } catch {
          return null;
        }
      })
    );

    for (const item of wrapperResults) {
      if (!item) continue;
      resolvedMap.set(item.cand.id, item.source);
      if (!extraDirectMirrors.some((e) => e.id === item.source.id)) {
        extraDirectMirrors.push(item.source);
      }
      cleanSources.push(item.source);
      for (const st of item.subtitleTracks) {
        if (!seenSubUrls.has(st.url)) {
          seenSubUrls.add(st.url);
          extractedSubtitles.push(st);
        }
      }
    }
  }

  const markDead = (mirrorId: string) => {
    deadMirrorIds.add(mirrorId);
    resolvedMirrorCache.set(`${epCacheKey}::dead::${mirrorId}`, {
      expiresAt: Date.now() + 20 * 60 * 1000,
      source: { id: mirrorId, label: mirrorId, url: '', quality: '', mediaType: 'iframe' },
    });
  };

  for (const cand of targets) {
    if (cand.hostKey === 'a4udirect') continue;
    if (!exactPreferred && cleanSources.length >= limit) break;
    const mirrorCacheKey = `${epCacheKey}::${cand.id}`;
    const deadEntry = resolvedMirrorCache.get(`${epCacheKey}::dead::${cand.id}`);
    if (!opts.refresh && (deadEntry?.expiresAt ?? 0) > Date.now()) {
      deadMirrorIds.add(cand.id);
      continue;
    }
    const cachedMirror = !opts.refresh ? resolvedMirrorCache.get(mirrorCacheKey) : undefined;
    if (cachedMirror && cachedMirror.expiresAt > Date.now()) {
      const cachedHls = resolvedMirrorCache.get(`${mirrorCacheKey}_hls`)?.source;
      const cachedMp4 = resolvedMirrorCache.get(`${mirrorCacheKey}_mp4`)?.source;
      const cachedDirects = [cachedHls, cachedMp4].filter((x): x is WitAnimeResolvedSource => Boolean(x));

      if (cachedDirects.length > 0) {
        const embedBackup: WitAnimeResolvedSource = {
          ...cachedMirror.source,
          label: `${cand.label} (Embed)`,
        };
        resolvedMap.set(cand.id, embedBackup);
        for (const dm of cachedDirects) {
          if (dm.id) resolvedMap.set(dm.id, dm);
          if (!extraDirectMirrors.some((e) => e.id === dm.id)) extraDirectMirrors.push(dm);
        }
        if (!seenHosts.has(cand.hostKey) || exactPreferred) {
          if (preferClean === `${cand.id}_mp4` && cachedMp4) {
            cleanSources.push(cachedMp4);
          } else if (preferClean === cand.id && exactPreferred) {
            cleanSources.push(embedBackup);
          } else {
            cleanSources.push(...cachedDirects);
          }
          seenHosts.add(cand.hostKey);
          if (cleanSources.length >= limit && (!exactPreferred || cleanSources.length >= 1)) break;
        }
        continue;
      }

      resolvedMap.set(cand.id, cachedMirror.source);
      if (!seenHosts.has(cand.hostKey) || exactPreferred) {
        cleanSources.push(cachedMirror.source);
        seenHosts.add(cand.hostKey);
        if (cleanSources.length >= limit) break;
      }
      continue;
    }

    if (!exactPreferred && cleanSources.length >= 1 && seenHosts.has(cand.hostKey)) continue;

    try {
      const body = new URLSearchParams({
        ep: episodeId,
        kind: 'watch',
        id: cand.token,
      });
      const playRes = await fetchWithTimeout(
        resolveEndpoint.href,
        {
          method: 'POST',
          headers: {
            ...A4U_HEADERS,
            Accept: 'application/json',
            Origin: ANIME4UP_BASE_URL,
            Referer: epUrl,
          },
          body,
        },
        6500
      );
      if (!playRes.ok) continue;
      const playJson = (await playRes.json()) as { play?: string };
      const playUrl = normalizeStreamUrl(String(playJson?.play || ''));
      if (!playUrl) {
        markDead(cand.id);
        continue;
      }

      if (cand.hostKey === 'mp4upload') {
        if (await isMp4uploadDead(playUrl)) {
          markDead(cand.id);
          continue;
        }
      }

      if (cand.hostKey === 'megamax') {
        const directStreams = await unwrapMegaMaxDirectStreams(playUrl, cand.id, cand.label, cand.quality);
        if (directStreams.length > 0) {
          const normalizedEmbedUrl = normalizeMegaMaxMirrorPageUrl(playUrl) || playUrl;
          const embedBackup: WitAnimeResolvedSource = {
            id: cand.id,
            label: `${cand.label} (Embed)`,
            url: normalizedEmbedUrl,
            quality: cand.quality,
            mediaType: 'iframe',
            referrerPolicy: 'no-referrer',
          };
          resolvedMirrorCache.set(mirrorCacheKey, {
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
            source: embedBackup,
          });
          resolvedMap.set(cand.id, embedBackup);

          for (const dm of directStreams) {
            if (dm.id) {
              resolvedMap.set(dm.id, dm);
              resolvedMirrorCache.set(`${epCacheKey}::${dm.id}`, {
                expiresAt: Date.now() + 20 * 60 * 1000,
                source: dm,
              });
            }
            extraDirectMirrors.push(dm);
          }
          pruneCache(resolvedMirrorCache, 400);

          if (preferClean === `${cand.id}_mp4`) {
            const mp4 = directStreams.find((d) => d.id === `${cand.id}_mp4`);
            cleanSources.push(mp4 || directStreams[0]);
          } else if (preferClean === cand.id && exactPreferred) {
            cleanSources.push(embedBackup);
          } else {
            cleanSources.push(...directStreams);
          }
          seenHosts.add(cand.hostKey);
          if (exactPreferred || cleanSources.length >= limit) break;
          continue;
        }

        const mmStatus = await probeArabicMirrorHealth(playUrl, epUrl);
        if (mmStatus === 'dead') {
          markDead(cand.id);
          continue;
        }
        const embedBackup: WitAnimeResolvedSource = {
          id: cand.id,
          label: cand.label,
          url: playUrl,
          quality: cand.quality,
          mediaType: 'iframe',
          referrerPolicy: 'no-referrer',
        };
        resolvedMirrorCache.set(mirrorCacheKey, {
          expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          source: embedBackup,
        });
        pruneCache(resolvedMirrorCache, 400);
        resolvedMap.set(cand.id, embedBackup);
        if (mmStatus === 'challenge') challengeSources.push(embedBackup);
        else cleanSources.push(embedBackup);
        seenHosts.add(cand.hostKey);
        if (cleanSources.length >= limit) break;
        continue;
      }

      let resolved: WitAnimeResolvedSource = {
        id: cand.id,
        label: cand.label,
        url: playUrl,
        quality: cand.quality,
        mediaType: 'iframe',
        referrerPolicy: 'no-referrer',
      };
      let mirrorHealth: ArabicMirrorHealthStatus = 'ok';

      if (cand.hostKey === 'uqload') {
        const uq = await extractUqloadHls(playUrl);
        if (uq.dead) {
          markDead(cand.id);
          continue;
        }
        if (uq.directUrl) {
          resolved = {
            id: cand.id,
            label: `${cand.label} Direct`,
            url: uq.directUrl,
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          };
        } else {
          mirrorHealth = await probeArabicMirrorHealth(playUrl, epUrl);
        }
      } else if (cand.hostKey === 'vidmoly') {
        const vm = await extractVidmolyHls(playUrl);
        if (vm.dead) {
          markDead(cand.id);
          continue;
        }
        if (vm.directUrl) {
          resolved = {
            id: cand.id,
            label: `${cand.label} Direct`,
            url: vm.directUrl,
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          };
        } else {
          mirrorHealth = await probeArabicMirrorHealth(playUrl, epUrl);
        }
      } else if (cand.hostKey === 'lulustream') {
        const luluHls = await extractLuluStreamHls(playUrl);
        if (luluHls) {
          resolved = {
            id: cand.id,
            label: `${cand.label} Direct`,
            url: buildMediaProxyPath(luluHls, { ref: 'lulustream', fmt: 'hls' }),
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          };
        } else {
          mirrorHealth = await probeArabicMirrorHealth(playUrl, epUrl);
        }
      } else if (cand.hostKey === 'streamwish') {
        const ev = await extractEarnVidsStreamWishHls(playUrl);
        if (ev.dead) {
          markDead(cand.id);
          continue;
        }
        if (ev.directUrl) {
          resolved = {
            id: cand.id,
            label: `${cand.label} Direct`,
            url: ev.directUrl,
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          };
        } else {
          mirrorHealth = await probeArabicMirrorHealth(playUrl, epUrl);
        }
      } else if (cand.hostKey === 'mixdrop') {
        const mdMp4 = await extractMixDropMp4(playUrl);
        if (mdMp4) {
          resolved = {
            id: cand.id,
            label: `${cand.label} MP4`,
            url: buildMediaProxyPath(mdMp4, { ref: 'mixdrop', fmt: 'mp4' }),
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          };
        } else {
          mirrorHealth = await probeArabicMirrorHealth(playUrl, epUrl);
        }
      } else if (cand.hostKey === 'sendvid') {
        const sv = await extractSendvidMp4(playUrl);
        if (sv.dead) {
          markDead(cand.id);
          continue;
        }
        if (sv.directUrl) {
          resolved = {
            id: cand.id,
            label: `${cand.label} Direct`,
            url: sv.directUrl,
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          };
        } else {
          mirrorHealth = await probeArabicMirrorHealth(playUrl, epUrl);
        }
      } else if (cand.hostKey === 'mail') {
        const mailStreams = await extractMailRuStreams(playUrl).catch(() => []);
        if (mailStreams.length > 0) {
          resolved = {
            ...mailStreams[0],
            id: cand.id,
            quality: mailStreams[0].quality || cand.quality,
          };
        } else {
          mirrorHealth = await probeArabicMirrorHealth(playUrl, epUrl);
        }
      } else if (cand.hostKey !== 'mp4upload') {
        mirrorHealth = await probeArabicMirrorHealth(playUrl, epUrl);
      }

      if (mirrorHealth === 'dead') {
        markDead(cand.id);
        continue;
      }

      resolvedMirrorCache.set(mirrorCacheKey, {
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        source: resolved,
      });
      pruneCache(resolvedMirrorCache, 400);
      resolvedMap.set(cand.id, resolved);
      if (mirrorHealth === 'challenge') {
        challengeSources.push(resolved);
      } else {
        cleanSources.push(resolved);
      }
      seenHosts.add(cand.hostKey);
      if (cleanSources.length >= limit) break;
    } catch {
      // try next mirror
    }
  }

  const sources = [...cleanSources, ...challengeSources].slice(0, limit);
  if (sources.length === 0) return null;

  const mirrors: WitAnimeMirrorOption[] = [];
  const pushedMirrorIds = new Set<string>();
  const pushMirror = (m: WitAnimeMirrorOption) => {
    if (!m.id || pushedMirrorIds.has(m.id)) return;
    pushedMirrorIds.add(m.id);
    mirrors.push(m);
  };

  for (const dm of extraDirectMirrors) {
    if (!dm.id) continue;
    pushMirror({
      id: dm.id,
      label: dm.label,
      quality: dm.quality || 'FHD',
      version: 'sub',
      lang: 'ar',
      url: dm.url,
      mediaType: 'video',
      referrerPolicy: dm.referrerPolicy || 'no-referrer',
    });
  }

  for (const s of servers) {
    if (deadMirrorIds.has(s.id)) continue;
    const hlsCached = resolvedMap.get(`${s.id}_hls`) || resolvedMirrorCache.get(`${epCacheKey}::${s.id}_hls`)?.source;
    if (hlsCached) {
      pushMirror({
        id: `${s.id}_hls`,
        label: hlsCached.label,
        quality: hlsCached.quality || s.quality,
        version: 'sub',
        lang: 'ar',
        url: hlsCached.url,
        mediaType: 'video',
        referrerPolicy: hlsCached.referrerPolicy || 'no-referrer',
      });
    }
    const mp4Cached = resolvedMap.get(`${s.id}_mp4`) || resolvedMirrorCache.get(`${epCacheKey}::${s.id}_mp4`)?.source;
    if (mp4Cached) {
      pushMirror({
        id: `${s.id}_mp4`,
        label: mp4Cached.label,
        quality: mp4Cached.quality || s.quality,
        version: 'sub',
        lang: 'ar',
        url: mp4Cached.url,
        mediaType: 'video',
        referrerPolicy: mp4Cached.referrerPolicy || 'no-referrer',
      });
    }
    const cached = resolvedMap.get(s.id) || resolvedMirrorCache.get(`${epCacheKey}::${s.id}`)?.source;
    pushMirror({
      id: s.id,
      label: cached?.label || s.label,
      quality: cached?.quality || s.quality,
      version: 'sub',
      lang: 'ar',
      ...(cached
        ? {
            url: cached.url,
            mediaType: cached.mediaType || 'iframe',
            referrerPolicy: cached.referrerPolicy || 'no-referrer',
          }
        : {}),
    });
  }

  return {
    available: true,
    slug: `a4u--${a4uSlug}`,
    episode,
    watchUrl: epUrl,
    sources,
    mirrors,
    downloads: [],
    subtitleTracks: extractedSubtitles,
  };
}

function canonicalRistoHost(rawUrl: string): { id: string; hostKey: string; label: string; quality: string; priority: number } {
  let host = '';
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    host = '';
  }
  if (host.includes('megamax')) return { id: 'megamax', hostKey: 'megamax', label: 'MegaMax', quality: 'FHD', priority: 100 };
  if (host.includes('uqload')) return { id: 'uqload', hostKey: 'uqload', label: 'Uqload', quality: 'HD', priority: 95 };
  if (host.includes('lulustream') || host.includes('luluvdo') || host.includes('luplaylu')) {
    return { id: 'lulustream', hostKey: 'lulustream', label: 'LuluStream', quality: 'HD', priority: 94 };
  }
  if (host.includes('vidmoly')) return { id: 'vidmoly', hostKey: 'vidmoly', label: 'Vidmoly', quality: 'FHD', priority: 93 };
  if (
    host.includes('streamwish') ||
    host.includes('earnvids') ||
    host.includes('vidhide') ||
    host.includes('filelions')
  ) {
    return { id: 'streamwish', hostKey: 'streamwish', label: 'StreamWish', quality: 'HD', priority: 92 };
  }
  if (host.includes('sendvid')) return { id: 'sendvid', hostKey: 'sendvid', label: 'Sendvid', quality: 'HD', priority: 91 };
  if (host.includes('mixdrop') || host.includes('mxdrop') || host.includes('m1xdrop')) {
    return { id: 'mixdrop', hostKey: 'mixdrop', label: 'MixDrop', quality: 'HD', priority: 90 };
  }
  if (host.includes('mp4upload')) return { id: 'mp4upload', hostKey: 'mp4upload', label: 'Mp4upload', quality: 'HD', priority: 89 };
  if (host.includes('mega.nz')) return { id: 'mega', hostKey: 'mega', label: 'Mega', quality: 'FHD', priority: 97 };
  if (host.includes('mail.ru')) return { id: 'mail', hostKey: 'mail', label: 'Mail.ru', quality: 'HD', priority: 85 };
  if (host.includes('dailymotion')) return { id: 'dailymotion', hostKey: 'dailymotion', label: 'Dailymotion', quality: 'HD', priority: 78 };
  if (host.includes('vk.com')) return { id: 'vk', hostKey: 'vk', label: 'VK', quality: 'HD', priority: 76 };
  if (host.includes('ok.ru')) return { id: 'ok', hostKey: 'ok', label: 'OK.ru', quality: 'FHD', priority: 74 };
  if (host.includes('turbovid')) return { id: 'turbovid', hostKey: 'turbovid', label: 'TurboVid', quality: 'HD', priority: 72 };
  if (host.includes('hgcloud')) return { id: 'hgcloud', hostKey: 'hgcloud', label: 'HGCloud', quality: 'HD', priority: 70 };
  if (host.includes('videa')) return { id: 'videa', hostKey: 'videa', label: 'Videa', quality: 'HD', priority: 68 };
  if (host.includes('filemoon')) return { id: 'filemoon', hostKey: 'filemoon', label: 'Filemoon', quality: 'HD', priority: 64 };
  if (host.includes('voe.')) return { id: 'voe', hostKey: 'voe', label: 'Voe', quality: 'HD', priority: 62 };
  if (host.includes('dood')) return { id: 'dood', hostKey: 'dood', label: 'Dood', quality: 'HD', priority: 60 };
  if (host.includes('listeamed')) return { id: 'listeamed', hostKey: 'listeamed', label: 'Listeamed', quality: 'HD', priority: 15 };
  const shortHost = host.replace(/^www\./, '').split('.')[0] || 'mirror';
  const cleanId = shortHost.replace(/[^a-z0-9_-]/g, '') || 'mirror';
  return {
    id: cleanId,
    hostKey: cleanId,
    label: shortHost.charAt(0).toUpperCase() + shortHost.slice(1),
    quality: 'HD',
    priority: 55,
  };
}

export function parseRistoSearchHtml(html: string): WitAnimeCatalogEntry[] {
  const out: WitAnimeCatalogEntry[] = [];
  const seen = new Set<string>();
  const cardRe =
    /<div\b[^>]*class=["'][^"']*\bMovieItem\b[^"']*["'][^>]*>([\s\S]{0,2200}?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = cardRe.exec(html)) !== null) {
    const block = m[1] || '';
    const hrefMatch = block.match(/href=["'](https:\/\/ristoanime\.cc\/(series|anime|movies?)\/([^"'?#]+)\/?)["']/i);
    const fullUrl = hrefMatch?.[1] || '';
    const rawSeg = String(hrefMatch?.[3] || '').replace(/\/+$/, '');
    if (!fullUrl || !rawSeg || seen.has(rawSeg)) continue;
    const h4Match = block.match(/<h4[^>]*>([\s\S]*?)<\/h4>/i) || block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const title = stripTags(h4Match?.[1] || '') || safeDecodeUri(rawSeg).replace(/-/g, ' ');
    if (!title) continue;
    const imgMatch = block.match(/url\((https?:\/\/[^)]+)\)|src=["'](https?:\/\/[^"']+)["']/i);
    const poster = normalizeA4uImage(imgMatch?.[1] || imgMatch?.[2] || '');
    const catText = stripTags(block.match(/class=["']categorySpan["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
    const format = /movie|فلم|فيلم/i.test(`${catText} ${title}`) ? 'MOVIE' : 'TV';
    seen.add(rawSeg);
    out.push({
      slug: `risto--${rawSeg}`,
      title,
      poster,
      url: fullUrl,
      format,
      rating: '',
    });
  }
  return out;
}

export function parseRistoEpisodesHtml(html: string): {
  episodes: Array<{ number: number; url: string; isMovie: boolean }>;
  maxPage: number;
} {
  const epMap = new Map<string, { number: number; url: string; isMovie: boolean }>();
  const re = /<a\b[^>]*href=["'](https:\/\/ristoanime\.cc\/([^"'?#]+)\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const url = m[1];
    const seg = safeDecodeUri(m[2] || '');
    const text = stripTags(m[3] || '');
    if (
      !seg ||
      seg.startsWith('series/') ||
      seg.startsWith('anime/') ||
      seg.startsWith('wp-') ||
      seg.startsWith('genre') ||
      seg.startsWith('type') ||
      seg.startsWith('status') ||
      seg.startsWith('season') ||
      seg.includes('/page/') ||
      ['movies', 'time', 'views', 'filtering', 'contactus', 'dmca', 'witanime', 'anime4up'].includes(seg.toLowerCase())
    ) {
      continue;
    }
    const labelText = `${seg} ${text}`;
    const isMovie = /(?:^|[\s-])(?:فيلم|فلم|movie|film)(?:$|[\s-])/i.test(labelText);
    const epMatch =
      text.match(/(?:الحلقة|حلقة|episode|ep)\s*(\d{1,4})(?!\w)/i) ||
      seg.match(/(?:الحلقة|حلقة|episode|ep)[-_\s]*(\d{1,4})(?=$|[-_\s])/i);
    if (!epMatch && !isMovie) continue;
    const num = epMatch ? Number(epMatch[1]) : 1;
    const key = url.replace(/\/+$/, '');
    if (!epMap.has(key)) {
      epMap.set(key, { number: num, url, isMovie });
    }
  }
  let maxPage = 1;
  const pageRe = /\/page\/(\d+)\//gi;
  let pm: RegExpExecArray | null;
  while ((pm = pageRe.exec(html)) !== null) {
    const p = Number(pm[1]);
    if (Number.isFinite(p) && p > maxPage && p <= 80) maxPage = p;
  }
  return { episodes: [...epMap.values()], maxPage };
}

export function parseRistoWatchServers(html: string): WitAnimeResolvedSource[] {
  const out: WitAnimeResolvedSource[] = [];
  const seenUrls = new Set<string>();
  const usedIds = new Set<string>();
  const pushUrl = (rawUrl: string) => {
    const clean = decodeHtml(String(rawUrl || '').trim());
    if (!clean || seenUrls.has(clean) || !isEmbeddableStreamUrl(clean)) return;
    seenUrls.add(clean);
    const host = canonicalRistoHost(clean);
    let id = host.id;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${host.id}${suffix++}`;
    }
    usedIds.add(id);
    out.push({
      id,
      label: host.label,
      url: clean,
      quality: host.quality,
      mediaType: 'iframe',
      referrerPolicy: 'no-referrer',
    });
  };

  const watchRe = /<li\b[^>]*data-watch=["']([^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = watchRe.exec(html)) !== null) {
    pushUrl(m[1]);
  }
  if (out.length === 0) {
    const iframeRe = /<iframe\b[^>]*src=["']([^"']+)["']/gi;
    while ((m = iframeRe.exec(html)) !== null) {
      pushUrl(m[1]);
    }
  }
  return out;
}

async function resolveRistoAnimeFallbackSources(
  opts: {
    slug?: string;
    title?: string;
    titles?: string[];
    format?: string;
    episode: number;
    prefer?: string;
  },
  helpers: {
    buildSearchQueries: (titles: string[]) => string[];
    pickBestCandidate: (
      candidates: Array<{ entry: WitAnimeCatalogEntry; queryIndex: number; rank: number }>,
      targetTitles: string[],
      desiredFormat?: string
    ) => string;
    fetchAniListAltTitles: (title: string) => Promise<string[]>;
  }
): Promise<WitAnimeStreamResult | null> {
  const episode = Math.max(1, Number(opts.episode) || 1);
  const rawSlug = String(opts.slug || '').trim();
  const titles = [
    ...(Array.isArray(opts.titles) ? opts.titles : []),
    ...(opts.title ? [opts.title] : []),
  ]
    .map((t) => String(t || '').trim())
    .filter(Boolean);

  let ristoSeg = rawSlug.startsWith('risto--') ? rawSlug.slice(7) : '';
  let matchedRistoUrl = '';

  if (!ristoSeg && titles.length > 0) {
    const queries = helpers.buildSearchQueries(titles);
    const candMap = new Map<string, { entry: WitAnimeCatalogEntry; queryIndex: number; rank: number }>();
    const addEntries = (entries: WitAnimeCatalogEntry[], qi: number) => {
      entries.forEach((entry, rank) => {
        if (!candMap.has(entry.slug)) {
          candMap.set(entry.slug, { entry, queryIndex: qi, rank });
        }
      });
    };

    for (let qi = 0; qi < Math.min(2, queries.length); qi++) {
      const url = `${RISTOANIME_BASE_URL}/?s=${encodeURIComponent(queries[qi])}`;
      const res = await fetchWithTimeout(url, { headers: A4U_HEADERS }, 6500).catch(() => null);
      if (!res || !res.ok) continue;
      const entries = parseRistoSearchHtml(await res.text());
      addEntries(entries, qi);
      if (entries.length > 0) {
        const picked = helpers.pickBestCandidate([...candMap.values()], titles, opts.format);
        if (picked.startsWith('risto--')) {
          ristoSeg = picked.slice(7);
          matchedRistoUrl = candMap.get(picked)?.entry.url || '';
          break;
        }
      }
    }

    if (!ristoSeg && candMap.size === 0 && queries[0]) {
      const aniTitles = await helpers.fetchAniListAltTitles(queries[0]).catch(() => []);
      const extra = helpers.buildSearchQueries(aniTitles).filter(
        (q) => !queries.some((existing) => existing.toLowerCase() === q.toLowerCase())
      );
      if (extra[0]) {
        const res = await fetchWithTimeout(
          `${RISTOANIME_BASE_URL}/?s=${encodeURIComponent(extra[0])}`,
          { headers: A4U_HEADERS },
          6500
        ).catch(() => null);
        if (res?.ok) {
          addEntries(parseRistoSearchHtml(await res.text()), queries.length);
          const picked = helpers.pickBestCandidate([...candMap.values()], [...titles, ...aniTitles], opts.format);
          if (picked.startsWith('risto--')) {
            ristoSeg = picked.slice(7);
            matchedRistoUrl = candMap.get(picked)?.entry.url || '';
          }
        }
      }
    }

    if (!ristoSeg && candMap.size > 0) {
      const picked = helpers.pickBestCandidate([...candMap.values()], titles, opts.format);
      if (picked.startsWith('risto--')) {
        ristoSeg = picked.slice(7);
        matchedRistoUrl = candMap.get(picked)?.entry.url || '';
      }
    }
  }

  if (!ristoSeg) return null;

  const ensureTrailingSlash = (raw: string) => (raw.endsWith('/') ? raw : `${raw}/`);
  const candidateSeriesUrls = matchedRistoUrl
    ? [ensureTrailingSlash(matchedRistoUrl)]
    : (opts.format === 'MOVIE'
        ? ['movie', 'movies', 'series', 'anime']
        : ['series', 'anime', 'movie', 'movies']
      ).map((section) => `${RISTOANIME_BASE_URL}/${section}/${ristoSeg}/`);

  let effectiveSeriesUrl = '';
  let seriesHtml = '';
  for (const candidateUrl of candidateSeriesUrls) {
    const seriesRes = await fetchWithTimeout(candidateUrl, { headers: A4U_HEADERS }, 6500).catch(() => null);
    if (seriesRes && seriesRes.ok) {
      effectiveSeriesUrl = candidateUrl;
      seriesHtml = await seriesRes.text();
      break;
    }
  }
  if (!effectiveSeriesUrl || !seriesHtml) return null;
  const p1 = parseRistoEpisodesHtml(seriesHtml);
  const pickEp = (eps: Array<{ number: number; url: string; isMovie: boolean }>) =>
    opts.format === 'MOVIE'
      ? eps.find((e) => e.isMovie)?.url || eps.find((e) => e.number === episode)?.url || (eps.length === 1 ? eps[0].url : '')
      : eps.find((e) => e.number === episode)?.url || '';

  let epUrl = pickEp(p1.episodes);
  if (!epUrl && p1.maxPage > 1) {
    const pagesToCheck = Math.min(3, p1.maxPage);
    for (let pg = 2; pg <= pagesToCheck; pg++) {
      const pgRes = await fetchWithTimeout(`${effectiveSeriesUrl}page/${pg}/`, { headers: A4U_HEADERS }, 6000).catch(() => null);
      if (!pgRes?.ok) break;
      epUrl = pickEp(parseRistoEpisodesHtml(await pgRes.text()).episodes);
      if (epUrl) break;
    }
  }
  if (!epUrl) return null;

  const watchUrl = epUrl.includes('?') ? `${epUrl}&watch=1` : `${epUrl}?watch=1`;
  const watchRes = await fetchWithTimeout(watchUrl, { headers: A4U_HEADERS }, 6500).catch(() => null);
  if (!watchRes || !watchRes.ok) return null;
  const parsedSources = parseRistoWatchServers(await watchRes.text());
  if (parsedSources.length === 0) return null;

  const sortedParsed = [...parsedSources].sort(
    (a, b) => canonicalRistoHost(b.url).priority - canonicalRistoHost(a.url).priority
  );
  const preferClean = String(opts.prefer || '').trim().toLowerCase();
  const preferBaseId = preferClean.replace(/_(?:hls|mp4)$/i, '');
  const preferred = preferClean
    ? sortedParsed.find(
        (s) =>
          s.id === preferClean ||
          s.id === preferBaseId ||
          s.id?.startsWith(preferClean.split('_')[0] || preferClean)
      )
    : undefined;
  const candidatePool = preferred ? [preferred] : sortedParsed;
  const cleanEnriched: WitAnimeResolvedSource[] = [];
  const challengeEnriched: WitAnimeResolvedSource[] = [];
  const deadIds = new Set<string>();
  const extraDirects: WitAnimeResolvedSource[] = [];

  for (const src of candidatePool) {
    let nextSrc = { ...src };
    let health: ArabicMirrorHealthStatus = 'ok';
    const srcId = src.id || '';

    if (srcId.startsWith('megamax')) {
      const directs = await unwrapMegaMaxDirectStreams(src.url, srcId, src.label, src.quality || 'FHD');
      if (directs.length > 0) {
        extraDirects.push(...directs);
        if (preferClean === `${srcId}_mp4`) {
          const mp4 = directs.find((d) => d.id === `${srcId}_mp4`);
          cleanEnriched.push(mp4 || directs[0]);
        } else {
          cleanEnriched.push(...directs);
        }
        if (preferred || cleanEnriched.length >= 3) break;
        continue;
      }
      health = await probeArabicMirrorHealth(src.url, watchUrl);
    } else if (srcId.startsWith('mp4upload')) {
      if (await isMp4uploadDead(src.url)) {
        deadIds.add(srcId);
        continue;
      }
    } else if (srcId.startsWith('uqload')) {
      const uq = await extractUqloadHls(src.url);
      if (uq.dead) {
        deadIds.add(srcId);
        continue;
      }
      if (uq.directUrl) {
        nextSrc = {
          ...src,
          label: `${src.label} Direct`,
          url: uq.directUrl,
          mediaType: 'video',
        };
      } else {
        health = await probeArabicMirrorHealth(src.url, watchUrl);
      }
    } else if (srcId.startsWith('vidmoly')) {
      const vm = await extractVidmolyHls(src.url);
      if (vm.dead) {
        deadIds.add(srcId);
        continue;
      }
      if (vm.directUrl) {
        nextSrc = {
          ...src,
          label: `${src.label} Direct`,
          url: vm.directUrl,
          mediaType: 'video',
        };
      } else {
        health = await probeArabicMirrorHealth(src.url, watchUrl);
      }
    } else if (srcId.startsWith('lulustream')) {
      const luluHls = await extractLuluStreamHls(src.url);
      if (luluHls) {
        nextSrc = {
          ...src,
          label: `${src.label} Direct`,
          url: buildMediaProxyPath(luluHls, { ref: 'lulustream', fmt: 'hls' }),
          mediaType: 'video',
        };
      } else {
        health = await probeArabicMirrorHealth(src.url, watchUrl);
      }
    } else if (srcId.startsWith('streamwish')) {
      const ev = await extractEarnVidsStreamWishHls(src.url);
      if (ev.dead) {
        deadIds.add(srcId);
        continue;
      }
      if (ev.directUrl) {
        nextSrc = {
          ...src,
          label: `${src.label} Direct`,
          url: ev.directUrl,
          mediaType: 'video',
        };
      } else {
        health = await probeArabicMirrorHealth(src.url, watchUrl);
      }
    } else if (srcId.startsWith('mixdrop')) {
      const mdMp4 = await extractMixDropMp4(src.url);
      if (mdMp4) {
        nextSrc = {
          ...src,
          label: `${src.label} MP4`,
          url: buildMediaProxyPath(mdMp4, { ref: 'mixdrop', fmt: 'mp4' }),
          mediaType: 'video',
        };
      } else {
        health = await probeArabicMirrorHealth(src.url, watchUrl);
      }
    } else if (srcId.startsWith('sendvid')) {
      const sv = await extractSendvidMp4(src.url);
      if (sv.dead) {
        deadIds.add(srcId);
        continue;
      }
      if (sv.directUrl) {
        nextSrc = {
          ...src,
          label: `${src.label} Direct`,
          url: sv.directUrl,
          mediaType: 'video',
        };
      } else {
        health = await probeArabicMirrorHealth(src.url, watchUrl);
      }
    } else if (srcId.startsWith('mail')) {
      const mailStreams = await extractMailRuStreams(src.url).catch(() => []);
      if (mailStreams.length > 0) {
        nextSrc = {
          ...mailStreams[0],
          id: src.id,
          quality: mailStreams[0].quality || src.quality,
        };
      } else {
        health = await probeArabicMirrorHealth(src.url, watchUrl);
      }
    } else {
      health = await probeArabicMirrorHealth(src.url, watchUrl);
    }

    if (health === 'dead') {
      if (srcId) deadIds.add(srcId);
      continue;
    }

    if (health === 'challenge') challengeEnriched.push(nextSrc);
    else cleanEnriched.push(nextSrc);

    if (preferred || cleanEnriched.length >= 3) break;
  }

  const enrichedSources = [...cleanEnriched, ...challengeEnriched].slice(0, preferred ? 1 : 3);
  if (enrichedSources.length === 0) return null;
  const enrichedById = new Map(enrichedSources.map((s) => [s.id, s]));

  const mirrors: WitAnimeMirrorOption[] = [];
  const seenMirrorIds = new Set<string>();
  for (const dm of extraDirects) {
    if (!dm.id || seenMirrorIds.has(dm.id)) continue;
    seenMirrorIds.add(dm.id);
    mirrors.push({
      id: dm.id,
      label: dm.label,
      quality: dm.quality || 'FHD',
      version: 'sub',
      lang: 'ar',
      url: dm.url,
      mediaType: 'video',
      referrerPolicy: dm.referrerPolicy || 'no-referrer',
    });
  }
  for (const orig of sortedParsed) {
    if (!orig.id || deadIds.has(orig.id) || seenMirrorIds.has(orig.id)) continue;
    seenMirrorIds.add(orig.id);
    const s = enrichedById.get(orig.id) || orig;
    mirrors.push({
      id: s.id || 'mirror',
      label: s.label,
      quality: s.quality || 'HD',
      version: 'sub',
      lang: 'ar',
      url: s.url,
      mediaType: s.mediaType || 'iframe',
      referrerPolicy: s.referrerPolicy || 'no-referrer',
    });
  }

  return {
    available: true,
    slug: `risto--${ristoSeg}`,
    episode,
    watchUrl,
    sources: enrichedSources,
    mirrors,
    downloads: [],
    subtitleTracks: [],
  };
}

function sanitizeArabicSlug(rawSlug: string): string {
  const clean = String(rawSlug || '').trim().replace(/^\/+|\/+$/g, '');
  if (!clean || clean.includes('..') || clean.includes('/') || clean.includes('\\')) return '';
  if (clean.startsWith('a4u--')) {
    const inner = clean.slice(5);
    return inner && /^[a-z0-9_-]+$/i.test(inner) ? clean : '';
  }
  if (clean.startsWith('risto--')) {
    const inner = clean.slice(7);
    return inner && /^[a-z0-9%_-]+$/i.test(inner) ? clean : '';
  }
  return '';
}

export async function resolveArabicAnimeSources(opts: {
  slug?: string;
  title?: string;
  titles?: string[];
  kind?: 'Film' | 'Series' | 'Anime';
  format?: string;
  season?: number;
  episode?: number;
  year?: string;
  prefer?: string;
  refresh?: boolean;
}): Promise<WitAnimeStreamResult> {
  if (opts.kind === 'Film' || opts.kind === 'Series') {
    return resolveArabicFilmSeriesSources(
      {
        slug: opts.slug,
        title: opts.title,
        titles: opts.titles,
        kind: opts.kind,
        season: opts.season,
        episode: opts.episode,
        year: opts.year,
        prefer: opts.prefer,
        refresh: opts.refresh,
      },
      {
        extractMixDropMp4,
        extractVidmolyHls,
        extractSendvidMp4,
        extractUqloadHls,
        extractLuluStreamHls,
        extractEarnVidsStreamWishHls,
        isMp4uploadDead,
        probeArabicMirrorHealth,
      }
    );
  }
  const episode = Math.max(1, Number(opts.episode) || 1);
  const cleanSlug = sanitizeArabicSlug(opts.slug || '');
  const preferServer = String(opts.prefer || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  const candidateTitles = [
    ...(Array.isArray(opts.titles) ? opts.titles : []),
    ...(opts.title ? [opts.title] : []),
  ]
    .map((t) => String(t || '').trim())
    .filter(Boolean);

  if (!cleanSlug && candidateTitles.length === 0) {
    return {
      available: false,
      slug: '',
      episode,
      watchUrl: ANIME4UP_BASE_URL,
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      reason: 'Anime title is required for Arabic streams.',
    };
  }

  const cacheKey = cleanSlug
    ? `${cleanSlug}::${episode}::${preferServer || 'auto'}`
    : `${candidateTitles[0].toLowerCase()}::${String(opts.format || '').toUpperCase()}::${episode}::${preferServer || 'auto'}`;

  if (!opts.refresh) {
    const cached = arabicResultCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() && cached.result.available) {
      return cached.result;
    }
  } else {
    const slugInner = cleanSlug.replace(/^(?:a4u|risto)--/, '');
    if (slugInner) {
      episodeHtmlCache.delete(`${slugInner}::${episode}::${opts.format || ''}`);
    }
  }

  const existingFlight = inFlightArabicSources.get(cacheKey);
  if (existingFlight) return existingFlight;

  const flight = (async (): Promise<WitAnimeStreamResult> => {
    const resolved =
      (!cleanSlug.startsWith('risto--')
        ? await resolveAnime4upFallbackSources(
            {
              slug: cleanSlug,
              title: opts.title,
              titles: candidateTitles,
              format: opts.format,
              episode,
              prefer: preferServer,
              refresh: opts.refresh,
            },
            {
              buildSearchQueries,
              pickBestCandidate: pickBestWitAnimeCandidate,
              fetchAniListAltTitles: fetchAniListAltTitlesForQuery,
            }
          ).catch(() => null)
        : null) ||
      (!cleanSlug.startsWith('a4u--')
        ? await resolveRistoAnimeFallbackSources(
            {
              slug: cleanSlug,
              title: opts.title,
              titles: candidateTitles,
              format: opts.format,
              episode,
              prefer: preferServer,
            },
            {
              buildSearchQueries,
              pickBestCandidate: pickBestWitAnimeCandidate,
              fetchAniListAltTitles: fetchAniListAltTitlesForQuery,
            }
          ).catch(() => null)
        : null);

    if (resolved && resolved.available && resolved.sources.length > 0) {
      const exp = Date.now() + 15 * 60 * 1000;
      arabicResultCache.set(cacheKey, { expiresAt: exp, result: resolved });
      if (resolved.slug) {
        arabicResultCache.set(
          `${resolved.slug}::${episode}::${preferServer || 'auto'}`,
          { expiresAt: exp, result: resolved }
        );
      }
      pruneCache(arabicResultCache, 160);
      return resolved;
    }

    return {
      available: false,
      slug: cleanSlug,
      episode,
      watchUrl: ANIME4UP_BASE_URL,
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      reason: preferServer
        ? `Requested Arabic mirror (${preferServer}) is unavailable for episode ${episode}.`
        : `Arabic hardsub mirrors are not available yet for episode ${episode}.`,
    };
  })();

  inFlightArabicSources.set(cacheKey, flight);
  try {
    return await flight;
  } finally {
    inFlightArabicSources.delete(cacheKey);
  }
}

const ARABIC_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export async function handleArabicAnimeSourcesRequest(url: URL): Promise<Response> {
  const slug = String(url.searchParams.get('slug') || '').trim();
  const title = String(url.searchParams.get('title') || '').trim().slice(0, 200);
  const titlesParam = url.searchParams
    .getAll('titles')
    .map((t) => String(t || '').trim().slice(0, 200))
    .filter(Boolean);
  const rawKind = String(url.searchParams.get('kind') || '').trim();
  const kind: 'Film' | 'Series' | 'Anime' =
    rawKind === 'Film' || rawKind === 'Series' ? rawKind : 'Anime';
  const format = String(url.searchParams.get('format') || '').trim().toUpperCase();
  const year = String(url.searchParams.get('year') || '').trim().slice(0, 10);
  const prefer = String(url.searchParams.get('prefer') || '').trim().slice(0, 32);
  const season = Math.max(1, Math.min(200, Number(url.searchParams.get('season')) || 1));
  const episode = Math.max(1, Math.min(5000, Number(url.searchParams.get('episode')) || 1));
  const refresh = url.searchParams.get('refresh') === '1';

  if (!slug && !title && !titlesParam.length) {
    return Response.json(
      { error: 'slug or title parameter is required.' },
      { status: 400, headers: ARABIC_CORS_HEADERS }
    );
  }

  const result = await resolveArabicAnimeSources({
    slug,
    title,
    titles: titlesParam.slice(0, 6),
    kind,
    format,
    year,
    season,
    episode,
    prefer,
    refresh,
  });

  const maxAge = kind === 'Film' || kind === 'Series' ? 180 : 600;
  return Response.json(result, {
    headers: {
      ...ARABIC_CORS_HEADERS,
      'Cache-Control': result.available ? `public, max-age=${maxAge}` : 'no-store',
    },
  });
}

