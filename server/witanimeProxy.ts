export const WITANIME_BASE_URL = 'https://witanime.site';

export interface WitAnimeCatalogEntry {
  slug: string;
  title: string;
  poster: string;
  url: string;
  format: string;
  rating: string;
  latestEpisode?: number;
}

export interface WitAnimeEpisodeLink {
  number: number;
  url: string;
}

export interface WitAnimeDetail {
  slug: string;
  title: string;
  altTitle: string;
  overview: string;
  poster: string;
  backdrop: string;
  genres: string[];
  year: string;
  numberOfEpisodes: number;
  episodes: WitAnimeEpisodeLink[];
  format: string;
}

export interface WitAnimeResolvedSource {
  id?: string;
  label: string;
  url: string;
  quality?: string;
  mediaType?: 'iframe' | 'video';
  referrerPolicy?: 'no-referrer' | 'origin' | 'strict-origin-when-cross-origin';
  sandbox?: boolean | string;
}

export interface WitAnimeMirrorOption {
  id: string;
  label: string;
  quality: string;
  version: string;
  lang: string;
  url?: string;
  mediaType?: 'iframe' | 'video';
  referrerPolicy?: 'no-referrer' | 'origin' | 'strict-origin-when-cross-origin';
}

export interface WitAnimeResolvedSubtitle {
  label: string;
  url: string;
  lang: 'ar';
}

export interface WitAnimeStreamResult {
  available: boolean;
  slug: string;
  episode: number;
  watchUrl: string;
  sources: WitAnimeResolvedSource[];
  mirrors?: WitAnimeMirrorOption[];
  downloads: WitAnimeResolvedSource[];
  subtitleTracks: WitAnimeResolvedSubtitle[];
  blockedByAntiBot?: boolean;
  statusCode?: number;
  reason?: string;
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const COMMON_SEC_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_UA,
  'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
  'Sec-Ch-Ua': '"Not/A)Brand";v="8", "Chromium";v="126", "Google Chrome";v="126"',
  'Sec-Ch-Ua-Mobile': '?0',
  'Sec-Ch-Ua-Platform': '"Windows"',
};

const DEFAULT_HEADERS: Record<string, string> = {
  ...COMMON_SEC_HEADERS,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
};

const catalogCache = new Map<string, { expiresAt: number; items: WitAnimeCatalogEntry[] }>();
const detailCache = new Map<string, { expiresAt: number; detail: WitAnimeDetail }>();
const sourcesCache = new Map<string, { expiresAt: number; result: WitAnimeStreamResult }>();
const slugCache = new Map<string, { expiresAt: number; slug: string }>();
const inFlightSources = new Map<string, Promise<WitAnimeStreamResult>>();
const inFlightSlugLookups = new Map<
  string,
  Promise<{ slug: string; rateLimited?: boolean; statusCode?: number }>
>();
interface CachedEpisodeManifest {
  expiresAt: number;
  watchUrl: string;
  csrfToken: string;
  cookies: string;
  players: unknown;
  subtitleTracks: WitAnimeResolvedSubtitle[];
}
interface ManifestFetchOutcome {
  manifest?: CachedEpisodeManifest;
  rateLimited?: boolean;
  statusCode?: number;
  reason?: string;
}
const inFlightManifests = new Map<string, Promise<ManifestFetchOutcome>>();
const resolvedMirrorsByEpisode = new Map<
  string,
  { expiresAt: number; mirrors: Map<string, WitAnimeResolvedSource> }
>();
const episodeManifestCache = new Map<string, CachedEpisodeManifest>();
let watchCooldownUntil = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

export function decodeHtmlEntities(raw: string): string {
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
  return decodeHtmlEntities(String(raw || '').replace(/<[^>]*>/g, ' '));
}

function normalizeWitAnimeImage(raw: string): string {
  const clean = decodeHtmlEntities(raw);
  try {
    const u = new URL(clean, WITANIME_BASE_URL);
    if (u.protocol === 'https:' && (u.hostname === 'images.witanime.site' || u.hostname.endsWith('.witanime.site'))) {
      return u.href;
    }
  } catch {
    // ignore invalid image URL
  }
  return '';
}

function normalizeAnimeFormat(raw: string): string {
  const upper = stripTags(raw).toUpperCase();
  if (upper.includes('MOVIE') || upper.includes('فيلم')) return 'MOVIE';
  if (upper.includes('OVA')) return 'OVA';
  if (upper.includes('ONA')) return 'ONA';
  if (upper.includes('SPECIAL')) return 'SPECIAL';
  return 'TV';
}

function parseBrowseCardsFromHtml(html: string): WitAnimeCatalogEntry[] {
  const out: WitAnimeCatalogEntry[] = [];
  const seen = new Set<string>();

  const previewCardRe =
    /<a\b[^>]*data-preview="https:\/\/witanime\.site\/preview\/anime\/([^"/?#]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = previewCardRe.exec(html)) !== null) {
    const slug = String(m[1] || '').trim();
    const inner = m[2] || '';
    if (!slug || seen.has(slug)) continue;

    const imgMatch = inner.match(/<img[^>]+src="([^"]+)"/i);
    const altMatch = inner.match(/<img[^>]+alt="([^"]*)"/i);
    const h3Match = inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const title = stripTags(h3Match?.[1] || '') || decodeHtmlEntities(altMatch?.[1] || '') || slug.replace(/-/g, ' ');
    const poster = normalizeWitAnimeImage(imgMatch?.[1] || '');

    const badgeMatch = inner.match(/rounded-md[^>]*>([^<]+)</i);
    const format = normalizeAnimeFormat(badgeMatch?.[1] || 'TV');

    const ratingMatch = inner.match(/<\/svg>\s*([0-9]+(?:\.[0-9]+)?)\s*<\/span>/i);
    const ratingNum = ratingMatch ? Number(ratingMatch[1]) : NaN;
    const rating = Number.isFinite(ratingNum) && ratingNum > 0 && ratingNum <= 10 ? ratingNum.toFixed(1) : '';

    seen.add(slug);
    out.push({
      slug,
      title,
      poster,
      url: `${WITANIME_BASE_URL}/anime/${encodeURIComponent(slug)}`,
      format,
      rating,
    });
  }

  return out;
}

function parseHomepageCardsFromHtml(html: string): WitAnimeCatalogEntry[] {
  const out = parseBrowseCardsFromHtml(html);
  const seen = new Set(out.map((item) => item.slug));

  const watchCardRe =
    /<a\b[^>]*href="https:\/\/witanime\.site\/watch\/([^"/?#]+)\/(\d+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = watchCardRe.exec(html)) !== null) {
    const slug = String(m[1] || '').trim();
    const epNum = Math.max(1, Number(m[2]) || 1);
    const inner = m[3] || '';
    if (!slug || seen.has(slug)) continue;

    const imgMatch = inner.match(/<img[^>]+src="([^"]+)"/i);
    const altMatch = inner.match(/<img[^>]+alt="([^"]*)"/i);
    const h3Match = inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const title = stripTags(h3Match?.[1] || '') || decodeHtmlEntities(altMatch?.[1] || '') || slug.replace(/-/g, ' ');
    const poster = normalizeWitAnimeImage(imgMatch?.[1] || '');
    if (!poster) continue;

    seen.add(slug);
    out.push({
      slug,
      title,
      poster,
      url: `${WITANIME_BASE_URL}/anime/${encodeURIComponent(slug)}`,
      format: 'TV',
      rating: '',
      latestEpisode: epNum,
    });
  }

  const topRowRe =
    /<div[^>]*group\/row[^>]*>([\s\S]{0,2200}?)<a[^>]+href="https:\/\/witanime\.site\/anime\/([^"/?#]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]{0,1600}?)<\/div>\s*<\/div>/gi;
  while ((m = topRowRe.exec(html)) !== null) {
    const slug = String(m[2] || '').trim();
    if (!slug || seen.has(slug)) continue;
    const block = `${m[1]}${m[3]}${m[4]}`;
    const posterMatch = block.match(/https:\/\/images\.witanime\.site\/posters\/[a-z0-9]+\.[a-z]+/i);
    const poster = normalizeWitAnimeImage(posterMatch?.[0] || '');
    const title = stripTags(m[3] || '') || slug.replace(/-/g, ' ');
    if (!title) continue;
    seen.add(slug);
    out.push({
      slug,
      title,
      poster,
      url: `${WITANIME_BASE_URL}/anime/${encodeURIComponent(slug)}`,
      format: 'TV',
      rating: '',
    });
  }

  return out;
}

