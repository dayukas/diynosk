import {
  isForeignArabicSlug,
  lookupSharedWitEpisode,
  lookupSharedWitSlugFromTitles,
} from './witanimeCacheStore.ts';
import { buildMediaProxyPath } from './mediaProxy.ts';

export const WITANIME_BASE_URL = 'https://witanime.site';
export const WITANIME_ORG_BASE_URL = 'https://witanime.org';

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
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const COMMON_SEC_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_UA,
  'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
  'Sec-Ch-Ua': '"Not:A-Brand";v="24", "Chromium";v="134", "Google Chrome";v="134"',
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

const PERSIST_SLUGS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PERSIST_DETAIL_SOFT_TTL_MS = 6 * 60 * 60 * 1000;
const PERSIST_CATALOG_SOFT_TTL_MS = 30 * 60 * 1000;
const PERSIST_EMBED_MIRROR_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PERSIST_DIRECT_VIDEO_TTL_MS = 6 * 60 * 60 * 1000;

interface PersistedMirrorRecord {
  source: WitAnimeResolvedSource;
  savedAt: number;
  expiresAt: number;
}

interface PersistedEpisodeRecord {
  watchUrl: string;
  subtitleTracks: WitAnimeResolvedSubtitle[];
  downloads?: WitAnimeResolvedSource[];
  planByTrack: Partial<
    Record<
      'sub' | 'dub',
      Array<{ id: string; label: string; quality: string; version: string; lang: string }>
    >
  >;
  mirrorsByTrack: Partial<Record<'sub' | 'dub', Record<string, PersistedMirrorRecord>>>;
  updatedAt: number;
}

const catalogCache = new Map<string, { expiresAt: number; items: WitAnimeCatalogEntry[] }>();
const detailCache = new Map<string, { expiresAt: number; detail: WitAnimeDetail }>();
const sourcesCache = new Map<string, { expiresAt: number; result: WitAnimeStreamResult }>();
const slugCache = new Map<string, { expiresAt: number; slug: string }>();
const persistedEpisodes = new Map<string, PersistedEpisodeRecord>();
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
  downloads: WitAnimeResolvedSource[];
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

let storeHydrated = false;
let hydratePromise: Promise<void> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistWriteQueue: Promise<void> = Promise.resolve();
let customCacheFileOverride: string | null = null;
let forceFetchOverride = false;

function isNodeRuntimeEnv(): boolean {
  return typeof process !== 'undefined' && Boolean(process.versions && process.versions.node);
}

async function resolveNodeCacheFilePath(): Promise<string | null> {
  if (!isNodeRuntimeEnv()) return null;
  const envOverride = customCacheFileOverride ?? process.env.WITANIME_CACHE_FILE ?? '';
  if (envOverride === 'memory' || envOverride === 'off') return null;
  if (envOverride) return envOverride;
  const pathMod = await import('node:path');
  return pathMod.join(process.cwd(), '.cache', 'witanime-store.json');
}

function pruneMapBySize<T>(map: Map<string, T>, maxEntries: number): void {
  if (map.size <= maxEntries) return;
  let removed = 0;
  const excess = map.size - maxEntries;
  for (const k of map.keys()) {
    map.delete(k);
    removed++;
    if (removed >= excess) break;
  }
}

export async function hydrateWitAnimeStore(): Promise<void> {
  if (storeHydrated) return;
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    try {
      const filePath = await resolveNodeCacheFilePath();
      if (!filePath) return;
      const fsMod = await import('node:fs/promises');
      const raw = await fsMod.readFile(filePath, 'utf8').catch(() => '');
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        slugs?: Record<string, { expiresAt: number; slug: string }>;
        details?: Record<string, { expiresAt: number; detail: WitAnimeDetail }>;
        catalogs?: Record<string, { expiresAt: number; items: WitAnimeCatalogEntry[] }>;
        episodes?: Record<string, PersistedEpisodeRecord>;
      };
      const now = Date.now();
      if (parsed.slugs && typeof parsed.slugs === 'object') {
        for (const [k, v] of Object.entries(parsed.slugs)) {
          if (
            v &&
            v.slug &&
            !isForeignArabicSlug(v.slug) &&
            Number(v.expiresAt) > now &&
            !slugCache.has(k)
          ) {
            slugCache.set(k, { slug: String(v.slug), expiresAt: Number(v.expiresAt) });
          }
        }
      }
      if (parsed.details && typeof parsed.details === 'object') {
        for (const [k, v] of Object.entries(parsed.details)) {
          if (
            v &&
            v.detail &&
            !isForeignArabicSlug(k) &&
            !isForeignArabicSlug(v.detail.slug) &&
            !detailCache.has(k)
          ) {
            detailCache.set(k, v);
          }
        }
      }
      if (parsed.catalogs && typeof parsed.catalogs === 'object') {
        for (const [k, v] of Object.entries(parsed.catalogs)) {
          if (v && Array.isArray(v.items) && v.items.length > 0 && !catalogCache.has(k)) {
            const cleanItems = v.items.filter(
              (item) => item?.slug && !isForeignArabicSlug(item.slug)
            );
            if (cleanItems.length > 0) {
              catalogCache.set(k, { ...v, items: cleanItems });
            }
          }
        }
      }
      if (parsed.episodes && typeof parsed.episodes === 'object') {
        for (const [k, v] of Object.entries(parsed.episodes)) {
          if (
            v &&
            v.watchUrl &&
            !isForeignArabicSlug(k) &&
            !String(v.watchUrl).includes('animee4up.com') &&
            !String(v.watchUrl).includes('ristoanime.cc') &&
            !persistedEpisodes.has(k)
          ) {
            persistedEpisodes.set(k, v);
          }
        }
      }
    } catch {
      // ignore corrupt cache file; live fetches will repopulate cleanly
    } finally {
      storeHydrated = true;
    }
  })();
  try {
    await hydratePromise;
  } finally {
    hydratePromise = null;
  }
}

export async function flushWitAnimeStore(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const writeJob = async () => {
    const filePath = await resolveNodeCacheFilePath();
    if (!filePath) return;
    const fsMod = await import('node:fs/promises');
    const pathMod = await import('node:path');
    const osMod = await import('node:os');

    pruneCache(slugCache, 600);
    pruneMapBySize(detailCache, 250);
    pruneMapBySize(catalogCache, 140);
    pruneMapBySize(persistedEpisodes, 500);

    const payload = JSON.stringify({
      version: 1,
      slugs: Object.fromEntries(slugCache.entries()),
      details: Object.fromEntries(detailCache.entries()),
      catalogs: Object.fromEntries(catalogCache.entries()),
      episodes: Object.fromEntries(persistedEpisodes.entries()),
    });

    const tryWrite = async (target: string) => {
      await fsMod.mkdir(pathMod.dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      await fsMod.writeFile(tmp, payload, 'utf8');
      await fsMod.rename(tmp, target);
    };

    try {
      await tryWrite(filePath);
    } catch {
      if (!customCacheFileOverride) {
        const fallback = pathMod.join(osMod.tmpdir(), 'diynosk-witanime-store.json');
        await tryWrite(fallback).catch(() => {});
      }
    }
  };
  persistWriteQueue = persistWriteQueue.then(writeJob, writeJob);
  return persistWriteQueue;
}

function schedulePersistStore(): void {
  if (!isNodeRuntimeEnv()) return;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void flushWitAnimeStore();
  }, 350);
  if (typeof (persistTimer as any)?.unref === 'function') {
    (persistTimer as any).unref();
  }
}

export function setWitAnimeCacheFileForTests(filePath: string | null): void {
  customCacheFileOverride = filePath;
  storeHydrated = false;
  hydratePromise = null;
}

export function setWitAnimeForceFetchForTests(enabled: boolean): void {
  forceFetchOverride = enabled;
}

