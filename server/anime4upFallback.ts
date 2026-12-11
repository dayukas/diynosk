import {
  buildSearchQueries,
  fetchAniListAltTitlesForQuery,
  pickBestWitAnimeCandidate,
  type WitAnimeCatalogEntry,
  type WitAnimeDetail,
  type WitAnimeEpisodeLink,
  type WitAnimeMirrorOption,
  type WitAnimeResolvedSource,
  type WitAnimeStreamResult,
} from './witanimeProxy.ts';

export const ANIME4UP_BASE_URL = 'https://animee4up.com';

const A4U_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
};

const searchCache = new Map<string, { expiresAt: number; items: WitAnimeCatalogEntry[] }>();
const slugCache = new Map<string, { expiresAt: number; slug: string }>();
const detailCache = new Map<string, { expiresAt: number; detail: WitAnimeDetail }>();
const episodeHtmlCache = new Map<string, { expiresAt: number; html: string; epUrl: string }>();
const resolvedMirrorCache = new Map<string, { expiresAt: number; source: WitAnimeResolvedSource }>();
const arabicResultCache = new Map<string, { expiresAt: number; result: WitAnimeStreamResult }>();
const inFlightArabicSources = new Map<string, Promise<WitAnimeStreamResult>>();

export function resetAnime4upMemoryCachesForTests(): void {
  searchCache.clear();
  slugCache.clear();
  detailCache.clear();
  episodeHtmlCache.clear();
  resolvedMirrorCache.clear();
  arabicResultCache.clear();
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

function isDisallowedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h === 'animee4up.com' || h.endsWith('.animee4up.com') || h.includes('anime4up.')) return true;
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
      !/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)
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
    const rawSeg = safeDecodeUri(hrefMatch[2] || '');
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