export async function fetchWitAnimeCatalog(
  query = '',
  page = 1
): Promise<{
  items: WitAnimeCatalogEntry[];
  source: 'WitAnime';
  page: number;
  query: string;
  rateLimited?: boolean;
  statusCode?: number;
}> {
  const cleanQuery = String(query || '').trim();
  const safePage = Math.max(1, Math.min(20, Number(page) || 1));
  const cacheKey = `${cleanQuery.toLowerCase()}::${safePage}`;

  const cached = catalogCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { items: cached.items, source: 'WitAnime', page: safePage, query: cleanQuery };
  }

  let items: WitAnimeCatalogEntry[] = [];
  let fetchedOk = false;
  let rateLimited = false;
  let lastStatusCode: number | undefined;

  if (cleanQuery) {
    const params = new URLSearchParams({ search: cleanQuery, sort: 'popular' });
    if (safePage > 1) params.set('page', String(safePage));
    const searchUrl = `${WITANIME_BASE_URL}/browse?${params.toString()}`;
    let res = await fetchWithTimeout(searchUrl, { headers: DEFAULT_HEADERS });
    if (res.status === 429) {
      await sleep(950);
      res = await fetchWithTimeout(searchUrl, { headers: DEFAULT_HEADERS });
    }
    lastStatusCode = res.status;
    if (res.ok) {
      fetchedOk = true;
      const html = await res.text();
      items = parseBrowseCardsFromHtml(html);
    } else if (res.status === 429 || res.status === 403 || res.status >= 500) {
      rateLimited = true;
    }
  } else if (safePage === 1) {
    const [homeRes, browseRes] = await Promise.allSettled([
      fetchWithTimeout(`${WITANIME_BASE_URL}/`, { headers: DEFAULT_HEADERS }),
      fetchWithTimeout(`${WITANIME_BASE_URL}/browse?page=1`, { headers: DEFAULT_HEADERS }),
    ]);

    const combined: WitAnimeCatalogEntry[] = [];
    const seen = new Set<string>();
    if (homeRes.status === 'fulfilled') {
      lastStatusCode = homeRes.value.status;
      if (homeRes.value.ok) {
        fetchedOk = true;
        const homeHtml = await homeRes.value.text();
        for (const entry of parseHomepageCardsFromHtml(homeHtml)) {
          if (!seen.has(entry.slug)) {
            seen.add(entry.slug);
            combined.push(entry);
          }
        }
      } else if (homeRes.value.status === 429 || homeRes.value.status === 403 || homeRes.value.status >= 500) {
        rateLimited = true;
      }
    }
    if (browseRes.status === 'fulfilled') {
      if (!fetchedOk) lastStatusCode = browseRes.value.status;
      if (browseRes.value.ok) {
        fetchedOk = true;
        rateLimited = false;
        if (combined.length < 18) {
          const browseHtml = await browseRes.value.text();
          for (const entry of parseBrowseCardsFromHtml(browseHtml)) {
            if (!seen.has(entry.slug)) {
              seen.add(entry.slug);
              combined.push(entry);
            }
          }
        }
      } else if (!fetchedOk && (browseRes.value.status === 429 || browseRes.value.status === 403 || browseRes.value.status >= 500)) {
        rateLimited = true;
      }
    }
    items = combined;
  } else {
    const params = new URLSearchParams({ page: String(safePage) });
    const res = await fetchWithTimeout(`${WITANIME_BASE_URL}/browse?${params.toString()}`, {
      headers: DEFAULT_HEADERS,
    });
    lastStatusCode = res.status;
    if (res.ok) {
      fetchedOk = true;
      const html = await res.text();
      items = parseBrowseCardsFromHtml(html);
    } else if (res.status === 429 || res.status === 403 || res.status >= 500) {
      rateLimited = true;
    }
  }

  const sliced = items.slice(0, 36);
  if (fetchedOk) {
    catalogCache.set(cacheKey, { expiresAt: Date.now() + 20 * 60 * 1000, items: sliced });
    pruneCache(catalogCache, 160);
  }

  return {
    items: sliced,
    source: 'WitAnime',
    page: safePage,
    query: cleanQuery,
    ...(rateLimited ? { rateLimited: true, statusCode: lastStatusCode } : {}),
  };
}

function sanitizeSlug(rawSlug: string): string {
  const clean = String(rawSlug || '').trim().replace(/^\/+|\/+$/g, '');
  if (!clean || !/^[a-z0-9][a-z0-9-]*$/i.test(clean)) return '';
  return clean;
}

export async function fetchWitAnimeDetail(rawSlug: string): Promise<WitAnimeDetail | null> {
  const slug = sanitizeSlug(rawSlug);
  if (!slug) return null;

  const cached = detailCache.get(slug);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.detail;
  }

  const res = await fetchWithTimeout(`${WITANIME_BASE_URL}/anime/${encodeURIComponent(slug)}`, {
    headers: DEFAULT_HEADERS,
  });
  if (!res.ok) return null;
  const html = await res.text();

  let ldSeries: Record<string, any> | null = null;
  const ldRe = /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch: RegExpExecArray | null;
  while ((ldMatch = ldRe.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(ldMatch[1]);
      if (parsed && (parsed['@type'] === 'TVSeries' || parsed['@type'] === 'Movie' || parsed.name)) {
        ldSeries = parsed;
        break;
      }
    } catch {
      // ignore invalid JSON-LD block
    }
  }

  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = stripTags(ldSeries?.name || h1Match?.[1] || '') || slug.replace(/-/g, ' ');
  const altTitle = stripTags(ldSeries?.alternateName || '');
  const overview = stripTags(ldSeries?.description || '');

  const posterMatch = html.match(/https:\/\/images\.witanime\.site\/posters\/[a-z0-9]+\.[a-z]+/i);
  const bannerMatch = html.match(/https:\/\/images\.witanime\.site\/banners\/[a-z0-9]+\.[a-z]+/i);
  const poster = normalizeWitAnimeImage(posterMatch?.[0] || '');
  const backdrop = normalizeWitAnimeImage(ldSeries?.image || bannerMatch?.[0] || '');

  const genresRaw = Array.isArray(ldSeries?.genre) ? ldSeries.genre : [];
  const genres = genresRaw.map((g: unknown) => stripTags(String(g || ''))).filter(Boolean);

  const yearMatch = String(ldSeries?.startDate || '').match(/\d{4}/);
  const year = yearMatch ? yearMatch[0] : '';

  const epMap = new Map<number, string>();
  const epRe = new RegExp(
    `href="(https:\\/\\/witanime\\.site\\/watch\\/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\/(\\d+))"`,
    'gi'
  );
  let epMatch: RegExpExecArray | null;
  while ((epMatch = epRe.exec(html)) !== null) {
    const epNum = Math.max(1, Number(epMatch[2]) || 1);
    if (!epMap.has(epNum)) {
      epMap.set(epNum, epMatch[1]);
    }
  }

  const episodes: WitAnimeEpisodeLink[] = [...epMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([number, url]) => ({ number, url }));

  const ldCount = Number(ldSeries?.numberOfEpisodes) || 0;
  const maxEp = episodes.length ? episodes[episodes.length - 1].number : 0;
  const numberOfEpisodes = Math.max(ldCount, maxEp, episodes.length);
  const format = ldSeries?.['@type'] === 'Movie' ? 'MOVIE' : 'TV';

  const detail: WitAnimeDetail = {
    slug,
    title,
    altTitle,
    overview,
    poster,
    backdrop,
    genres,
    year,
    numberOfEpisodes,
    episodes,
    format,
  };

  detailCache.set(slug, { expiresAt: Date.now() + 15 * 60 * 1000, detail });
  pruneCache(detailCache, 100);
  return detail;
}

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
  }
  return false;
}

function isSafeExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    return !isPrivateOrDisallowedHost(u.hostname);
  } catch {
    return false;
  }
}

function isYonaPlayHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'yonaplay.net' ||
    h.endsWith('.yonaplay.net') ||
    h === 'yonaplay.org' ||
    h.endsWith('.yonaplay.org')
  );
}

function isDotplayHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'dotplay.net' ||
    h.endsWith('.dotplay.net') ||
    h === 'dotplay.org' ||
    h.endsWith('.dotplay.org')
  );
}