export function resetWitAnimeMemoryCachesForTests(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  catalogCache.clear();
  detailCache.clear();
  sourcesCache.clear();
  slugCache.clear();
  persistedEpisodes.clear();
  resolvedMirrorsByEpisode.clear();
  episodeManifestCache.clear();
  watchCooldownUntil = 0;
  forceFetchOverride = false;
  storeHydrated = false;
  hydratePromise = null;
}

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

function normalizeWitAnimeImage(raw: string, fallbackBase = WITANIME_BASE_URL): string {
  const clean = decodeHtmlEntities(raw).trim();
  if (!clean) return '';
  try {
    const u = new URL(clean, fallbackBase);
    if (
      u.protocol === 'https:' &&
      u.pathname &&
      u.pathname !== '/' &&
      (u.hostname === 'images.witanime.site' ||
        u.hostname.endsWith('.witanime.site') ||
        u.hostname === 'witanime.org' ||
        u.hostname.endsWith('.witanime.org'))
    ) {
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
    /<a\b[^>]*data-preview="https:\/\/witanime\.site\/preview\/(anime|movie)\/([^"/?#]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = previewCardRe.exec(html)) !== null) {
    const kind = m[1].toLowerCase() === 'movie' ? 'movie' : 'anime';
    const slug = String(m[2] || '').trim();
    const inner = m[3] || '';
    if (!slug || seen.has(slug)) continue;

    const imgMatch = inner.match(/<img[^>]+src="([^"]+)"/i);
    const altMatch = inner.match(/<img[^>]+alt="([^"]*)"/i);
    const h3Match = inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const title = stripTags(h3Match?.[1] || '') || decodeHtmlEntities(altMatch?.[1] || '') || slug.replace(/-/g, ' ');
    const poster = normalizeWitAnimeImage(imgMatch?.[1] || '');

    const badgeMatch = inner.match(/rounded-md[^>]*>([^<]+)</i);
    const format = kind === 'movie' ? 'MOVIE' : normalizeAnimeFormat(badgeMatch?.[1] || 'TV');

    const ratingMatch = inner.match(/<\/svg>\s*([0-9]+(?:\.[0-9]+)?)\s*<\/span>/i);
    const ratingNum = ratingMatch ? Number(ratingMatch[1]) : NaN;
    const rating = Number.isFinite(ratingNum) && ratingNum > 0 && ratingNum <= 10 ? ratingNum.toFixed(1) : '';

    seen.add(slug);
    out.push({
      slug,
      title,
      poster,
      url: `${WITANIME_BASE_URL}/${kind}/${encodeURIComponent(slug)}`,
      format,
      rating,
    });
  }

  return out;
}