function canonicalA4uHost(rawName: string): { key: string; label: string; priority: number; blocked: boolean } {
  const lower = String(rawName || '').trim().toLowerCase();
  if (!lower) return { key: 'other', label: 'Mirror', priority: 30, blocked: false };
  // anime4up1 / anime4up2 enforce frame-ancestors 'self' and cannot be embedded externally
  if (lower.includes('anime4up') || lower.includes('4shared')) {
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
  if (lower.includes('mega')) return { key: 'mega', label: 'Mega', priority: 96, blocked: false };
  if (lower.includes('mail')) return { key: 'mail', label: 'Mail.ru', priority: 94, blocked: false };
  if (lower === 'ok' || lower.includes('ok.ru')) return { key: 'ok', label: 'OK.ru', priority: 92, blocked: false };
  if (lower === 'vk' || lower.includes('vk.com')) return { key: 'vk', label: 'VK', priority: 90, blocked: false };
  if (lower.includes('dailymotion')) return { key: 'dailymotion', label: 'Dailymotion', priority: 88, blocked: false };
  if (lower.includes('videa')) return { key: 'videa', label: 'Videa', priority: 86, blocked: false };
  if (lower.includes('mp4upload')) return { key: 'mp4upload', label: 'Mp4upload', priority: 84, blocked: false };
  if (lower.includes('uqload')) return { key: 'uqload', label: 'Uqload', priority: 80, blocked: false };
  if (lower.includes('streamwish') || lower.includes('wish')) return { key: 'streamwish', label: 'StreamWish', priority: 76, blocked: false };
  if (lower.includes('filemoon')) return { key: 'filemoon', label: 'Filemoon', priority: 74, blocked: false };
  if (lower.includes('vidmoly')) return { key: 'vidmoly', label: 'Vidmoly', priority: 70, blocked: false };
  if (lower.includes('google') || lower.includes('gdrive')) return { key: 'google', label: 'Google Drive', priority: 60, blocked: false };
  return { key: lower.replace(/[^a-z0-9_-]/g, '') || 'mirror', label: rawName.trim(), priority: 50, blocked: false };
}

function normalizeQualityLabel(raw: string): { label: string; bonus: number } {
  const clean = stripTags(raw);
  const upper = clean.toUpperCase();
  if (upper.includes('4K')) return { label: '4K', bonus: 25 };
  if (upper.includes('FHD') || upper.includes('1080')) return { label: 'FHD', bonus: 40 };
  if (upper.includes('HD') || upper.includes('720')) return { label: 'HD', bonus: 30 };
  if (upper.includes('SD') || upper.includes('480') || upper.includes('360')) return { label: 'SD', bonus: 15 };
  if (clean.includes('متعدد')) return { label: 'MULTI', bonus: 32 };
  return { label: clean ? clean.slice(0, 12) : 'HD', bonus: 20 };
}

export function parseAnime4upServersFromEpisodeHtml(html: string): {
  episodeId: string;
  servers: Anime4upServerCandidate[];
} {
  const epIdMatch = html.match(/(?:const|let|var)\s+episodeId\s*=\s*(\d+)/i);
  const episodeId = epIdMatch?.[1] || '';

  const ulMatch = html.match(/<ul[^>]+id=["']episode-servers["'][^>]*>([\s\S]*?)<\/ul>/i);
  const listHtml = ulMatch?.[1] || '';
  if (!listHtml) return { episodeId, servers: [] };

  const out: Anime4upServerCandidate[] = [];
  const seenIds = new Set<string>();
  const liRe = /<li\b[^>]*data-watch=["']([a-f0-9]{16,128})["'][^>]*>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;

  while ((m = liRe.exec(listHtml)) !== null) {
    const token = m[1];
    const inner = m[2] || '';
    const nameMatch = inner.match(/class=["']watch-server-name["'][^>]*>([\s\S]*?)<\/bdi>/i);
    const qualMatch = inner.match(/class=["']quality["'][^>]*>([\s\S]*?)<\/span>/i);
    const rawName = stripTags(nameMatch?.[1] || '');
    const host = canonicalA4uHost(rawName);
    if (host.blocked) continue;

    const qual = normalizeQualityLabel(qualMatch?.[1] || '');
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
  return { episodeId, servers: out };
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

  const { episodeId, servers } = parseAnime4upServersFromEpisodeHtml(epHtml);
  if (!episodeId || servers.length === 0) return null;

  const preferClean = String(opts.prefer || '').trim().toLowerCase();
  const exactPreferred = preferClean
    ? servers.find((s) => s.id === preferClean) ||
      servers.find((s) => s.hostKey === preferClean.split('_')[0])
    : undefined;
  const targets = exactPreferred ? [exactPreferred] : servers;

  const resolveEndpoint = new URL(epUrl);
  resolveEndpoint.searchParams.set('a4sl_media', '1');

  const resolvedMap = new Map<string, WitAnimeResolvedSource>();
  const sources: WitAnimeResolvedSource[] = [];
  const seenHosts = new Set<string>();
  const limit = exactPreferred ? 1 : 2;

  for (const cand of targets) {
    const mirrorCacheKey = `${epCacheKey}::${cand.id}`;
    const cachedMirror = !opts.refresh ? resolvedMirrorCache.get(mirrorCacheKey) : undefined;
    if (cachedMirror && cachedMirror.expiresAt > Date.now()) {
      resolvedMap.set(cand.id, cachedMirror.source);
      if (!seenHosts.has(cand.hostKey) || exactPreferred) {
        sources.push(cachedMirror.source);
        seenHosts.add(cand.hostKey);
        if (sources.length >= limit) break;
      }
      continue;
    }

    if (!exactPreferred && sources.length >= 1 && seenHosts.has(cand.hostKey)) continue;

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
      const playUrl = String(playJson?.play || '').trim();
      if (!playUrl || !isEmbeddableStreamUrl(playUrl)) continue;

      const resolved: WitAnimeResolvedSource = {
        id: cand.id,
        label: cand.label,
        url: playUrl,
        quality: cand.quality,
        mediaType: 'iframe',
        referrerPolicy: 'no-referrer',
      };
      resolvedMirrorCache.set(mirrorCacheKey, {
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        source: resolved,
      });
      pruneCache(resolvedMirrorCache, 400);
      resolvedMap.set(cand.id, resolved);
      sources.push(resolved);
      seenHosts.add(cand.hostKey);
      if (sources.length >= limit) break;
    } catch {
      // try next mirror
    }
  }

  if (sources.length === 0) return null;

  const mirrors: WitAnimeMirrorOption[] = servers.map((s) => {
    const cached = resolvedMap.get(s.id) || resolvedMirrorCache.get(`${epCacheKey}::${s.id}`)?.source;
    return {
      id: s.id,
      label: s.label,
      quality: s.quality,
      version: 'sub',
      lang: 'ar',
      ...(cached
        ? {
            url: cached.url,
            mediaType: cached.mediaType || 'iframe',
            referrerPolicy: cached.referrerPolicy || 'no-referrer',
          }
        : {}),
    };
  });

  return {
    available: true,
    slug: `a4u--${a4uSlug}`,
    episode,
    watchUrl: epUrl,
    sources,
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
  return '';
}

export async function resolveArabicAnimeSources(opts: {
  slug?: string;
  title?: string;
  titles?: string[];
  format?: string;
  episode?: number;
  prefer?: string;
  refresh?: boolean;
}): Promise<WitAnimeStreamResult> {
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
    const slugInner = cleanSlug.replace(/^a4u--/, '');
    if (slugInner) {
      episodeHtmlCache.delete(`${slugInner}::${episode}::${opts.format || ''}`);
    }
  }

  const existingFlight = inFlightArabicSources.get(cacheKey);
  if (existingFlight) return existingFlight;

  const flight = (async (): Promise<WitAnimeStreamResult> => {
    const resolved = await resolveAnime4upFallbackSources(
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
    ).catch(() => null);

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
};

export async function handleArabicAnimeSourcesRequest(url: URL): Promise<Response> {
  const slug = String(url.searchParams.get('slug') || '').trim();
  const title = String(url.searchParams.get('title') || '').trim().slice(0, 200);
  const titlesParam = url.searchParams
    .getAll('titles')
    .map((t) => String(t || '').trim().slice(0, 200))
    .filter(Boolean);
  const format = String(url.searchParams.get('format') || '').trim().toUpperCase();
  const prefer = String(url.searchParams.get('prefer') || '').trim().slice(0, 32);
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
    format,
    episode,
    prefer,
    refresh,
  });

  return Response.json(result, {
    headers: {
      ...ARABIC_CORS_HEADERS,
      'Cache-Control': result.available ? 'public, max-age=600' : 'no-store',
    },
  });
}