function isDirectVideoFileUrl(url: string): boolean {
  return /\.(mp4|webm|m3u8)(\?|#|$)/i.test(url) || url.includes('archive.org/download/');
}

function updateCookieJar(jar: Map<string, string>, setCookies: string[] | string | undefined): void {
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  for (const raw of list) {
    const first = raw.split(';')[0]?.trim();
    if (!first) continue;
    const eq = first.indexOf('=');
    if (eq > 0) {
      jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
    }
  }
}

function updateCookieJarFromHeaders(jar: Map<string, string>, headers: Headers): void {
  const rawSetCookies: string[] =
    typeof (headers as any).getSetCookie === 'function'
      ? ((headers as any).getSetCookie() as string[])
      : headers.get('set-cookie')
        ? [String(headers.get('set-cookie'))]
        : [];
  updateCookieJar(jar, rawSetCookies);
}

function formatCookieJar(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

interface WitHttpSession {
  request: (
    method: 'GET' | 'POST',
    pathAndQuery: string,
    headers: Record<string, string>,
    timeoutMs?: number
  ) => Promise<{
    status: number;
    location: string;
    body: string;
  }>;
  getCookies: () => string;
  close: () => void;
}

async function createWitAnimeSession(initialCookies?: string): Promise<WitHttpSession> {
  const jar = new Map<string, string>();
  if (initialCookies) {
    for (const part of initialCookies.split(';')) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        jar.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
      }
    }
  }
  const isNodeRuntime =
    typeof process !== 'undefined' && Boolean(process.versions && process.versions.node);

  if (isNodeRuntime) {
    try {
      const http2Mod = await import('node:http2');
      const client = http2Mod.connect(WITANIME_BASE_URL);
      client.on('error', () => {
        // swallow transient socket errors; individual requests handle timeouts/rejections
      });

      return {
        request: (method, pathAndQuery, headers, timeoutMs = 6500) =>
          new Promise((resolve, reject) => {
            const h2Headers: Record<string, string> = {
              ':method': method,
              ':path': pathAndQuery,
            };
            for (const [k, v] of Object.entries(headers)) {
              if (v) h2Headers[k.toLowerCase()] = v;
            }
            const cookieStr = formatCookieJar(jar);
            if (cookieStr) h2Headers['cookie'] = cookieStr;

            const req = client.request(h2Headers);
            let resStatus = 0;
            let resLocation = '';
            const chunks: Buffer[] = [];
            let settled = false;

            const timer = setTimeout(() => {
              if (!settled) {
                settled = true;
                try {
                  req.close();
                } catch {
                  // ignore
                }
                reject(new Error('WitAnime HTTP/2 request timed out'));
              }
            }, timeoutMs);

            req.on('response', (resHeaders) => {
              resStatus = Number(resHeaders[':status'] || 0);
              resLocation = String(resHeaders['location'] || '');
              updateCookieJar(jar, resHeaders['set-cookie']);
            });
            req.on('data', (chunk: Buffer) => {
              chunks.push(chunk);
            });
            req.on('end', () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              resolve({
                status: resStatus,
                location: resLocation,
                body: Buffer.concat(chunks).toString('utf8'),
              });
            });
            req.on('error', (err) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              reject(err);
            });
            req.end();
          }),
        getCookies: () => formatCookieJar(jar),
        close: () => {
          try {
            client.close();
          } catch {
            // ignore
          }
        },
      };
    } catch {
      // Fall back to fetch transport if http2 is unavailable
    }
  }

  return {
    request: async (method, pathAndQuery, headers, timeoutMs = 6500) => {
      const target = new URL(pathAndQuery, WITANIME_BASE_URL).href;
      const hdrs: Record<string, string> = { ...headers };
      const cookieStr = formatCookieJar(jar);
      if (cookieStr) hdrs['Cookie'] = cookieStr;

      const res = await fetchWithTimeout(
        target,
        {
          method,
          headers: hdrs,
          redirect: 'manual',
        },
        timeoutMs
      );
      updateCookieJarFromHeaders(jar, res.headers);
      const body = await res.text();
      return {
        status: res.status,
        location: res.headers.get('location') || '',
        body,
      };
    },
    getCookies: () => formatCookieJar(jar),
    close: () => {},
  };
}

function base64ToUint8Array(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeBase64Utf8(b64: string): string {
  const bytes = base64ToUint8Array(b64);
  return new TextDecoder().decode(bytes);
}

async function decryptYonaPlayAesGcm(b64Data: string, key: string): Promise<string> {
  const raw = base64ToUint8Array(b64Data);
  if (raw.byteLength <= 28) return '';
  const iv = raw.slice(0, 12);
  const tag = raw.slice(12, 28);
  const ct = raw.slice(28);
  const combined = new Uint8Array(ct.byteLength + tag.byteLength);
  combined.set(ct);
  combined.set(tag, ct.byteLength);

  const keyBytes = new TextEncoder().encode(key);
  const shaKey = await crypto.subtle.digest('SHA-256', keyBytes);
  const cryptoKey = await crypto.subtle.importKey('raw', shaKey, { name: 'AES-GCM' }, false, ['decrypt']);
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, combined);
  return new TextDecoder().decode(decrypted).trim();
}

async function unwrapDotplayDirectUrl(dotplayEmbedUrl: string, refererOrigin: string): Promise<string> {
  const u = new URL(dotplayEmbedUrl);
  if (!isDotplayHost(u.hostname)) return '';

  const jar = new Map<string, string>();
  const pageRes = await fetchWithTimeout(
    dotplayEmbedUrl,
    {
      headers: {
        ...COMMON_SEC_HEADERS,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: `${refererOrigin}/`,
      },
    },
    6000
  );
  if (!pageRes.ok) return '';
  updateCookieJarFromHeaders(jar, pageRes.headers);
  const html = await pageRes.text();

  const codeMatch =
    html.match(/window\.embedCode\s*=\s*["']([^"']+)["']/) ||
    u.pathname.match(/\/embed\/([a-z0-9]+)/i);
  const tokenMatch = html.match(/window\.embedToken\s*=\s*["']([^"']+)["']/);
  const code = codeMatch?.[1] || '';
  if (!code) return '';

  const apiUrl = `${u.origin}/api.php?code=${encodeURIComponent(code)}`;
  const apiHeaders: Record<string, string> = {
    ...COMMON_SEC_HEADERS,
    Accept: 'application/json',
    Referer: dotplayEmbedUrl,
  };
  const cookie = formatCookieJar(jar);
  if (cookie) apiHeaders['Cookie'] = cookie;
  if (tokenMatch?.[1]) apiHeaders['X-Embed-Token'] = tokenMatch[1];

  const apiRes = await fetchWithTimeout(apiUrl, { headers: apiHeaders }, 5500);
  if (!apiRes.ok) return '';
  const data = (await apiRes.json()) as { success?: boolean; video_url?: string };
  if (!data?.success || !data?.video_url) return '';

  let decoded = '';
  try {
    decoded = decodeBase64Utf8(data.video_url).split('|')[0]?.trim() || '';
  } catch {
    return '';
  }
  return isSafeExternalHttpsUrl(decoded) ? decoded : '';
}