function parseClassicWitOrgCards(html: string, imageBase = WITANIME_ORG_BASE_URL): WitAnimeCatalogEntry[] {
  const out: WitAnimeCatalogEntry[] = [];
  const seen = new Set<string>();
  const cardChunks = html.split(/class=["']anime-card-container["']/i).slice(1);
  for (const chunk of cardChunks) {
    const block = chunk.slice(0, 2600);
    const linkMatch = block.match(/href=["'](https:\/\/witanime\.site\/(?:(anime|movie)|watch)\/([^"/?#]+)(?:\/(\d+))?)["']/i);
    const slug = String(linkMatch?.[3] || '').trim();
    if (!slug || seen.has(slug) || slug === 'movie') continue;
    const isMovie = linkMatch?.[2]?.toLowerCase() === 'movie';
    const epNum = linkMatch?.[4] ? Math.max(1, Number(linkMatch[4]) || 1) : undefined;
    const imgMatch = block.match(/<img[^>]+src=["']([^"']+)["']/i);
    const altMatch = block.match(/<img[^>]+alt=["']([^"']*)["']/i);
    const h3Match = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const typeMatch = block.match(/class=["']anime-card-type["'][^>]*>([\s\S]*?)<\/div>/i);
    const title = stripTags(h3Match?.[1] || '') || decodeHtmlEntities(altMatch?.[1] || '') || slug.replace(/-/g, ' ');
    if (!title) continue;
    const poster = normalizeWitAnimeImage(imgMatch?.[1] || '', imageBase);
    const format = isMovie ? 'MOVIE' : normalizeAnimeFormat(typeMatch?.[1] || 'TV');
    seen.add(slug);
    out.push({
      slug,
      title,
      poster,
      url: `${WITANIME_BASE_URL}/${format === 'MOVIE' ? 'movie' : 'anime'}/${encodeURIComponent(slug)}`,
      format,
      rating: '',
      ...(epNum ? { latestEpisode: epNum } : {}),
    });
  }
  return out;
}

function parseHomepageCardsFromHtml(html: string, imageBase = WITANIME_BASE_URL): WitAnimeCatalogEntry[] {
  const out = parseBrowseCardsFromHtml(html);
  const seen = new Set(out.map((item) => item.slug));

  if (imageBase === WITANIME_ORG_BASE_URL || /anime-card-container/i.test(html)) {
    for (const entry of parseClassicWitOrgCards(html, imageBase)) {
      if (!seen.has(entry.slug)) {
        seen.add(entry.slug);
        out.push(entry);
      }
    }
  }

  const watchCardRe =
    /<a\b[^>]*href="https:\/\/witanime\.site\/watch\/([^"/?#]+)\/(\d+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = watchCardRe.exec(html)) !== null) {
    const slug = String(m[1] || '').trim();
    const epNum = Math.max(1, Number(m[2]) || 1);
    const inner = m[3] || '';
    if (!slug || seen.has(slug) || slug === 'movie') continue;

    const imgMatch = inner.match(/<img[^>]+src="([^"]+)"/i);
    const altMatch = inner.match(/<img[^>]+alt="([^"]*)"/i);
    const h3Match = inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const title = stripTags(h3Match?.[1] || '') || decodeHtmlEntities(altMatch?.[1] || '') || slug.replace(/-/g, ' ');
    const poster = normalizeWitAnimeImage(imgMatch?.[1] || '', imageBase);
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
    /<div[^>]*group\/row[^>]*>([\s\S]{0,2200}?)<a[^>]+href="https:\/\/witanime\.site\/(anime|movie)\/([^"/?#]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]{0,1600}?)<\/div>\s*<\/div>/gi;
  while ((m = topRowRe.exec(html)) !== null) {
    const kind = m[2].toLowerCase() === 'movie' ? 'movie' : 'anime';
    const slug = String(m[3] || '').trim();
    if (!slug || seen.has(slug)) continue;
    const block = `${m[1]}${m[4]}${m[5]}`;
    const posterMatch = block.match(/https:\/\/images\.witanime\.site\/posters\/[a-z0-9]+\.[a-z]+/i);
    const poster = normalizeWitAnimeImage(posterMatch?.[0] || '', imageBase);
    const title = stripTags(m[4] || '') || slug.replace(/-/g, ' ');
    if (!title) continue;
    seen.add(slug);
    out.push({
      slug,
      title,
      poster,
      url: `${WITANIME_BASE_URL}/${kind}/${encodeURIComponent(slug)}`,
      format: kind === 'movie' ? 'MOVIE' : 'TV',
      rating: '',
    });
  }

  if (out.length === 0) {
    for (const entry of parseClassicWitOrgCards(html, imageBase)) {
      if (!seen.has(entry.slug)) {
        seen.add(entry.slug);
        out.push(entry);
      }
    }
  }

  return out;
}

export async function fetchWitAnimeCatalog(
  query = '',
  page = 1,
  opts: { refresh?: boolean; format?: string } = {}
): Promise<{
  items: WitAnimeCatalogEntry[];
  source: 'WitAnime';
  page: number;
  query: string;
  rateLimited?: boolean;
  statusCode?: number;
}> {
  await hydrateWitAnimeStore();
  const cleanQuery = String(query || '').trim();
  const safePage = Math.max(1, Math.min(20, Number(page) || 1));
  const formatUpper = String(opts.format || '').trim().toUpperCase();
  const cacheKey = `${cleanQuery.toLowerCase()}::${safePage}::${formatUpper}`;

  const cached = catalogCache.get(cacheKey);
  if (!opts.refresh && cached && cached.expiresAt > Date.now()) {
    return { items: cached.items, source: 'WitAnime', page: safePage, query: cleanQuery };
  }

  let items: WitAnimeCatalogEntry[] = [];
  let fetchedOk = false;
  let rateLimited = false;
  let lastStatusCode: number | undefined;

  const fetchSearchQuery = async (targetUrl: string): Promise<{ entries: WitAnimeCatalogEntry[]; ok: boolean; status: number }> => {
    let res = await fetchWithTimeout(targetUrl, { headers: DEFAULT_HEADERS });
    if (res.status === 429) {
      const retrySec = parseRetryAfterSeconds(res.headers.get('retry-after'));
      if (retrySec > 0 && retrySec <= 3) {
        await sleep(retrySec * 1000 + 100);
        res = await fetchWithTimeout(targetUrl, { headers: DEFAULT_HEADERS });
      } else if (retrySec === 0) {
        await sleep(950);
        res = await fetchWithTimeout(targetUrl, { headers: DEFAULT_HEADERS });
      } else {
        watchCooldownUntil = Math.max(watchCooldownUntil, Date.now() + Math.min(30000, retrySec * 1000));
      }
    }
    if (res.ok) {
      const html = await res.text();
      return { entries: parseBrowseCardsFromHtml(html), ok: true, status: res.status };
    }
    return { entries: [], ok: false, status: res.status };
  };

  try {
    if (cleanQuery) {
      const quickSearchUrl = `${WITANIME_BASE_URL}/search?q=${encodeURIComponent(cleanQuery)}`;
      const browseParams = new URLSearchParams({ search: cleanQuery, sort: 'popular' });
      if (safePage > 1) browseParams.set('page', String(safePage));
      const browseSearchUrl = `${WITANIME_BASE_URL}/browse?${browseParams.toString()}`;

      // /search?q= indexes movies alongside TV series, whereas /browse omits movies on live WitAnime.
      const primaryUrl = safePage === 1 && formatUpper === 'MOVIE' ? quickSearchUrl : browseSearchUrl;
      const secondaryUrl = primaryUrl === quickSearchUrl ? browseSearchUrl : quickSearchUrl;

      const first = await fetchSearchQuery(primaryUrl);
      lastStatusCode = first.status;
      if (first.ok) {
        fetchedOk = true;
        items = first.entries;
      } else if (first.status === 429 || first.status === 403 || first.status >= 500) {
        rateLimited = true;
      }

      const needsMovieSupplement =
        safePage === 1 &&
        !rateLimited &&
        (items.length === 0 || (formatUpper === 'MOVIE' && !items.some((i) => i.format === 'MOVIE')));

      if (needsMovieSupplement && safePage === 1) {
        const second = await fetchSearchQuery(secondaryUrl);
        if (!fetchedOk) lastStatusCode = second.status;
        if (second.ok) {
          fetchedOk = true;
          rateLimited = false;
          const seen = new Set(items.map((e) => e.slug));
          for (const e of second.entries) {
            if (!seen.has(e.slug)) {
              seen.add(e.slug);
              items.push(e);
            }
          }
        } else if (!fetchedOk && (second.status === 429 || second.status === 403 || second.status >= 500)) {
          rateLimited = true;
        }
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
      if (fetchedOk) rateLimited = false;
      if ((!fetchedOk || combined.length === 0)) {
        const orgRes = await fetchWithTimeout(`${WITANIME_ORG_BASE_URL}/`, { headers: DEFAULT_HEADERS }, 6500).catch(
          () => null
        );
        if (orgRes?.ok) {
          const orgHtml = await orgRes.text();
          for (const entry of parseHomepageCardsFromHtml(orgHtml, WITANIME_ORG_BASE_URL)) {
            if (!seen.has(entry.slug)) {
              seen.add(entry.slug);
              combined.push(entry);
            }
          }
          if (combined.length > 0) {
            fetchedOk = true;
            rateLimited = false;
          }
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
  } catch {
    rateLimited = true;
  }

  const sliced = items.slice(0, 36);
  if (fetchedOk && (sliced.length > 0 || !cached)) {
    catalogCache.set(cacheKey, { expiresAt: Date.now() + PERSIST_CATALOG_SOFT_TTL_MS, items: sliced });
    pruneMapBySize(catalogCache, 140);
    if (sliced.length > 0) schedulePersistStore();
  } else if (!fetchedOk && cached && cached.items.length > 0) {
    // Serve stale persisted catalog seamlessly instead of failing during transient upstream issues
    return { items: cached.items, source: 'WitAnime', page: safePage, query: cleanQuery };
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
  await hydrateWitAnimeStore();
  const slug = sanitizeSlug(rawSlug);
  if (!slug) return null;

  const cached = detailCache.get(slug);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.detail;
  }

  let res: Response | null = null;
  let fetchedAsMovie = false;
  try {
    res = await fetchWithTimeout(`${WITANIME_BASE_URL}/anime/${encodeURIComponent(slug)}`, {
      headers: DEFAULT_HEADERS,
    });
    if (!res.ok && (res.status === 404 || res.status === 400)) {
      const movieRes = await fetchWithTimeout(`${WITANIME_BASE_URL}/movie/${encodeURIComponent(slug)}`, {
        headers: DEFAULT_HEADERS,
      });
      if (movieRes.ok) {
        res = movieRes;
        fetchedAsMovie = true;
      }
    }
  } catch {
    return cached?.detail || null;
  }
  if (!res || !res.ok) {
    return res && res.status !== 404 && cached?.detail ? cached.detail : null;
  }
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

  const escapedSlug = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const epMap = new Map<number, string>();
  const epRe = new RegExp(
    `href="(https:\\/\\/witanime\\.site\\/watch\\/${escapedSlug}\\/(\\d+))"`,
    'gi'
  );
  let epMatch: RegExpExecArray | null;
  while ((epMatch = epRe.exec(html)) !== null) {
    const epNum = Math.max(1, Number(epMatch[2]) || 1);
    if (!epMap.has(epNum)) {
      epMap.set(epNum, epMatch[1]);
    }
  }
  const movieWatchRe = new RegExp(
    `href="(https:\\/\\/witanime\\.site\\/watch\\/movie\\/${escapedSlug})"`,
    'i'
  );
  const movieWatchMatch = html.match(movieWatchRe);
  if (movieWatchMatch && !epMap.has(1)) {
    epMap.set(1, movieWatchMatch[1]);
  }

  const episodes: WitAnimeEpisodeLink[] = [...epMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([number, url]) => ({ number, url }));

  const ldCount = Number(ldSeries?.numberOfEpisodes) || 0;
  const maxEp = episodes.length ? episodes[episodes.length - 1].number : 0;
  const numberOfEpisodes = Math.max(ldCount, maxEp, episodes.length);
  const format = fetchedAsMovie || ldSeries?.['@type'] === 'Movie' || Boolean(movieWatchMatch) ? 'MOVIE' : 'TV';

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

  detailCache.set(slug, { expiresAt: Date.now() + PERSIST_DETAIL_SOFT_TTL_MS, detail });
  pruneMapBySize(detailCache, 250);
  schedulePersistStore();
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

function isMailRuHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'my.mail.ru';
}

function isAllowedMailRuCdnHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'my.mail.ru' || h.endsWith('.my.mail.ru') || h.endsWith('.mail.ru');
}

function parseMailRuQualityHeight(rawKey: string): number {
  const m = String(rawKey || '').match(/(\d{3,4})p/i);
  if (m) return Number(m[1]) || 0;
  const up = String(rawKey || '').toUpperCase();
  if (up.includes('FHD') || up.includes('1080')) return 1080;
  if (up.includes('HD') || up.includes('720')) return 720;
  if (up.includes('480')) return 480;
  if (up.includes('SD') || up.includes('360')) return 360;
  return 0;
}

const mailRuStreamCache = new Map<string, { expiresAt: number; items: WitAnimeResolvedSource[] }>();

export async function extractMailRuStreams(embedUrl: string): Promise<WitAnimeResolvedSource[]> {
  let parsed: URL;
  try {
    parsed = new URL(embedUrl);
  } catch {
    return [];
  }
  if (parsed.protocol !== 'https:' || !isMailRuHost(parsed.hostname)) return [];

  const embedIdMatch = parsed.pathname.match(/\/video\/embed\/(\d{4,24})/i);
  const cacheKey = embedIdMatch?.[1] || parsed.href;
  const cached = mailRuStreamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.items;
  }

  let metadataUrl = embedIdMatch?.[1]
    ? `https://my.mail.ru/+/video/meta/${embedIdMatch[1]}`
    : '';

  try {
    if (!metadataUrl) {
      const pageRes = await fetchWithTimeout(
        parsed.href,
        {
          headers: {
            ...COMMON_SEC_HEADERS,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            Referer: 'https://my.mail.ru/',
          },
        },
        5500
      );
      if (!pageRes.ok) return [];
      const html = await pageRes.text();
      const metaMatch = html.match(/"metadataUrl"\s*:\s*"([^"]+)"/i);
      if (!metaMatch?.[1]) return [];
      const candidateMeta = metaMatch[1].replace(/\\\//g, '/').trim();
      metadataUrl = candidateMeta.startsWith('//') ? `https:${candidateMeta}` : candidateMeta;
    }

    const metaParsed = new URL(metadataUrl);
    if (
      metaParsed.protocol !== 'https:' ||
      !isMailRuHost(metaParsed.hostname) ||
      !/^\/\+\/video\/meta\/\d+/i.test(metaParsed.pathname)
    ) {
      return [];
    }

    const metaRes = await fetchWithTimeout(
      metaParsed.href,
      {
        headers: {
          ...COMMON_SEC_HEADERS,
          Accept: 'application/json',
          Referer: parsed.href,
        },
      },
      6000
    );
    if (!metaRes.ok) return [];
    const data = (await metaRes.json().catch(() => null)) as {
      videos?: Array<{ key?: string; url?: string }>;
    } | null;
    if (!Array.isArray(data?.videos) || data.videos.length === 0) return [];

    const collected: Array<{ height: number; source: WitAnimeResolvedSource }> = [];
    const seenUrls = new Set<string>();
    for (const v of data.videos) {
      const rawUrl = String(v?.url || '').trim();
      if (!rawUrl) continue;
      const fullUrl = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl;
      let vUrl: URL;
      try {
        vUrl = new URL(fullUrl);
      } catch {
        continue;
      }
      if (vUrl.protocol !== 'https:' || !isAllowedMailRuCdnHost(vUrl.hostname)) continue;
      if (!isSafeExternalHttpsUrl(vUrl.href) || seenUrls.has(vUrl.href)) continue;
      seenUrls.add(vUrl.href);

      const height = parseMailRuQualityHeight(String(v?.key || ''));
      const qualityLabel = height > 0 ? `${height}p` : String(v?.key || 'HD').toUpperCase();
      collected.push({
        height,
        source: {
          id: height > 0 ? `mail_${height}p` : 'mail_mp4',
          label: `Mail.ru ${qualityLabel}`,
          url: buildMediaProxyPath(vUrl.href, { ref: 'mail', fmt: 'mp4' }),
          quality: qualityLabel,
          mediaType: 'video',
          referrerPolicy: 'no-referrer',
        },
      });
    }

    collected.sort((a, b) => b.height - a.height);
    const items = collected.map((c) => c.source);
    if (items.length > 0) {
      mailRuStreamCache.set(cacheKey, {
        expiresAt: Date.now() + 2 * 60 * 60 * 1000,
        items,
      });
      pruneCache(mailRuStreamCache, 180);
    }
    return items;
  } catch {
    return [];
  }
}

export function parseWitAnimeDownloads(rawDownloads: unknown): WitAnimeResolvedSource[] {
  const out: WitAnimeResolvedSource[] = [];
  const seenUrls = new Set<string>();

  const pushEntry = (entry: unknown, fallbackQuality = '') => {
    if (!entry || typeof entry !== 'object') return;
    const obj = entry as Record<string, unknown>;
    const rawUrl = String(obj.url || obj.href || obj.link || obj.download_url || '').trim();
    if (!rawUrl) return;
    const fullUrl = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl;
    if (!/^https:\/\//i.test(fullUrl) || !isSafeExternalHttpsUrl(fullUrl)) return;
    if (fullUrl.startsWith(WITANIME_BASE_URL) || fullUrl.startsWith(WITANIME_ORG_BASE_URL)) return;

    const rawLabel = stripTags(String(obj.label || obj.name || obj.server || obj.host || ''));
    const hostKey = canonicalMirrorKey(rawLabel || (() => {
      try {
        return new URL(fullUrl).hostname;
      } catch {
        return 'download';
      }
    })());
    if (hostKey === '4shared') return;
    if (seenUrls.has(fullUrl)) return;
    seenUrls.add(fullUrl);

    const qualityRaw = stripTags(String(obj.quality || obj.res || fallbackQuality || 'HD')).toUpperCase();
    const label = rawLabel ? formatMirrorLabel(rawLabel) : formatMirrorLabel(hostKey);
    out.push({
      id: `dl_${hostKey}_${out.length}`,
      label,
      url: fullUrl,
      quality: qualityRaw || 'HD',
      mediaType: isDirectVideoFileUrl(fullUrl) ? 'video' : 'iframe',
    });
  };

  const visit = (node: unknown, hintQuality = '') => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          if (Array.isArray(obj.links) || Array.isArray(obj.servers) || Array.isArray(obj.items)) {
            const q = String(obj.quality || obj.label || hintQuality || '');
            visit(obj.links || obj.servers || obj.items, q);
          } else {
            pushEntry(obj, hintQuality);
          }
        }
      }
      return;
    }
    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>;
      for (const [key, val] of Object.entries(rec)) {
        const nextHint = /fhd|1080|hd|720|sd|480|360|4k/i.test(key) ? key.toUpperCase() : hintQuality;
        if (val && typeof val === 'object') {
          if (Array.isArray(val)) {
            visit(val, nextHint);
          } else {
            const obj = val as Record<string, unknown>;
            if (obj.url || obj.href || obj.link || obj.download_url) {
              pushEntry(obj, nextHint);
            } else {
              visit(obj, nextHint);
            }
          }
        }
      }
    }
  };

  visit(rawDownloads);
  return out.slice(0, 20);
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

function parseRetryAfterSeconds(rawHeader: string | string[] | null | undefined): number {
  const raw = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const trimmed = String(raw || '').trim();
  if (!trimmed) return 0;
  const asNum = Number(trimmed);
  if (Number.isFinite(asNum) && asNum > 0) {
    return Math.ceil(asNum);
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    const diffSec = Math.ceil((asDate - Date.now()) / 1000);
    return diffSec > 0 ? diffSec : 0;
  }
  return 0;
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
    retryAfterSec: number;
    body: string;
  }>;
  getCookies: () => string;
  close: () => void;
}

async function createWitAnimeSession(
  initialCookies?: string,
  opts?: { forceFetch?: boolean }
): Promise<WitHttpSession> {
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
    !opts?.forceFetch &&
    !forceFetchOverride &&
    typeof process !== 'undefined' &&
    Boolean(process.versions && process.versions.node);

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
            let resRetryAfter = 0;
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
              resRetryAfter = parseRetryAfterSeconds(resHeaders['retry-after']);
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
                retryAfterSec: resRetryAfter,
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
        retryAfterSec: parseRetryAfterSeconds(res.headers.get('retry-after')),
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

  const decoded = decodeBase64Utf8(data.video_url).split('|')[0]?.trim() || '';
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
  const arabicNumMatch = s.match(/الموسم\s*(\d{1,2})/);
  if (arabicNumMatch) return Number(arabicNumMatch[1]);
  if (/الموسم\s+الثان(?:ي|ى)/.test(s)) return 2;
  if (/الموسم\s+الثالث/.test(s)) return 3;
  if (/الموسم\s+الرابع/.test(s)) return 4;
  if (/الموسم\s+الخامس/.test(s)) return 5;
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

const SPINOFF_OR_SPECIAL_RE =
  /\b(ova|ona|special|specials|recap|summary|chibi|mini|parody|junior\s+high|gaiden|omake|preview|trailer|pv)\b/i;

const MOVIE_MARKER_RE = /\b(movie|film|theatrical)\b|(?:^|\s)(?:فيلم|فلم)(?=\s|$)/i;

export function scoreCandidateTitle(
  candidate: WitAnimeCatalogEntry,
  targetTitles: string[],
  desiredFormat?: string
): number {
  const candText = `${candidate.title} ${candidate.slug.replace(/-/g, ' ')}`;
  const candNorm = normalizeTitleForCompare(candidate.title);
  const candSlugNorm = normalizeTitleForCompare(candidate.slug.replace(/-/g, ' '));
  const candTokens = new Set([...tokenizeTitle(candidate.title), ...tokenizeTitle(candidate.slug.replace(/-/g, ' '))]);
  const candSeason = extractSeasonNumber(candText);
  const isSpecial =
    SPINOFF_OR_SPECIAL_RE.test(candText) ||
    candidate.format === 'OVA' ||
    candidate.format === 'SPECIAL';
  const isMovie = candidate.format === 'MOVIE' || MOVIE_MARKER_RE.test(candText);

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
      else if (candSeason === 0) score -= 650;
      else score -= 750;
    } else if (candSeason >= 2) {
      score -= 650;
    }

    const targetWantsSpecial = SPINOFF_OR_SPECIAL_RE.test(target);
    const targetWantsMovie = MOVIE_MARKER_RE.test(target);

    if (desiredFormat === 'MOVIE') {
      if (isMovie) {
        score += 180;
      } else {
        score -= 900;
      }
    } else if (desiredFormat && desiredFormat !== 'OVA' && desiredFormat !== 'SPECIAL') {
      if (isSpecial && !targetWantsSpecial) score -= 450;
      if (isMovie && !targetWantsMovie) score -= 650;
    } else if (!desiredFormat) {
      // Even when format is unknown, avoid preferring OVAs/movies unless requested
      if (isSpecial && !targetWantsSpecial) score -= 320;
      if (isMovie && !targetWantsMovie) score -= 220;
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

  if (scored[0] && scored[0].baseScore >= 110) {
    return scored[0].entry.slug;
  }

  // Conservative fallback for English->Romaji bridges ("Attack on Titan" -> "Shingeki no Kyojin")
  // where search returned the matching anime with zero shared Latin words:
  // only trust the #1 hit on the primary query when format, season, and non-special checks all agree.
  const targetSeasons = targetTitles.map(extractSeasonNumber).filter((n) => n >= 2);
  const wantedSeason = targetSeasons[0] || 0;
  const anyTargetWantsSpecial = targetTitles.some((t) => SPINOFF_OR_SPECIAL_RE.test(t));

  const rankedBySearch = candidates
    .filter(({ entry, queryIndex, rank }) => {
      const candText = `${entry.title} ${entry.slug.replace(/-/g, ' ')}`;
      const candSeason = extractSeasonNumber(candText);
      const isSpecial =
        SPINOFF_OR_SPECIAL_RE.test(candText) ||
        entry.format === 'OVA' ||
        entry.format === 'SPECIAL';
      const isMovie = entry.format === 'MOVIE' || MOVIE_MARKER_RE.test(candText);

      if (wantedSeason >= 2 ? candSeason !== wantedSeason : candSeason >= 2) return false;
      if (desiredFormat === 'MOVIE' && !isMovie) return false;
      if (desiredFormat === 'TV' && isMovie) return false;
      if (desiredFormat !== 'OVA' && desiredFormat !== 'SPECIAL' && isSpecial && !anyTargetWantsSpecial) {
        return false;
      }

      const baseScore = scoreCandidateTitle(entry, targetTitles, desiredFormat);
      // Require either moderate token match OR strict top-result trust on the primary search query
      return baseScore >= 55 || (queryIndex === 0 && rank === 0 && baseScore >= 0);
    })
    .map(({ entry, queryIndex, rank }) => {
      const baseScore = scoreCandidateTitle(entry, targetTitles, desiredFormat);
      const trustScore = baseScore + Math.max(0, 90 - queryIndex * 30 - rank * 25);
      return { entry, trustScore };
    })
    .sort((a, b) => b.trustScore - a.trustScore);

  const fallbackWinner = rankedBySearch[0];
  if (fallbackWinner && fallbackWinner.trustScore >= 85) {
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
    const noMovieSuffix = noSeason
      .replace(/\b(?:the\s+movie|movie)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (noMovieSuffix.length >= 4) push(noMovieSuffix);
  }

  return out.slice(0, 5);
}

export async function fetchAniListAltTitlesForQuery(rawTitle: string): Promise<string[]> {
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
  desiredFormat?: string,
  refresh = false
): Promise<{ slug: string; rateLimited?: boolean; statusCode?: number }> {
  await hydrateWitAnimeStore();
  const queries = buildSearchQueries(titles);
  if (!queries.length) return { slug: '' };

  const slugCacheKey = `${queries.map((q) => q.toLowerCase()).join('|')}::${String(desiredFormat || '').toUpperCase()}`;
  if (!refresh) {
    const cachedSlug = slugCache.get(slugCacheKey);
    if (
      cachedSlug &&
      cachedSlug.expiresAt > Date.now() &&
      !isForeignArabicSlug(cachedSlug.slug)
    ) {
      return { slug: cachedSlug.slug };
    }
  }
  const singleTitleKey = `${queries[0].toLowerCase()}::${String(desiredFormat || '').toUpperCase()}`;
  if (!refresh) {
    const cachedSingle = slugCache.get(singleTitleKey);
    if (
      cachedSingle &&
      cachedSingle.expiresAt > Date.now() &&
      !isForeignArabicSlug(cachedSingle.slug)
    ) {
      return { slug: cachedSingle.slug };
    }

    // Zero-HTTP fast-path: match against hydrated detailCache & catalogCache before touching WitAnime search
    const localMatchPool = new Map<string, WitAnimeCatalogEntry>();
    for (const d of detailCache.values()) {
      const det = d?.detail;
      if (!det?.slug || isForeignArabicSlug(det.slug)) continue;
      localMatchPool.set(det.slug, {
        slug: det.slug,
        title: det.title,
        poster: det.poster,
        url: `${WITANIME_BASE_URL}/${det.format === 'MOVIE' ? 'movie' : 'anime'}/${encodeURIComponent(det.slug)}`,
        format: det.format || 'TV',
        rating: '',
      });
      if (det.altTitle) {
        const altScore = scoreCandidateTitle(
          {
            slug: det.slug,
            title: det.altTitle,
            poster: det.poster,
            url: '',
            format: det.format || 'TV',
            rating: '',
          },
          titles,
          desiredFormat
        );
        if (altScore >= 320) {
          const exp = Date.now() + PERSIST_SLUGS_TTL_MS;
          slugCache.set(slugCacheKey, { expiresAt: exp, slug: det.slug });
          slugCache.set(singleTitleKey, { expiresAt: exp, slug: det.slug });
          schedulePersistStore();
          return { slug: det.slug };
        }
      }
    }
    for (const c of catalogCache.values()) {
      for (const entry of c?.items || []) {
        if (
          entry?.slug &&
          !isForeignArabicSlug(entry.slug) &&
          !localMatchPool.has(entry.slug)
        ) {
          localMatchPool.set(entry.slug, entry);
        }
      }
    }
    if (localMatchPool.size > 0) {
      let bestLocalSlug = '';
      let bestLocalScore = 0;
      for (const entry of localMatchPool.values()) {
        const s = scoreCandidateTitle(entry, titles, desiredFormat);
        if (s > bestLocalScore) {
          bestLocalScore = s;
          bestLocalSlug = entry.slug;
        }
      }
      if (bestLocalSlug && bestLocalScore >= 320) {
        const exp = Date.now() + PERSIST_SLUGS_TTL_MS;
        slugCache.set(slugCacheKey, { expiresAt: exp, slug: bestLocalSlug });
        slugCache.set(singleTitleKey, { expiresAt: exp, slug: bestLocalSlug });
        schedulePersistStore();
        return { slug: bestLocalSlug };
      }
    }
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
        const cat = await fetchWitAnimeCatalog(queries[qi], 1, { format: desiredFormat, refresh });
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
            const cat = await fetchWitAnimeCatalog(extraQueries[ei], 1, { format: desiredFormat, refresh });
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
      const exp = Date.now() + PERSIST_SLUGS_TTL_MS;
      slugCache.set(slugCacheKey, { expiresAt: exp, slug: resolvedSlug });
      slugCache.set(singleTitleKey, { expiresAt: exp, slug: resolvedSlug });
      pruneCache(slugCache, 600);
      schedulePersistStore();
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
  mega: 100,
  mail: 96,
  ok: 94,
  vk: 92,
  dailymotion: 90,
  videa: 88,
  mp4upload: 86,
  yonaplay: 84,
  uqload: 80,
  streamwish: 76,
  filemoon: 74,
  vidmoly: 70,
  google: 62,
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

function recordPersistedEpisodeData(opts: {
  slug: string;
  episode: number;
  watchUrl: string;
  preferredTrack: 'sub' | 'dub';
  subtitleTracks: WitAnimeResolvedSubtitle[];
  downloads?: WitAnimeResolvedSource[];
  plan: Array<RawWitPlayerItem & { id: string; hostKey: string }>;
  resolvedMap: Map<string, WitAnimeResolvedSource>;
}): void {
  const epKey = `${opts.slug}::${opts.episode}`;
  const now = Date.now();
  const prev = persistedEpisodes.get(epKey);
  const record: PersistedEpisodeRecord = prev || {
    watchUrl: opts.watchUrl,
    subtitleTracks: opts.subtitleTracks,
    downloads: opts.downloads,
    planByTrack: {},
    mirrorsByTrack: {},
    updatedAt: now,
  };
  record.watchUrl = opts.watchUrl || record.watchUrl;
  if (opts.subtitleTracks.length > 0) record.subtitleTracks = opts.subtitleTracks;
  if (opts.downloads && opts.downloads.length > 0) record.downloads = opts.downloads;
  record.planByTrack[opts.preferredTrack] = opts.plan.map((p) => ({
    id: p.id,
    label: formatMirrorLabel(p.label),
    quality: p.quality,
    version: p.version,
    lang: p.lang,
  }));
  const mirrorRec = record.mirrorsByTrack[opts.preferredTrack] || {};
  for (const [id, src] of opts.resolvedMap.entries()) {
    const ttl =
      src.mediaType === 'video' ? PERSIST_DIRECT_VIDEO_TTL_MS : PERSIST_EMBED_MIRROR_TTL_MS;
    mirrorRec[id] = { source: src, savedAt: now, expiresAt: now + ttl };
  }
  record.mirrorsByTrack[opts.preferredTrack] = mirrorRec;
  record.updatedAt = now;
  persistedEpisodes.set(epKey, record);
  pruneMapBySize(persistedEpisodes, 500);
  schedulePersistStore();
}

function buildResultFromPersistedEpisode(opts: {
  slug: string;
  episode: number;
  preferredTrack: 'sub' | 'dub';
  preferServer: string;
  allowExpired?: boolean;
}): WitAnimeStreamResult | null {
  const epKey = `${opts.slug}::${opts.episode}`;
  const rec = persistedEpisodes.get(epKey);
  if (!rec) return null;
  const now = Date.now();
  const plan = [...(rec.planByTrack[opts.preferredTrack] || [])].sort((a, b) => {
    const trackA = a.version === opts.preferredTrack ? 200 : 0;
    const trackB = b.version === opts.preferredTrack ? 200 : 0;
    const hostA = HOST_PRIORITY[canonicalMirrorKey(a.id.split('_')[0] || a.label)] ?? 35;
    const hostB = HOST_PRIORITY[canonicalMirrorKey(b.id.split('_')[0] || b.label)] ?? 35;
    return trackB + hostB + qualityScore(b.quality) - (trackA + hostA + qualityScore(a.quality));
  });
  const savedMirrors = rec.mirrorsByTrack[opts.preferredTrack] || {};

  const validMirrorsById = new Map<string, WitAnimeResolvedSource>();
  for (const [id, item] of Object.entries(savedMirrors)) {
    if (!item?.source?.url) continue;
    if (opts.allowExpired || item.expiresAt > now) {
      validMirrorsById.set(id, item.source);
    }
  }
  if (validMirrorsById.size === 0) return null;

  const preferHostKey = opts.preferServer
    ? canonicalMirrorKey(opts.preferServer.split('_')[0] || opts.preferServer)
    : '';
  let pickedSource: WitAnimeResolvedSource | undefined;
  if (opts.preferServer) {
    pickedSource =
      validMirrorsById.get(opts.preferServer) ||
      [...validMirrorsById.entries()].find(
        ([id]) => canonicalMirrorKey(id.split('_')[0] || id) === preferHostKey
      )?.[1];
    if (!pickedSource && !opts.allowExpired) {
      // User explicitly clicked an unresolved mirror; let caller resolve it cleanly
      return null;
    }
  }

  const orderedSources: WitAnimeResolvedSource[] = [];
  if (pickedSource) {
    orderedSources.push(pickedSource);
  } else {
    for (const p of plan) {
      const s = validMirrorsById.get(p.id);
      if (s) orderedSources.push(s);
    }
    for (const s of validMirrorsById.values()) {
      if (!orderedSources.some((existing) => existing.url === s.url)) {
        orderedSources.push(s);
      }
    }
  }

  if (!orderedSources.length) return null;

  // If only quota-limited Google Drive was persisted from an older run while a higher-priority
  // mirror in plan hasn't been resolved yet, let caller resolve the better mirror first.
  if (!opts.allowExpired && !opts.preferServer && plan.length > 0) {
    const topPlannedKey = canonicalMirrorKey(plan[0].id.split('_')[0] || plan[0].label);
    const primaryKey = canonicalMirrorKey(orderedSources[0]?.label || '');
    if (primaryKey === 'google' && topPlannedKey !== 'google' && !validMirrorsById.has(plan[0].id)) {
      return null;
    }
  }

  const mirrors: WitAnimeMirrorOption[] = (
    plan.length
      ? plan
      : [...validMirrorsById.entries()].map(([id, s]) => ({
          id,
          label: s.label,
          quality: s.quality || 'HD',
          version: opts.preferredTrack,
          lang: 'jp',
        }))
  ).map((p) => {
    const resolved = validMirrorsById.get(p.id);
    return {
      id: p.id,
      label: resolved?.label || p.label,
      quality: resolved?.quality || p.quality,
      version: p.version,
      lang: p.lang,
      ...(resolved
        ? {
            url: resolved.url,
            mediaType: resolved.mediaType || 'iframe',
            referrerPolicy: resolved.referrerPolicy || 'no-referrer',
          }
        : {}),
    };
  });

  return {
    available: true,
    slug: opts.slug,
    episode: opts.episode,
    watchUrl: rec.watchUrl,
    sources: orderedSources,
    mirrors,
    downloads: rec.downloads || [],
    subtitleTracks: rec.subtitleTracks || [],
  };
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
  refresh?: boolean;
}): Promise<WitAnimeStreamResult> {
  await hydrateWitAnimeStore();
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
    const slugRes = await resolveWitAnimeSlugFromTitles(candidateTitles, opts.format, Boolean(opts.refresh));
    slug = slugRes.slug;
    slugLookupRateLimited = Boolean(slugRes.rateLimited);
    slugLookupStatus = slugRes.statusCode;
    if (!slug) {
      slug = await lookupSharedWitSlugFromTitles(candidateTitles, opts.format || '').catch(() => '');
    }
  }

  if (!slug) {
    const isEdgeBlock = slugLookupStatus === 403 || slugLookupStatus === 401;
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
            reason: isEdgeBlock
              ? `WitAnime blocked the edge server request (HTTP ${slugLookupStatus}).`
              : 'WitAnime server is temporarily busy. Please try again in a moment.',
          }
        : {
            reason: 'No matching anime entry was found on WitAnime.',
          }),
    };
  }

  const cacheKey = opts.subtitlesOnly
    ? `${slug}::${episode}::subs`
    : `${slug}::${episode}::${preferredTrack}::${preferServer || 'auto'}`;

  if (!opts.refresh) {
    const cached = sourcesCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() && cached.result.available) {
      return cached.result;
    }

    if (opts.subtitlesOnly) {
      const persistedSubs = persistedEpisodes.get(`${slug}::${episode}`)?.subtitleTracks;
      if (persistedSubs?.length) {
        return {
          available: true,
          slug,
          episode,
          watchUrl: `${WITANIME_BASE_URL}/watch/${encodeURIComponent(slug)}/${episode}`,
          sources: [],
          mirrors: [],
          downloads: [],
          subtitleTracks: persistedSubs,
        };
      }
    } else {
      const persistedResult = buildResultFromPersistedEpisode({
        slug,
        episode,
        preferredTrack,
        preferServer,
        allowExpired: false,
      });
      if (persistedResult) {
        sourcesCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60 * 1000, result: persistedResult });
        pruneCache(sourcesCache, 160);
        return persistedResult;
      }
    }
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
    if (!opts.refresh) {
      const existingCached = episodeManifestCache.get(manifestKey);
      if (existingCached && existingCached.expiresAt > Date.now()) {
        return { manifest: existingCached };
      }
    }
    const existingFlight = inFlightManifests.get(manifestKey);
    if (existingFlight) {
      return existingFlight;
    }

    const fetchPromise = (async (): Promise<ManifestFetchOutcome> => {
      const cooldownRemaining = watchCooldownUntil - Date.now();
      if (cooldownRemaining > 0) {
        if (cooldownRemaining <= 2500) {
          await sleep(cooldownRemaining + 50);
        } else {
          return {
            rateLimited: true,
            statusCode: 429,
            reason: 'WitAnime server is busy right now. Retrying soon.',
          };
        }
      }
      let session = await createWitAnimeSession();
      try {
        let watchRes = await session.request('GET', watchPath, DEFAULT_HEADERS, 7000);
        if (watchRes.status === 403 && isNodeRuntimeEnv()) {
          session.close();
          session = await createWitAnimeSession(undefined, { forceFetch: true });
          watchRes = await session.request('GET', watchPath, DEFAULT_HEADERS, 7000);
        }
        if (watchRes.status === 429) {
          const waitMs =
            watchRes.retryAfterSec > 0
              ? Math.min(2500, watchRes.retryAfterSec * 1000)
              : 1250;
          if (watchRes.retryAfterSec <= 3) {
            await sleep(waitMs);
            watchRes = await session.request('GET', watchPath, DEFAULT_HEADERS, 7000);
          }
        }
        if (watchRes.status < 200 || watchRes.status >= 300) {
          if (watchRes.status === 429) {
            const cooldownMs =
              watchRes.retryAfterSec > 0
                ? Math.min(30000, Math.max(2500, watchRes.retryAfterSec * 1000))
                : 3500;
            watchCooldownUntil = Date.now() + cooldownMs;
          }
          const blocked =
            watchRes.status === 401 ||
            watchRes.status === 403 ||
            watchRes.status === 419 ||
            watchRes.status === 429;
          return {
            rateLimited: blocked,
            statusCode: watchRes.status,
            reason:
              watchRes.status === 404
                ? `Episode ${episode} is not available on WitAnime for this anime.`
                : watchRes.status === 403 || watchRes.status === 401
                  ? `WitAnime blocked the edge server request (HTTP ${watchRes.status}).`
                  : watchRes.status === 429
                    ? 'WitAnime is rate-limiting requests right now. Please retry in a moment.'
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
        if (sourcesRes.status === 429 && sourcesRes.retryAfterSec <= 3) {
          await sleep(sourcesRes.retryAfterSec > 0 ? Math.min(2500, sourcesRes.retryAfterSec * 1000) : 1400);
          sourcesRes = await session.request('POST', sourcesPath, manifestApiHeaders, 7000);
        }
        if (sourcesRes.status < 200 || sourcesRes.status >= 300) {
          if (sourcesRes.status === 429) {
            const cooldownMs =
              sourcesRes.retryAfterSec > 0
                ? Math.min(30000, Math.max(2500, sourcesRes.retryAfterSec * 1000))
                : 3500;
            watchCooldownUntil = Date.now() + cooldownMs;
          }
          const blocked =
            sourcesRes.status === 401 ||
            sourcesRes.status === 403 ||
            sourcesRes.status === 419 ||
            sourcesRes.status === 429;
          return {
            rateLimited: blocked,
            statusCode: sourcesRes.status,
            reason:
              sourcesRes.status === 403 || sourcesRes.status === 401
                ? `WitAnime blocked the edge server request (HTTP ${sourcesRes.status}).`
                : sourcesRes.status === 429
                  ? 'WitAnime is rate-limiting requests right now. Please retry in a moment.'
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

        const parsedDownloads = parseWitAnimeDownloads(data?.downloads);
        const manifest: CachedEpisodeManifest = {
          expiresAt: Date.now() + 10 * 60 * 1000,
          watchUrl,
          csrfToken,
          cookies: session.getCookies(),
          players: data?.players,
          downloads: parsedDownloads,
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
    const knownMovieDetail = detailCache.get(slug)?.detail?.format === 'MOVIE';
    const isMovieRequest =
      episode === 1 && (String(opts.format || '').toUpperCase() === 'MOVIE' || knownMovieDetail);
    const seriesWatchPath = `/watch/${encodeURIComponent(slug)}/${episode}`;
    const movieWatchPath = `/watch/movie/${encodeURIComponent(slug)}`;

    let watchPath = isMovieRequest ? movieWatchPath : seriesWatchPath;
    let watchUrl = `${WITANIME_BASE_URL}${watchPath}`;
    const manifestKey = `${slug}::${episode}`;
    const cachedBefore = episodeManifestCache.get(manifestKey);
    const hasValidManifest = Boolean(!opts.refresh && cachedBefore && cachedBefore.expiresAt > Date.now());
    let outcome = await getOrFetchEpisodeManifest(manifestKey, watchPath, watchUrl);
    if (!outcome.manifest && outcome.statusCode === 404 && episode === 1) {
      const altPath = watchPath === movieWatchPath ? seriesWatchPath : movieWatchPath;
      const altUrl = `${WITANIME_BASE_URL}${altPath}`;
      const altOutcome = await getOrFetchEpisodeManifest(manifestKey, altPath, altUrl);
      if (altOutcome.manifest || altOutcome.statusCode !== 404) {
        watchPath = altPath;
        watchUrl = altUrl;
        outcome = altOutcome;
      }
    }
    if (!outcome.manifest) {
      if (outcome.statusCode !== 404 && !opts.subtitlesOnly) {
        const staleFallback = buildResultFromPersistedEpisode({
          slug,
          episode,
          preferredTrack,
          preferServer,
          allowExpired: true,
        });
        if (staleFallback) return staleFallback;
        const sharedHit = await lookupSharedWitEpisode({
          slug,
          episode,
          track: preferredTrack,
          prefer: preferServer,
        }).catch(() => null);
        if (sharedHit?.available && sharedHit.sources?.length) {
          return sharedHit;
        }
      }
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
        epMirrorEntry = { expiresAt: Date.now() + PERSIST_DIRECT_VIDEO_TTL_MS, mirrors: new Map() };
        resolvedMirrorsByEpisode.set(epMirrorCacheKey, epMirrorEntry);
        pruneCache(resolvedMirrorsByEpisode, 200);
      }
      // Re-seed from persisted mirrors if memory map was cleared or refreshed
      const persistedRec = persistedEpisodes.get(`${slug}::${episode}`);
      const persistedTrackMirrors = persistedRec?.mirrorsByTrack?.[preferredTrack];
      if (!opts.refresh && persistedTrackMirrors) {
        const now = Date.now();
        for (const [mId, mRec] of Object.entries(persistedTrackMirrors)) {
          if (mRec?.source?.url && mRec.expiresAt > now && !epMirrorEntry.mirrors.has(mId)) {
            epMirrorEntry.mirrors.set(mId, mRec.source);
          }
        }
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
      // Resolve only the highest-priority working mirror on initial load so upstream stream-gate traffic
      // is cut in half (preventing 429 lockouts); additional mirrors remain lazy-resolvable on click.
      const resolveLimit = 1;
      let resolvedCount = 0;
      let hitRateLimit = false;
      let hitEdgeBlockStatus: number | undefined;
      const seenResolvedHost = new Set<string>();

      for (const candidate of candidates) {
        const cachedMirror = !opts.refresh ? epMirrorEntry.mirrors.get(candidate.id) : undefined;
        if (cachedMirror) {
          sources.push(cachedMirror);
          seenResolvedHost.add(candidate.hostKey);
          resolvedCount++;
          if (resolvedCount >= resolveLimit) break;
          continue;
        }
        // When pre-resolving a 2nd backup mirror, pick a different host from the 1st resolved mirror
        if (!exactPreferred && resolvedCount >= 1 && seenResolvedHost.has(candidate.hostKey)) {
          continue;
        }

        if (!/^[a-f0-9]{16,128}$/i.test(candidate.token)) continue;

        let streamMetaRes = await session.request(
          'POST',
          `/watch/stream-source/${encodeURIComponent(candidate.token)}`,
          apiHeaders,
          5500
        );
        if (streamMetaRes.status === 429 && streamMetaRes.retryAfterSec <= 3) {
          await sleep(streamMetaRes.retryAfterSec > 0 ? Math.min(2500, streamMetaRes.retryAfterSec * 1000) : 1400);
          streamMetaRes = await session.request(
            'POST',
            `/watch/stream-source/${encodeURIComponent(candidate.token)}`,
            apiHeaders,
            5500
          );
        }
        if (streamMetaRes.status === 403 || streamMetaRes.status === 401) {
          hitEdgeBlockStatus = streamMetaRes.status;
          break;
        }
        if (streamMetaRes.status === 429) {
          if (streamMetaRes.retryAfterSec > 0) {
            watchCooldownUntil = Math.max(
              watchCooldownUntil,
              Date.now() + Math.min(30000, Math.max(2500, streamMetaRes.retryAfterSec * 1000))
            );
          }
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
        if (gateRes.status === 429 && gateRes.retryAfterSec <= 3) {
          await sleep(gateRes.retryAfterSec > 0 ? Math.min(2500, gateRes.retryAfterSec * 1000) : 1400);
          gateRes = await session.request(
            'GET',
            `/watch/stream-gate/${encodeURIComponent(candidate.token)}`,
            gateHeaders,
            6000
          );
        }
        if (gateRes.status === 403 || gateRes.status === 401) {
          hitEdgeBlockStatus = gateRes.status;
          break;
        }
        if (gateRes.status === 429) {
          if (gateRes.retryAfterSec > 0) {
            watchCooldownUntil = Math.max(
              watchCooldownUntil,
              Date.now() + Math.min(30000, Math.max(2500, gateRes.retryAfterSec * 1000))
            );
          }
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
        if (targetUrl.startsWith(WITANIME_BASE_URL)) continue;

        const parsedTarget = new URL(targetUrl);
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
            seenResolvedHost.add(candidate.hostKey);
            resolvedCount++;
            if (resolvedCount >= resolveLimit) break;
          }
          continue;
        }

        if (isMailRuHost(parsedTarget.hostname)) {
          const mailStreams = await extractMailRuStreams(targetUrl).catch(() => []);
          if (mailStreams.length > 0) {
            const primaryMail: WitAnimeResolvedSource = {
              ...mailStreams[0],
              id: candidate.id,
              quality: mailStreams[0].quality || candidate.quality,
            };
            epMirrorEntry.mirrors.set(candidate.id, primaryMail);
            sources.push(...mailStreams.map((ms, idx) => (idx === 0 ? primaryMail : ms)));
            seenResolvedHost.add(candidate.hostKey);
            resolvedCount++;
            if (resolvedCount >= resolveLimit) break;
            continue;
          }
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
        seenResolvedHost.add(candidate.hostKey);
        resolvedCount++;
        if (resolvedCount >= resolveLimit) break;
      }

      if (epMirrorEntry.mirrors.size > 0) {
        recordPersistedEpisodeData({
          slug,
          episode,
          watchUrl: activeWatchUrl,
          preferredTrack,
          subtitleTracks,
          downloads: activeManifest.downloads,
          plan: uniquePlayers,
          resolvedMap: epMirrorEntry.mirrors,
        });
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
        downloads: activeManifest.downloads || [],
        subtitleTracks,
        blockedByAntiBot:
          sources.length === 0
            ? Boolean(hitEdgeBlockStatus || hitRateLimit || uniquePlayers.length > 0)
            : false,
        statusCode:
          sources.length === 0
            ? hitEdgeBlockStatus || (hitRateLimit ? 429 : undefined)
            : undefined,
        reason:
          sources.length > 0
            ? undefined
            : hitEdgeBlockStatus
              ? `WitAnime blocked the edge server request (HTTP ${hitEdgeBlockStatus}).`
              : hitRateLimit
                ? 'WitAnime is rate-limiting requests right now. Please retry in a moment.'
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
      const staleFallback = !opts.subtitlesOnly
        ? buildResultFromPersistedEpisode({
            slug,
            episode,
            preferredTrack,
            preferServer,
            allowExpired: true,
          })
        : null;
      if (staleFallback) return staleFallback;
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
  'Access-Control-Allow-Headers': 'Content-Type',
};

export async function handleWitAnimeCatalogRequest(url: URL): Promise<Response> {
  const q = String(url.searchParams.get('q') || url.searchParams.get('search') || '').trim().slice(0, 160);
  const page = Math.max(1, Math.min(20, Number(url.searchParams.get('page')) || 1));
  const format = String(url.searchParams.get('format') || '').trim().toUpperCase();
  const refresh = url.searchParams.get('refresh') === '1';
  try {
    const payload = await fetchWitAnimeCatalog(q, page, { refresh, ...(format ? { format } : {}) });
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
  const refresh = url.searchParams.get('refresh') === '1';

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
    refresh,
  });
  return Response.json(result, {
    headers: {
      ...CORS_HEADERS,
      'Cache-Control': result.available ? 'public, max-age=600' : 'no-store',
    },
  });
}