async function unwrapYonaPlayEmbed(yonaEmbedUrl: string): Promise<WitAnimeResolvedSource[]> {
  const u = new URL(yonaEmbedUrl);
  if (!isYonaPlayHost(u.hostname)) return [];

  const jar = new Map<string, string>();
  const pageRes = await fetchWithTimeout(
    yonaEmbedUrl,
    {
      headers: {
        ...COMMON_SEC_HEADERS,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: `${WITANIME_BASE_URL}/`,
      },
    },
    6000
  );
  if (!pageRes.ok) return [];
  updateCookieJarFromHeaders(jar, pageRes.headers);
  await pageRes.text();

  const postYona = async (endpoint: string, body: Record<string, unknown>) => {
    const hdrs: Record<string, string> = {
      ...COMMON_SEC_HEADERS,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      Origin: u.origin,
      Referer: yonaEmbedUrl,
    };
    const cookie = formatCookieJar(jar);
    if (cookie) hdrs['Cookie'] = cookie;
    const res = await fetchWithTimeout(
      `${u.origin}/api/${endpoint}`,
      {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify(body),
      },
      5500
    );
    updateCookieJarFromHeaders(jar, res.headers);
    if (!res.ok) return null;
    return (await res.json()) as any;
  };

  const init = await postYona('init-session.php', {});
  if (!init?.success || !init?.c || !init?.k) return [];

  const manifest = await postYona('sources.php', { code: init.c });
  if (!manifest?.success || !manifest?.qualities) return [];

  const pickedServers: Array<{ qk: string; srv: any }> = [];
  const qualKeys = ['fhd', 'hd', '4k', 'sd', ...Object.keys(manifest.qualities)];
  const seenKeys = new Set<string>();

  for (const qk of qualKeys) {
    if (seenKeys.has(qk)) continue;
    seenKeys.add(qk);
    const grp = manifest.qualities?.[qk];
    const servers = Array.isArray(grp?.servers) ? grp.servers : [];
    for (const srv of servers) {
      if (!srv?.token) continue;
      pickedServers.push({ qk, srv });
      if (pickedServers.length >= 3) break;
    }
    if (pickedServers.length >= 3) break;
  }

  const resolvedCandidates = await Promise.all(
    pickedServers.map(async ({ qk, srv }): Promise<WitAnimeResolvedSource | null> => {
      try {
        const dec = await postYona('api.php', {
          code: init.c,
          token: srv.token,
          key: init.k,
        });
        if (!dec?.success || !dec?.d) return null;

        const resolvedUrl = await decryptYonaPlayAesGcm(dec.d, String(init.k)).catch(() => '');
        if (!resolvedUrl || !isSafeExternalHttpsUrl(resolvedUrl)) return null;

        const parsed = new URL(resolvedUrl);
        if (isDotplayHost(parsed.hostname)) {
          const directMp4 = await unwrapDotplayDirectUrl(resolvedUrl, u.origin).catch(() => '');
          if (directMp4) {
            // Verify archive.org / direct MP4 isn't 403/404 before handing it to <video>
            const probeOk = await fetchWithTimeout(
              directMp4,
              { method: 'HEAD', headers: { ...COMMON_SEC_HEADERS } },
              3000
            )
              .then((r) => r.status >= 200 && r.status < 400)
              .catch(() => false);
            if (probeOk) {
              return {
                id: 'yonaplay',
                label: `YonaPlay · ${stripTags(srv.name || 'MP4')}`,
                url: directMp4,
                quality: qk.toUpperCase(),
                mediaType: 'video',
                referrerPolicy: 'no-referrer',
              };
            }
          }
          return null;
        }

        if (!dec.r) {
          return {
            id: 'yonaplay',
            label: stripTags(srv.name || 'YonaPlay'),
            url: resolvedUrl,
            quality: qk.toUpperCase(),
            mediaType: isDirectVideoFileUrl(resolvedUrl) ? 'video' : 'iframe',
            referrerPolicy: 'no-referrer',
          };
        }
        return null;
      } catch {
        return null;
      }
    })
  );

  const valid = resolvedCandidates.filter(Boolean) as WitAnimeResolvedSource[];
  // Prefer fast CDN / embed servers over rate-throttled archive.org MP4 downloads when both exist
  valid.sort((a, b) => {
    const aSlow = a.url.includes('archive.org/') ? 1 : 0;
    const bSlow = b.url.includes('archive.org/') ? 1 : 0;
    return aSlow - bSlow;
  });
  if (valid.length > 0) {
    return valid.slice(0, 1);
  }
  // If internal mirrors failed (e.g. archive.org 403), embed YonaPlay player directly as iframe
  return [
    {
      id: 'yonaplay',
      label: 'YonaPlay',
      url: yonaEmbedUrl,
      quality: 'HD',
      mediaType: 'iframe',
      referrerPolicy: 'origin',
    },
  ];
}

function extractSeasonNumber(raw: string): number {
  const s = ` ${String(raw || '').toLowerCase()} `;
  const ordinalMatch = s.match(/\b(\d+)(?:st|nd|rd|th)\s+season\b/);
  if (ordinalMatch) return Number(ordinalMatch[1]);
  const seasonMatch = s.match(/\b(?:season|part|cour)\s*(\d+)\b/);
  if (seasonMatch) return Number(seasonMatch[1]);
  const romanMatch = s.match(/\b(ii|iii|iv|v)\b/);
  if (romanMatch) {
    const map: Record<string, number> = { ii: 2, iii: 3, iv: 4, v: 5 };
    return map[romanMatch[1]] || 0;
  }
  const trailingNum = s.trim().match(/\s([2-9])$/);
  if (trailingNum) return Number(trailingNum[1]);
  return 0;
}

const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'and',
  'or',
  'in',
  'on',
  'to',
  'no',
  'wa',
  'ni',
  'wo',
  'e',
  'tv',
  'season',
  'part',
  'movie',
  'the',
]);

function normalizeTitleForCompare(raw: string): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\((?:tv|ona|ova|movie|special)\)/gi, ' ')
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeTitle(raw: string): string[] {
  return normalizeTitleForCompare(raw)
    .split(' ')
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

export function scoreCandidateTitle(
  candidate: WitAnimeCatalogEntry,
  targetTitles: string[],
  desiredFormat?: string
): number {
  const candNorm = normalizeTitleForCompare(candidate.title);
  const candSlugNorm = normalizeTitleForCompare(candidate.slug.replace(/-/g, ' '));
  const candTokens = new Set([...tokenizeTitle(candidate.title), ...tokenizeTitle(candidate.slug.replace(/-/g, ' '))]);
  const candSeason = extractSeasonNumber(`${candidate.title} ${candidate.slug.replace(/-/g, ' ')}`);
  const isSpecial =
    /\b(ova|ona|special|recap|summary|chibi)\b/i.test(`${candidate.title} ${candidate.slug}`) ||
    candidate.format === 'OVA' ||
    candidate.format === 'SPECIAL';

  let bestScore = -1000;

  for (const target of targetTitles) {
    const targetNorm = normalizeTitleForCompare(target);
    if (!targetNorm) continue;

    let score = 0;
    if (candNorm === targetNorm || candSlugNorm === targetNorm) {
      score += 1000;
    } else if (candNorm.includes(targetNorm) || targetNorm.includes(candNorm)) {
      const ratio = Math.min(candNorm.length, targetNorm.length) / Math.max(candNorm.length, targetNorm.length);
      score += 220 * ratio;
    }

    const tTokens = tokenizeTitle(target);
    if (tTokens.length && candTokens.size) {
      let overlap = 0;
      for (const tok of tTokens) {
        if (candTokens.has(tok)) {
          overlap++;
        } else {
          // Handle concatenated vs split romaji like "mahoutsukai" vs "mahou tsukai"
          const joinedCand = [...candTokens].join('');
          if (tok.length >= 5 && joinedCand.includes(tok)) overlap += 0.8;
        }
      }
      const unionSize = new Set([...tTokens, ...candTokens]).size || 1;
      const coverage = overlap / tTokens.length;
      const jaccard = overlap / unionSize;
      score += coverage * 260 + jaccard * 200;
    }

    const targetSeason = extractSeasonNumber(target);
    if (targetSeason >= 2) {
      if (candSeason === targetSeason) score += 260;
      else if (candSeason === 0) score -= 240;
      else score -= 320;
    } else {
      if (candSeason >= 2) score -= 240;
    }

    if (desiredFormat === 'MOVIE') {
      if (candidate.format === 'MOVIE') score += 160;
      else score -= 120;
    } else if (desiredFormat && desiredFormat !== 'OVA' && desiredFormat !== 'SPECIAL') {
      if (isSpecial && !/\b(ova|ona|special)\b/i.test(target)) score -= 220;
      if (candidate.format === 'MOVIE' && !/\bmovie\b/i.test(target)) score -= 140;
    }

    if (score > bestScore) bestScore = score;
  }

  return bestScore;
}

export function pickBestWitAnimeCandidate(
  candidates: Array<{ entry: WitAnimeCatalogEntry; queryIndex: number; rank: number }>,
  targetTitles: string[],
  desiredFormat?: string
): string {
  if (!candidates.length) return '';

  const scored = candidates
    .map(({ entry, queryIndex, rank }) => {
      const baseScore = scoreCandidateTitle(entry, targetTitles, desiredFormat);
      return { entry, queryIndex, rank, baseScore };
    })
    .sort((a, b) => b.baseScore - a.baseScore || a.queryIndex - b.queryIndex || a.rank - b.rank);

  if (scored[0] && scored[0].baseScore >= 85) {
    return scored[0].entry.slug;
  }

  // Fallback for English titles ("Attack on Titan" -> "Shingeki no Kyojin", "Demon Slayer" -> "Kimetsu no Yaiba")
  // where WitAnime's own search endpoint already returned the matching anime with zero shared Romaji words.
  const rankedBySearch = candidates
    .map(({ entry, queryIndex, rank }) => {
      const isSpecial =
        /\b(ova|ona|special|recap|summary|chibi)\b/i.test(`${entry.title} ${entry.slug}`) ||
        entry.format === 'OVA' ||
        entry.format === 'SPECIAL';
      const candSeason = extractSeasonNumber(`${entry.title} ${entry.slug.replace(/-/g, ' ')}`);
      const targetSeasons = targetTitles.map(extractSeasonNumber).filter((n) => n >= 2);
      const wantedSeason = targetSeasons[0] || 0;
      const baseScore = scoreCandidateTitle(entry, targetTitles, desiredFormat);

      let trustScore = baseScore + Math.max(0, 130 - queryIndex * 25 - rank * 18);
      if (wantedSeason >= 2) {
        if (candSeason === wantedSeason) trustScore += 200;
        else trustScore -= 240;
      } else if (candSeason >= 2) {
        trustScore -= 220;
      }
      if (desiredFormat === 'MOVIE' && entry.format !== 'MOVIE') trustScore -= 140;
      if (desiredFormat && desiredFormat !== 'OVA' && desiredFormat !== 'SPECIAL' && isSpecial) trustScore -= 220;

      return { entry, trustScore, baseScore };
    })
    .sort((a, b) => b.trustScore - a.trustScore);

  const fallbackWinner = rankedBySearch[0];
  if (fallbackWinner && fallbackWinner.trustScore >= 75) {
    return fallbackWinner.entry.slug;
  }
  return '';
}

export function buildSearchQueries(rawTitles: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (q: string) => {
    const clean = String(q || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const t of rawTitles) {
    const clean = String(t || '').trim();
    if (!clean || /^[\u3000-\u9fff\uff00-\uffef\s!?.]+$/.test(clean)) {
      // Skip pure Japanese/CJK scripts since WitAnime uses Romaji/English/Arabic slugs
      continue;
    }
    const noParen = clean.replace(/\((?:TV|ONA|OVA|Movie|Special)\)/gi, '').trim();
    push(noParen);
    const noPunct = noParen.replace(/[,:!?.]+/g, ' ').replace(/\s+/g, ' ').trim();
    push(noPunct);
    if (noParen.includes(':')) {
      const prefix = noParen.split(':')[0]?.trim() || '';
      if (prefix.length >= 4) push(prefix);
    }
    if (noParen.includes(' - ')) {
      const prefix = noParen.split(' - ')[0]?.trim() || '';
      if (prefix.length >= 4) push(prefix);
    }
    const noSeason = noPunct
      .replace(/\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+|final\s+season)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (noSeason.length >= 4) push(noSeason);
  }

  return out.slice(0, 5);
}

async function fetchAniListAltTitlesForQuery(rawTitle: string): Promise<string[]> {
  const search = String(rawTitle || '').trim();
  if (!search) return [];
  try {
    const res = await fetchWithTimeout(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          query: `query ($search: String) {
            Page(page: 1, perPage: 3) {
              media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
                title { romaji english }
                synonyms
              }
            }
          }`,
          variables: { search },
        }),
      },
      3500
    );
    if (!res.ok) return [];
    const json = (await res.json()) as any;
    const rows = Array.isArray(json?.data?.Page?.media) ? json.data.Page.media : [];
    const out: string[] = [];
    for (const m of rows.slice(0, 2)) {
      if (m?.title?.romaji) out.push(String(m.title.romaji));
      if (m?.title?.english) out.push(String(m.title.english));
    }
    return [...new Set(out.map((s) => s.trim()).filter(Boolean))];
  } catch {
    return [];
  }
}

async function resolveWitAnimeSlugFromTitles(
  titles: string[],
  desiredFormat?: string
): Promise<{ slug: string; rateLimited?: boolean; statusCode?: number }> {
  const queries = buildSearchQueries(titles);
  if (!queries.length) return { slug: '' };

  const slugCacheKey = `${queries.map((q) => q.toLowerCase()).join('|')}::${String(desiredFormat || '').toUpperCase()}`;
  const cachedSlug = slugCache.get(slugCacheKey);
  if (cachedSlug && cachedSlug.expiresAt > Date.now()) {
    return { slug: cachedSlug.slug };
  }
  const singleTitleKey = `${queries[0].toLowerCase()}::${String(desiredFormat || '').toUpperCase()}`;
  const cachedSingle = slugCache.get(singleTitleKey);
  if (cachedSingle && cachedSingle.expiresAt > Date.now()) {
    return { slug: cachedSingle.slug };
  }

  const existingLookup = inFlightSlugLookups.get(slugCacheKey) || inFlightSlugLookups.get(singleTitleKey);
  if (existingLookup) {
    return existingLookup;
  }

  const lookupPromise = (async (): Promise<{ slug: string; rateLimited?: boolean; statusCode?: number }> => {
    const candidateMap = new Map<string, { entry: WitAnimeCatalogEntry; queryIndex: number; rank: number }>();
    const addItems = (items: WitAnimeCatalogEntry[], queryIndex: number) => {
      items.forEach((entry, rank) => {
        if (!candidateMap.has(entry.slug)) {
          candidateMap.set(entry.slug, { entry, queryIndex, rank });
        }
      });
    };
    const topScored = (allTitles: string[]) =>
      [...candidateMap.values()]
        .map((c) => ({ c, score: scoreCandidateTitle(c.entry, allTitles, desiredFormat) }))
        .sort((a, b) => b.score - a.score)[0];

    let sawRateLimit = false;
    let lastErrorStatus: number | undefined;
    let effectiveTitles = [...titles];

    // Query sequentially and short-circuit immediately when a strong match is found to avoid rate limits
    for (let qi = 0; qi < Math.min(3, queries.length); qi++) {
      try {
        if (qi > 0) await sleep(180);
        const cat = await fetchWitAnimeCatalog(queries[qi], 1);
        if (cat.rateLimited) {
          sawRateLimit = true;
          lastErrorStatus = cat.statusCode;
          break;
        }
        addItems(cat.items, qi);
        const top = topScored(effectiveTitles);
        if (top && top.score >= 180) break;
        if (qi === 0 && cat.items.length > 0) {
          const directPick = pickBestWitAnimeCandidate([...candidateMap.values()], effectiveTitles, desiredFormat);
          if (directPick && (!top || top.score >= 120)) break;
        }
      } catch {
        // continue trying next title query
      }
    }

    let resolvedSlug = pickBestWitAnimeCandidate([...candidateMap.values()], effectiveTitles, desiredFormat);

    // If English-only queries found no candidate on WitAnime, look up Romaji title via AniList once
    if (!resolvedSlug && !sawRateLimit && queries[0]) {
      const aniTitles = await fetchAniListAltTitlesForQuery(queries[0]);
      const extraQueries = buildSearchQueries(aniTitles).filter(
        (q) => !queries.some((existing) => existing.toLowerCase() === q.toLowerCase())
      );
      if (extraQueries.length > 0) {
        effectiveTitles = [...effectiveTitles, ...aniTitles];
        for (let ei = 0; ei < Math.min(2, extraQueries.length); ei++) {
          try {
            await sleep(180);
            const cat = await fetchWitAnimeCatalog(extraQueries[ei], 1);
            if (cat.rateLimited) {
              sawRateLimit = true;
              lastErrorStatus = cat.statusCode;
              break;
            }
            addItems(cat.items, queries.length + ei);
            const pick = pickBestWitAnimeCandidate([...candidateMap.values()], effectiveTitles, desiredFormat);
            if (pick) {
              resolvedSlug = pick;
              break;
            }
          } catch {
            // ignore
          }
        }
      }
    }

    if (resolvedSlug) {
      const exp = Date.now() + 6 * 60 * 60 * 1000;
      slugCache.set(slugCacheKey, { expiresAt: exp, slug: resolvedSlug });
      slugCache.set(singleTitleKey, { expiresAt: exp, slug: resolvedSlug });
      pruneCache(slugCache, 300);
      return { slug: resolvedSlug };
    }

    return {
      slug: '',
      ...(sawRateLimit ? { rateLimited: true, statusCode: lastErrorStatus } : {}),
    };
  })();

  inFlightSlugLookups.set(slugCacheKey, lookupPromise);
  inFlightSlugLookups.set(singleTitleKey, lookupPromise);
  try {
    return await lookupPromise;
  } finally {
    inFlightSlugLookups.delete(slugCacheKey);
    inFlightSlugLookups.delete(singleTitleKey);
  }
}

const HOST_PRIORITY: Record<string, number> = {
  google: 100,
  mega: 98,
  mail: 92,
  ok: 90,
  vk: 88,
  dailymotion: 86,
  videa: 82,
  mp4upload: 80,
  yonaplay: 78,
  uqload: 74,
  streamwish: 70,
  filemoon: 68,
  vidmoly: 64,
  hgcloud: 58,
  yourupload: 40,
  '4shared': 30,
};

function qualityScore(q: string): number {
  const u = q.toUpperCase();
  if (u === 'FHD') return 40;
  if (u === 'HD') return 30;
  if (u === '4K') return 25;
  if (u === 'SD') return 15;
  return 10;
}

interface RawWitPlayerItem {
  token: string;
  label: string;
  quality: string;
  version: string;
  lang: string;
}

function normalizePlayersList(
  rawPlayers: unknown,
  preferredTrack: 'sub' | 'dub' = 'sub'
): RawWitPlayerItem[] {
  const list: RawWitPlayerItem[] = [];

  if (Array.isArray(rawPlayers)) {
    for (const p of rawPlayers) {
      if (p && typeof p === 'object' && (p as any).token) {
        list.push({
          token: String((p as any).token),
          label: stripTags((p as any).label || (p as any).name || 'WitAnime'),
          quality: String((p as any).quality || 'HD').toUpperCase(),
          version: String((p as any).version || 'sub').toLowerCase(),
          lang: String((p as any).lang || 'jp').toLowerCase(),
        });
      }
    }
  } else if (rawPlayers && typeof rawPlayers === 'object') {
    for (const [qualKey, arr] of Object.entries(rawPlayers as Record<string, unknown>)) {
      if (!Array.isArray(arr)) continue;
      for (const p of arr) {
        if (p && typeof p === 'object' && (p as any).token) {
          list.push({
            token: String((p as any).token),
            label: stripTags((p as any).label || (p as any).name || 'WitAnime'),
            quality: qualKey.toUpperCase(),
            version: String((p as any).version || 'sub').toLowerCase(),
            lang: String((p as any).lang || 'jp').toLowerCase(),
          });
        }
      }
    }
  }

  return list.sort((a, b) => {
    const trackA = a.version === preferredTrack ? 200 : 0;
    const trackB = b.version === preferredTrack ? 200 : 0;
    const hostA = HOST_PRIORITY[canonicalMirrorKey(a.label)] ?? 35;
    const hostB = HOST_PRIORITY[canonicalMirrorKey(b.label)] ?? 35;
    const qualA = qualityScore(a.quality);
    const qualB = qualityScore(b.quality);
    return trackB + hostB + qualB - (trackA + hostA + qualA);
  });
}

function canonicalMirrorKey(rawLabel: string): string {
  const lower = String(rawLabel || '').trim().toLowerCase();
  if (!lower) return 'witanime';
  if (lower.includes('google') || lower === 'gdrive') return 'google';
  if (lower.includes('mega')) return 'mega';
  if (lower.includes('yona')) return 'yonaplay';
  if (lower.includes('mail')) return 'mail';
  if (lower.includes('videa')) return 'videa';
  if (lower.includes('mp4upload')) return 'mp4upload';
  if (lower.includes('uqload')) return 'uqload';
  if (lower.includes('streamwish') || lower.includes('wish')) return 'streamwish';
  if (lower.includes('filemoon')) return 'filemoon';
  if (lower.includes('vidmoly')) return 'vidmoly';
  if (lower.includes('hgcloud') || lower.includes('hg')) return 'hgcloud';
  if (lower.includes('dailymotion')) return 'dailymotion';
  if (lower.includes('yourupload')) return 'yourupload';
  if (lower.includes('4shared')) return '4shared';
  if (lower === 'ok' || lower.includes('ok.ru')) return 'ok';
  if (lower === 'vk' || lower.includes('vk.com')) return 'vk';
  return lower.replace(/[^a-z0-9_-]/g, '') || 'witanime';
}

function formatMirrorLabel(rawLabel: string): string {
  const key = canonicalMirrorKey(rawLabel);
  if (key === 'google') return 'Google Drive';
  if (key === 'mega') return 'Mega';
  if (key === 'yonaplay') return 'YonaPlay';
  if (key === 'hgcloud') return 'HGCloud';
  if (key === 'videa') return 'Videa';
  if (key === 'mail') return 'Mail.ru';
  if (key === 'mp4upload') return 'Mp4upload';
  if (key === 'uqload') return 'Uqload';
  if (key === 'streamwish') return 'StreamWish';
  if (key === 'filemoon') return 'Filemoon';
  if (key === 'vidmoly') return 'Vidmoly';
  if (key === 'yourupload') return 'YourUpload';
  if (key === 'dailymotion') return 'Dailymotion';
  if (key === 'ok') return 'OK.ru';
  if (key === 'vk') return 'VK';
  if (key === '4shared') return '4shared';
  return rawLabel || 'WitAnime';
}

export function buildWitAnimeMirrorPlan(
  rawPlayers: unknown,
  preferredTrack: 'sub' | 'dub' = 'sub'
): Array<RawWitPlayerItem & { id: string; hostKey: string }> {
  const ordered = normalizePlayersList(rawPlayers, preferredTrack);
  const out: Array<RawWitPlayerItem & { id: string; hostKey: string }> = [];
  const seenHostQuality = new Set<string>();
  const seenBaseHosts = new Set<string>();

  for (const p of ordered) {
    const hostKey = canonicalMirrorKey(p.label);
    if (hostKey === '4shared') continue;
    const qualKey = String(p.quality || 'HD').toLowerCase().replace(/[^a-z0-9]/g, '') || 'hd';
    const hqKey = `${hostKey}::${qualKey}`;
    if (seenHostQuality.has(hqKey)) continue;
    seenHostQuality.add(hqKey);

    const id = seenBaseHosts.has(hostKey) ? `${hostKey}_${qualKey}` : hostKey;
    seenBaseHosts.add(hostKey);
    out.push({ ...p, id, hostKey });
  }
  return out;
}

export async function resolveWitAnimeSources(opts: {
  slug?: string;
  title?: string;
  titles?: string[];
  format?: string;
  episode?: number;
  prefer?: string;
  track?: 'sub' | 'dub';
  subtitlesOnly?: boolean;
}): Promise<WitAnimeStreamResult> {
  let slug = sanitizeSlug(opts.slug || '');
  const episode = Math.max(1, Number(opts.episode) || 1);
  const preferredTrack = opts.track === 'dub' ? 'dub' : 'sub';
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

  let slugLookupRateLimited = false;
  let slugLookupStatus: number | undefined;
  if (!slug && candidateTitles.length > 0) {
    const slugRes = await resolveWitAnimeSlugFromTitles(candidateTitles, opts.format);
    slug = slugRes.slug;
    slugLookupRateLimited = Boolean(slugRes.rateLimited);
    slugLookupStatus = slugRes.statusCode;
  }

  if (!slug) {
    return {
      available: false,
      slug: '',
      episode,
      watchUrl: WITANIME_BASE_URL,
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      ...(slugLookupRateLimited
        ? {
            blockedByAntiBot: true,
            statusCode: slugLookupStatus || 429,
            reason: 'WitAnime server is temporarily busy. Please try again in a moment.',
          }
        : {
            reason: 'No matching anime entry was found on WitAnime.',
          }),
    };
  }

  const cacheKey = opts.subtitlesOnly
    ? `${slug}::${episode}::subs`
    : `${slug}::${episode}::${preferredTrack}::${preferServer || 'auto'}`;
  const cached = sourcesCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  const existingFlight = inFlightSources.get(cacheKey);
  if (existingFlight) {
    return existingFlight;
  }

  const getOrFetchEpisodeManifest = async (
    manifestKey: string,
    watchPath: string,
    watchUrl: string
  ): Promise<ManifestFetchOutcome> => {
    const existingCached = episodeManifestCache.get(manifestKey);
    if (existingCached && existingCached.expiresAt > Date.now()) {
      return { manifest: existingCached };
    }
    const existingFlight = inFlightManifests.get(manifestKey);
    if (existingFlight) {
      return existingFlight;
    }

    const fetchPromise = (async (): Promise<ManifestFetchOutcome> => {
      if (watchCooldownUntil > Date.now()) {
        return {
          rateLimited: true,
          statusCode: 429,
          reason: 'WitAnime server is temporarily busy. Please try again in a moment.',
        };
      }
      const session = await createWitAnimeSession();
      try {
        const watchRes = await session.request('GET', watchPath, DEFAULT_HEADERS, 7000);
        if (watchRes.status < 200 || watchRes.status >= 300) {
          if (watchRes.status === 429) {
            watchCooldownUntil = Date.now() + 8000;
          }
          const blocked =
            watchRes.status === 403 || watchRes.status === 419 || watchRes.status === 429;
          return {
            rateLimited: blocked,
            statusCode: watchRes.status,
            reason:
              watchRes.status === 404
                ? `Episode ${episode} is not available on WitAnime for this anime.`
                : watchRes.status === 429
                  ? 'WitAnime server is temporarily busy. Please try again in a moment.'
                  : `WitAnime watch page returned HTTP ${watchRes.status}.`,
          };
        }

        const html = watchRes.body;
        const csrfMatch = html.match(/<meta[^>]+name="csrf-token"[^>]+content="([^"]+)"/i);
        const csrfToken = csrfMatch?.[1] || '';

        const sourcesPathMatch = html.match(/sourcesUrl:\s*['"]([^'"]+)['"]/i);
        const rawSourcesPath = sourcesPathMatch?.[1] ? sourcesPathMatch[1].replace(/\\\//g, '/') : '';
        const sourcesPath = rawSourcesPath.startsWith('/') ? rawSourcesPath : `${watchPath}/sources`;

        const manifestApiHeaders: Record<string, string> = {
          ...COMMON_SEC_HEADERS,
          Accept: 'application/json',
          Origin: WITANIME_BASE_URL,
          Referer: watchUrl,
          'Sec-Fetch-Dest': 'empty',
          'Sec-Fetch-Mode': 'cors',
          'Sec-Fetch-Site': 'same-origin',
        };
        if (csrfToken) manifestApiHeaders['X-CSRF-TOKEN'] = csrfToken;

        let sourcesRes = await session.request('POST', sourcesPath, manifestApiHeaders, 7000);
        if (sourcesRes.status === 429) {
          await sleep(1400);
          sourcesRes = await session.request('POST', sourcesPath, manifestApiHeaders, 7000);
        }
        if (sourcesRes.status < 200 || sourcesRes.status >= 300) {
          const blocked =
            sourcesRes.status === 403 || sourcesRes.status === 419 || sourcesRes.status === 429;
          return {
            rateLimited: blocked,
            statusCode: sourcesRes.status,
            reason:
              sourcesRes.status === 429
                ? 'WitAnime server is temporarily busy. Please try again in a moment.'
                : `WitAnime sources endpoint returned HTTP ${sourcesRes.status}.`,
          };
        }

        let data: { players?: unknown; downloads?: unknown; subtitles?: any[] } = {};
        try {
          data = JSON.parse(sourcesRes.body);
        } catch {
          return { reason: 'WitAnime returned an unreadable source manifest.' };
        }

        const subtitleTracks: WitAnimeResolvedSubtitle[] = [];
        if (Array.isArray(data?.subtitles)) {
          for (const sub of data.subtitles) {
            const subUrl = String(sub?.url || sub?.src || '').trim();
            if (!subUrl || !isSafeExternalHttpsUrl(subUrl)) continue;
            subtitleTracks.push({
              label: stripTags(sub?.label || 'WitAnime · العربية'),
              url: subUrl,
              lang: 'ar',
            });
          }
        }

        const manifest: CachedEpisodeManifest = {
          expiresAt: Date.now() + 10 * 60 * 1000,
          watchUrl,
          csrfToken,
          cookies: session.getCookies(),
          players: data?.players,
          subtitleTracks,
        };
        episodeManifestCache.set(manifestKey, manifest);
        pruneCache(episodeManifestCache, 140);
        return { manifest };
      } catch (err: any) {
        return {
          rateLimited: true,
          reason: err?.message || 'Failed to reach WitAnime.',
        };
      } finally {
        session.close();
      }
    })();

    inFlightManifests.set(manifestKey, fetchPromise);
    try {
      return await fetchPromise;
    } finally {
      inFlightManifests.delete(manifestKey);
    }
  };

  const runResolve = (async (): Promise<WitAnimeStreamResult> => {
    const watchPath = `/watch/${encodeURIComponent(slug)}/${episode}`;
    const watchUrl = `${WITANIME_BASE_URL}${watchPath}`;
    const manifestKey = `${slug}::${episode}`;
    const cachedBefore = episodeManifestCache.get(manifestKey);
    const hasValidManifest = Boolean(cachedBefore && cachedBefore.expiresAt > Date.now());
    const outcome = await getOrFetchEpisodeManifest(manifestKey, watchPath, watchUrl);
    if (!outcome.manifest) {
      const failResult: WitAnimeStreamResult = {
        available: false,
        slug,
        episode,
        watchUrl,
        sources: [],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
        blockedByAntiBot: outcome.rateLimited,
        statusCode: outcome.statusCode,
        reason: outcome.reason || 'WitAnime sources unavailable.',
      };
      if (!outcome.rateLimited && outcome.statusCode === 404) {
        sourcesCache.set(cacheKey, { expiresAt: Date.now() + 8 * 1000, result: failResult });
        pruneCache(sourcesCache, 160);
      }
      return failResult;
    }

    const activeManifest = outcome.manifest;
    const session = await createWitAnimeSession(activeManifest.cookies);
    try {
      const csrfToken = activeManifest.csrfToken;
      const rawPlayers = activeManifest.players;
      const subtitleTracks = activeManifest.subtitleTracks;
      const activeWatchUrl = activeManifest.watchUrl;

      if (opts.subtitlesOnly) {
        const subResult: WitAnimeStreamResult = {
          available: subtitleTracks.length > 0,
          slug,
          episode,
          watchUrl: activeWatchUrl,
          sources: [],
          mirrors: [],
          downloads: [],
          subtitleTracks,
        };
        sourcesCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, result: subResult });
        pruneCache(sourcesCache, 160);
        return subResult;
      }

      const apiHeaders: Record<string, string> = {
        ...COMMON_SEC_HEADERS,
        Accept: 'application/json',
        Origin: WITANIME_BASE_URL,
        Referer: activeWatchUrl,
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'same-origin',
      };
      if (csrfToken) apiHeaders['X-CSRF-TOKEN'] = csrfToken;

      const uniquePlayers = buildWitAnimeMirrorPlan(rawPlayers, preferredTrack);

      const epMirrorCacheKey = `${slug}::${episode}::${preferredTrack}`;
      let epMirrorEntry = resolvedMirrorsByEpisode.get(epMirrorCacheKey);
      if (!epMirrorEntry || epMirrorEntry.expiresAt <= Date.now()) {
        epMirrorEntry = { expiresAt: Date.now() + 15 * 60 * 1000, mirrors: new Map() };
        resolvedMirrorsByEpisode.set(epMirrorCacheKey, epMirrorEntry);
        pruneCache(resolvedMirrorsByEpisode, 120);
      }

      // Prioritize specifically requested mirror if caller picked one
      const preferHostKey = preferServer ? canonicalMirrorKey(preferServer.split('_')[0] || preferServer) : '';
      const exactPreferred = preferServer
        ? uniquePlayers.find((p) => p.id === preferServer) ||
          uniquePlayers.find((p) => p.hostKey === preferHostKey)
        : undefined;
      const candidates = exactPreferred
        ? [exactPreferred]
        : [...uniquePlayers];

      const sources: WitAnimeResolvedSource[] = [];
      // Resolve the top 1 working mirror immediately (minimizes upstream requests & avoids 429);
      // additional mirrors remain selectable in mirrors[] and lazy-resolve on click.
      const resolveLimit = 1;
      let resolvedCount = 0;
      let hitRateLimit = false;

      for (const candidate of candidates) {
        const cachedMirror = epMirrorEntry.mirrors.get(candidate.id);
        if (cachedMirror) {
          sources.push(cachedMirror);
          resolvedCount++;
          if (resolvedCount >= resolveLimit) break;
          continue;
        }

        if (!/^[a-f0-9]{16,128}$/i.test(candidate.token)) continue;

        let streamMetaRes = await session.request(
          'POST',
          `/watch/stream-source/${encodeURIComponent(candidate.token)}`,
          apiHeaders,
          5500
        );
        if (streamMetaRes.status === 429) {
          await sleep(1400);
          streamMetaRes = await session.request(
            'POST',
            `/watch/stream-source/${encodeURIComponent(candidate.token)}`,
            apiHeaders,
            5500
          );
        }
        if (streamMetaRes.status === 429) {
          hitRateLimit = true;
          break;
        }
        if (streamMetaRes.status === 419 && hasValidManifest) {
          // Stale cached CSRF/session; drop manifest so retry refreshes cleanly
          episodeManifestCache.delete(manifestKey);
          hitRateLimit = true;
          break;
        }
        if (streamMetaRes.status < 200 || streamMetaRes.status >= 300) continue;

        let meta: { sandbox?: boolean | string; referrerPolicy?: string } = {};
        try {
          meta = JSON.parse(streamMetaRes.body);
        } catch {
          // use defaults
        }

        const gateHeaders: Record<string, string> = {
          ...COMMON_SEC_HEADERS,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Sec-Fetch-Dest': 'iframe',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'same-origin',
          'Upgrade-Insecure-Requests': '1',
        };
        if (meta.referrerPolicy === 'origin') {
          gateHeaders['Referer'] = `${WITANIME_BASE_URL}/`;
        }

        let gateRes = await session.request(
          'GET',
          `/watch/stream-gate/${encodeURIComponent(candidate.token)}`,
          gateHeaders,
          6000
        );
        if (gateRes.status === 429) {
          await sleep(1400);
          gateRes = await session.request(
            'GET',
            `/watch/stream-gate/${encodeURIComponent(candidate.token)}`,
            gateHeaders,
            6000
          );
        }
        if (gateRes.status === 429) {
          hitRateLimit = true;
          break;
        }
        if (gateRes.status === 419 && hasValidManifest) {
          episodeManifestCache.delete(manifestKey);
          hitRateLimit = true;
          break;
        }

        let rawTargetUrl = gateRes.location ? decodeHtmlEntities(String(gateRes.location).trim()) : '';
        if (!rawTargetUrl && gateRes.status === 200 && gateRes.body) {
          const iframeMatch = gateRes.body.match(/<iframe[^>]+src=["']([^"']+)["']/i);
          const metaRefreshMatch = gateRes.body.match(/content=["']0;\s*url=['"]?([^"'>\s]+)/i);
          const jsRedirectMatch = gateRes.body.match(
            /(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.replace\(\s*["']([^"']+)["']\s*\)/i
          );
          rawTargetUrl = decodeHtmlEntities(
            iframeMatch?.[1] || metaRefreshMatch?.[1] || jsRedirectMatch?.[1] || jsRedirectMatch?.[2] || ''
          );
        }

        let targetUrl = rawTargetUrl;
        if (targetUrl && targetUrl.startsWith('/')) {
          targetUrl = new URL(targetUrl, WITANIME_BASE_URL).href;
        }
        if (!targetUrl || !isSafeExternalHttpsUrl(targetUrl)) continue;
        const parsedTarget = new URL(targetUrl);
        if (parsedTarget.hostname === 'witanime.site' || parsedTarget.hostname.endsWith('.witanime.site')) continue;
        if (isYonaPlayHost(parsedTarget.hostname)) {
          const yonaResolved = await unwrapYonaPlayEmbed(targetUrl).catch(() => []);
          if (yonaResolved.length > 0) {
            const item: WitAnimeResolvedSource = {
              ...yonaResolved[0],
              id: candidate.id,
              quality: yonaResolved[0].quality || candidate.quality,
            };
            epMirrorEntry.mirrors.set(candidate.id, item);
            sources.push(item);
            resolvedCount++;
            if (resolvedCount >= resolveLimit) break;
          }
          continue;
        }

        const refPol: 'no-referrer' | 'origin' | 'strict-origin-when-cross-origin' =
          meta.referrerPolicy === 'origin'
            ? 'origin'
            : meta.referrerPolicy === 'strict-origin-when-cross-origin'
              ? 'strict-origin-when-cross-origin'
              : 'no-referrer';

        const item: WitAnimeResolvedSource = {
          id: candidate.id,
          label: formatMirrorLabel(candidate.label),
          url: targetUrl,
          quality: candidate.quality,
          mediaType: isDirectVideoFileUrl(targetUrl) ? 'video' : 'iframe',
          referrerPolicy: refPol,
          sandbox: meta.sandbox,
        };
        epMirrorEntry.mirrors.set(candidate.id, item);
        sources.push(item);
        resolvedCount++;
        if (resolvedCount >= resolveLimit) break;
      }

      const mirrors: WitAnimeMirrorOption[] = uniquePlayers.map((p) => {
        const cachedMirror = epMirrorEntry.mirrors.get(p.id);
        return {
          id: p.id,
          label: cachedMirror?.label || formatMirrorLabel(p.label),
          quality: cachedMirror?.quality || p.quality,
          version: p.version,
          lang: p.lang,
          ...(cachedMirror
            ? {
                url: cachedMirror.url,
                mediaType: cachedMirror.mediaType || 'iframe',
                referrerPolicy: cachedMirror.referrerPolicy || 'no-referrer',
              }
            : {}),
        };
      });

      const result: WitAnimeStreamResult = {
        available: sources.length > 0,
        slug,
        episode,
        watchUrl: activeWatchUrl,
        sources,
        mirrors,
        downloads: [],
        subtitleTracks,
        blockedByAntiBot: sources.length === 0 ? hitRateLimit || uniquePlayers.length > 0 : false,
        statusCode: sources.length === 0 && hitRateLimit ? 429 : undefined,
        reason:
          sources.length > 0
            ? undefined
            : hitRateLimit
              ? 'WitAnime server is temporarily busy. Please try again in a moment.'
              : exactPreferred
                ? `${formatMirrorLabel(exactPreferred.label)} (${exactPreferred.quality}) is unavailable for this episode.`
                : 'WitAnime did not return a playable embed stream for this episode.',
      };
      if (sources.length > 0) {
        sourcesCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60 * 1000, result });
        pruneCache(sourcesCache, 160);
      }
      return result;
    } catch (err: any) {
      return {
        available: false,
        slug,
        episode,
        watchUrl,
        sources: [],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
        blockedByAntiBot: true,
        reason: err?.message || 'Failed to reach WitAnime.',
      };
    } finally {
      session.close();
    }
  })();

  inFlightSources.set(cacheKey, runResolve);
  try {
    return await runResolve;
  } finally {
    inFlightSources.delete(cacheKey);
  }
}

export async function queryWitAnimeSubtitleTracks(opts: {
  title?: string;
  slug?: string;
  episode?: number;
}): Promise<
  Array<{
    id: string;
    label: string;
    releaseName: string;
    url: string;
    rawUrl: string;
    lang: 'ar';
    source: 'WitAnime';
    qualityScore: number;
    isAi: false;
  }>
> {
  const res = await resolveWitAnimeSources({
    slug: opts.slug,
    title: opts.title,
    episode: opts.episode,
    subtitlesOnly: true,
  });
  if (!res.subtitleTracks.length) return [];

  return res.subtitleTracks.map((track, idx) => ({
    id: `witanime:${res.slug}:${res.episode}:${idx}`,
    label: track.label || 'WitAnime · العربية',
    releaseName: `${res.slug} Ep ${res.episode} (WitAnime)`,
    url: track.url,
    rawUrl: track.url,
    lang: 'ar' as const,
    source: 'WitAnime' as const,
    qualityScore: 80 - idx,
    isAi: false as const,
  }));
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

export async function handleWitAnimeCatalogRequest(url: URL): Promise<Response> {
  const q = String(url.searchParams.get('q') || url.searchParams.get('search') || '').trim().slice(0, 160);
  const page = Math.max(1, Math.min(20, Number(url.searchParams.get('page')) || 1));
  try {
    const payload = await fetchWitAnimeCatalog(q, page);
    return Response.json(payload, {
      headers: {
        ...CORS_HEADERS,
        'Cache-Control': 'public, max-age=300',
      },
    });
  } catch {
    return Response.json(
      { items: [], source: 'WitAnime', page, query: q, error: 'WitAnime catalog unavailable.' },
      { status: 502, headers: CORS_HEADERS }
    );
  }
}

export async function handleWitAnimeAnimeRequest(url: URL): Promise<Response> {
  const slug = String(url.searchParams.get('slug') || '').trim();
  if (!sanitizeSlug(slug)) {
    return Response.json({ error: 'Valid anime slug is required.' }, { status: 400, headers: CORS_HEADERS });
  }
  try {
    const detail = await fetchWitAnimeDetail(slug);
    if (!detail) {
      return Response.json({ error: 'Anime not found on WitAnime.' }, { status: 404, headers: CORS_HEADERS });
    }
    return Response.json(detail, {
      headers: {
        ...CORS_HEADERS,
        'Cache-Control': 'public, max-age=600',
      },
    });
  } catch {
    return Response.json({ error: 'Failed to load WitAnime details.' }, { status: 502, headers: CORS_HEADERS });
  }
}

export async function handleWitAnimeSourcesRequest(url: URL): Promise<Response> {
  const slug = String(url.searchParams.get('slug') || '').trim();
  const title = String(url.searchParams.get('title') || '').trim().slice(0, 200);
  const titlesParam = url.searchParams.getAll('titles').map((t) => String(t || '').trim().slice(0, 200)).filter(Boolean);
  const format = String(url.searchParams.get('format') || '').trim().toUpperCase();
  const prefer = String(url.searchParams.get('prefer') || '').trim().slice(0, 32);
  const track = url.searchParams.get('track') === 'dub' ? 'dub' : 'sub';
  const episode = Math.max(1, Math.min(5000, Number(url.searchParams.get('episode')) || 1));

  if (!slug && !title && !titlesParam.length) {
    return Response.json({ error: 'slug or title parameter is required.' }, { status: 400, headers: CORS_HEADERS });
  }

  const result = await resolveWitAnimeSources({
    slug,
    title,
    titles: titlesParam.slice(0, 6),
    format,
    episode,
    prefer,
    track,
  });
  return Response.json(result, {
    headers: {
      ...CORS_HEADERS,
      'Cache-Control': result.available ? 'public, max-age=180' : 'no-store',
    },
  });
}
