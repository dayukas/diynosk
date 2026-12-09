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
  label: string;
  url: string;
  quality?: string;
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
  downloads: WitAnimeResolvedSource[];
  subtitleTracks: WitAnimeResolvedSubtitle[];
  blockedByAntiBot?: boolean;
  statusCode?: number;
  reason?: string;
}

const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
};

const catalogCache = new Map<string, { expiresAt: number; items: WitAnimeCatalogEntry[] }>();
const detailCache = new Map<string, { expiresAt: number; detail: WitAnimeDetail }>();
const sourcesCache = new Map<string, { expiresAt: number; result: WitAnimeStreamResult }>();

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

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 6500): Promise<Response> {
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

  // 1. Primary browse/search cards carry data-preview="https://witanime.site/preview/anime/{slug}"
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

  // Homepage latest episode / watch cards (<a ... href="https://witanime.site/watch/{slug}/{ep}">)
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

  // Homepage "Top 10" links (<a href="https://witanime.site/anime/{slug}" ...>) when adjacent poster exists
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
): Promise<{ items: WitAnimeCatalogEntry[]; source: 'WitAnime'; page: number; query: string }> {
  const cleanQuery = String(query || '').trim();
  const safePage = Math.max(1, Math.min(20, Number(page) || 1));
  const cacheKey = `${cleanQuery.toLowerCase()}::${safePage}`;

  const cached = catalogCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { items: cached.items, source: 'WitAnime', page: safePage, query: cleanQuery };
  }

  let items: WitAnimeCatalogEntry[] = [];

  if (cleanQuery) {
    const params = new URLSearchParams({ search: cleanQuery, sort: 'popular' });
    if (safePage > 1) params.set('page', String(safePage));
    const res = await fetchWithTimeout(`${WITANIME_BASE_URL}/browse?${params.toString()}`, {
      headers: DEFAULT_HEADERS,
    });
    if (res.ok) {
      const html = await res.text();
      items = parseBrowseCardsFromHtml(html);
    }
  } else if (safePage === 1) {
    // Homepage provides popular airing/latest Arabic-subbed anime instead of raw A-Z /browse page 1
    const [homeRes, browseRes] = await Promise.allSettled([
      fetchWithTimeout(`${WITANIME_BASE_URL}/`, { headers: DEFAULT_HEADERS }),
      fetchWithTimeout(`${WITANIME_BASE_URL}/browse?page=1`, { headers: DEFAULT_HEADERS }),
    ]);

    const combined: WitAnimeCatalogEntry[] = [];
    const seen = new Set<string>();
    if (homeRes.status === 'fulfilled' && homeRes.value.ok) {
      const homeHtml = await homeRes.value.text();
      for (const entry of parseHomepageCardsFromHtml(homeHtml)) {
        if (!seen.has(entry.slug)) {
          seen.add(entry.slug);
          combined.push(entry);
        }
      }
    }
    if (browseRes.status === 'fulfilled' && browseRes.value.ok && combined.length < 18) {
      const browseHtml = await browseRes.value.text();
      for (const entry of parseBrowseCardsFromHtml(browseHtml)) {
        if (!seen.has(entry.slug)) {
          seen.add(entry.slug);
          combined.push(entry);
        }
      }
    }
    items = combined;
  } else {
    const params = new URLSearchParams({ page: String(safePage) });
    const res = await fetchWithTimeout(`${WITANIME_BASE_URL}/browse?${params.toString()}`, {
      headers: DEFAULT_HEADERS,
    });
    if (res.ok) {
      const html = await res.text();
      items = parseBrowseCardsFromHtml(html);
    }
  }

  const sliced = items.slice(0, 36);
  catalogCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, items: sliced });
  pruneCache(catalogCache, 120);

  return { items: sliced, source: 'WitAnime', page: safePage, query: cleanQuery };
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
  const epRe = new RegExp(`href="(https:\\/\\/witanime\\.site\\/watch\\/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\/(\\d+))"`, 'gi');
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

function readCookiePairs(headers: Headers): { cookieHeader: string; xsrfToken: string } {
  const rawSetCookies: string[] =
    typeof (headers as any).getSetCookie === 'function'
      ? ((headers as any).getSetCookie() as string[])
      : headers.get('set-cookie')
        ? [String(headers.get('set-cookie'))]
        : [];

  const pairs: string[] = [];
  let xsrfToken = '';

  for (const raw of rawSetCookies) {
    const firstPart = raw.split(';')[0]?.trim();
    if (!firstPart) continue;
    pairs.push(firstPart);
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (name === 'XSRF-TOKEN') {
        try {
          xsrfToken = decodeURIComponent(val);
        } catch {
          xsrfToken = val;
        }
      }
    }
  }

  return { cookieHeader: pairs.join('; '), xsrfToken };
}

function isAllowedDirectMediaOrSubUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function resolveWitAnimeSources(opts: {
  slug?: string;
  title?: string;
  episode?: number;
}): Promise<WitAnimeStreamResult> {
  let slug = sanitizeSlug(opts.slug || '');
  const episode = Math.max(1, Number(opts.episode) || 1);

  if (!slug && opts.title) {
    try {
      const cat = await fetchWitAnimeCatalog(opts.title, 1);
      if (cat.items.length > 0) {
        const targetNorm = opts.title.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, '');
        const best =
          cat.items.find(
            (i) => i.title.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, '') === targetNorm
          ) || cat.items[0];
        slug = best.slug;
      }
    } catch {
      // ignore slug lookup failure
    }
  }

  if (!slug) {
    return {
      available: false,
      slug: '',
      episode,
      watchUrl: WITANIME_BASE_URL,
      sources: [],
      downloads: [],
      subtitleTracks: [],
      reason: 'No matching anime entry was found on WitAnime.',
    };
  }

  const cacheKey = `${slug}::${episode}`;
  const cached = sourcesCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  const watchUrl = `${WITANIME_BASE_URL}/watch/${encodeURIComponent(slug)}/${episode}`;

  try {
    const watchRes = await fetchWithTimeout(watchUrl, { headers: DEFAULT_HEADERS });
    if (!watchRes.ok) {
      const failResult: WitAnimeStreamResult = {
        available: false,
        slug,
        episode,
        watchUrl,
        sources: [],
        downloads: [],
        subtitleTracks: [],
        statusCode: watchRes.status,
        reason: `WitAnime watch page returned HTTP ${watchRes.status}.`,
      };
      return failResult;
    }

    const html = await watchRes.text();
    const { cookieHeader, xsrfToken } = readCookiePairs(watchRes.headers);
    const metaCsrfMatch = html.match(/<meta[^>]+name="csrf-token"[^>]+content="([^"]+)"/i);
    const csrfToken = metaCsrfMatch?.[1] || xsrfToken;

    const sourcesPathMatch = html.match(/sourcesUrl:\s*['"]([^'"]+)['"]/i);
    const rawSourcesPath = sourcesPathMatch?.[1] ? sourcesPathMatch[1].replace(/\\\//g, '/') : '';
    const sourcesUrl = rawSourcesPath
      ? new URL(rawSourcesPath, WITANIME_BASE_URL).href
      : `${watchUrl}/sources`;

    const postHeaders: Record<string, string> = {
      'User-Agent': DEFAULT_HEADERS['User-Agent'],
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      Origin: WITANIME_BASE_URL,
      Referer: watchUrl,
      'X-Requested-With': 'XMLHttpRequest',
    };
    if (cookieHeader) postHeaders['Cookie'] = cookieHeader;
    if (csrfToken) postHeaders['X-CSRF-TOKEN'] = csrfToken;
    if (xsrfToken) postHeaders['X-XSRF-TOKEN'] = xsrfToken;

    const sourcesRes = await fetchWithTimeout(sourcesUrl, {
      method: 'POST',
      headers: postHeaders,
      body: '{}',
    });

    if (!sourcesRes.ok) {
      const blocked = sourcesRes.status === 403 || sourcesRes.status === 404 || sourcesRes.status === 419 || sourcesRes.status === 429;
      const failResult: WitAnimeStreamResult = {
        available: false,
        slug,
        episode,
        watchUrl,
        sources: [],
        downloads: [],
        subtitleTracks: [],
        blockedByAntiBot: blocked,
        statusCode: sourcesRes.status,
        reason: blocked
          ? 'WitAnime protected stream endpoints require an interactive Cloudflare browser session (and block external iframe embedding).'
          : `WitAnime sources endpoint returned HTTP ${sourcesRes.status}.`,
      };
      sourcesCache.set(cacheKey, { expiresAt: Date.now() + 2 * 60 * 1000, result: failResult });
      pruneCache(sourcesCache, 120);
      return failResult;
    }

    const data = (await sourcesRes.json()) as {
      players?: Array<{ name?: string; label?: string; token?: string; url?: string; quality?: string }>;
      downloads?: Array<{ name?: string; label?: string; url?: string; quality?: string }>;
      subtitles?: Array<{ label?: string; url?: string; src?: string; lang?: string }>;
    };

    const sources: WitAnimeResolvedSource[] = [];
    const subtitleTracks: WitAnimeResolvedSubtitle[] = [];
    const downloads: WitAnimeResolvedSource[] = [];

    if (Array.isArray(data?.subtitles)) {
      for (const sub of data.subtitles) {
        const subUrl = String(sub?.url || sub?.src || '').trim();
        if (!subUrl || !isAllowedDirectMediaOrSubUrl(subUrl)) continue;
        subtitleTracks.push({
          label: stripTags(sub?.label || 'WitAnime · العربية'),
          url: subUrl,
          lang: 'ar',
        });
      }
    }

    if (Array.isArray(data?.downloads)) {
      for (const dl of data.downloads) {
        const dlUrl = String(dl?.url || '').trim();
        if (!dlUrl || !isAllowedDirectMediaOrSubUrl(dlUrl)) continue;
        downloads.push({
          label: stripTags(dl?.label || dl?.name || 'Download'),
          url: dlUrl,
          quality: dl?.quality ? String(dl.quality) : undefined,
        });
      }
    }

    const players = Array.isArray(data?.players) ? data.players.slice(0, 6) : [];
    for (const p of players) {
      if (p?.url && isAllowedDirectMediaOrSubUrl(p.url)) {
        sources.push({
          label: stripTags(p.label || p.name || 'WitAnime'),
          url: p.url,
          quality: p.quality ? String(p.quality) : undefined,
        });
        continue;
      }
      if (p?.token && /^[a-f0-9]{16,128}$/i.test(p.token)) {
        try {
          const streamRes = await fetchWithTimeout(
            `${WITANIME_BASE_URL}/watch/stream-source/${encodeURIComponent(p.token)}`,
            { method: 'POST', headers: postHeaders, body: '{}' },
            4500
          );
          if (!streamRes.ok) continue;
          const bodyText = await streamRes.text();
          let directUrl = '';
          try {
            const parsed = JSON.parse(bodyText) as { url?: string; src?: string; html?: string; subtitles?: any[] };
            directUrl = String(parsed?.url || parsed?.src || '').trim();
            if (!directUrl && parsed?.html) {
              const iframeMatch = parsed.html.match(/<iframe[^>]+src="([^"]+)"/i);
              if (iframeMatch?.[1]) directUrl = iframeMatch[1];
            }
            if (Array.isArray(parsed?.subtitles)) {
              for (const sub of parsed.subtitles) {
                const subUrl = String(sub?.url || sub?.src || '').trim();
                if (subUrl && isAllowedDirectMediaOrSubUrl(subUrl)) {
                  subtitleTracks.push({
                    label: stripTags(sub?.label || 'WitAnime · العربية'),
                    url: subUrl,
                    lang: 'ar',
                  });
                }
              }
            }
          } catch {
            const iframeMatch = bodyText.match(/<iframe[^>]+src="([^"]+)"/i);
            if (iframeMatch?.[1]) directUrl = iframeMatch[1];
          }
          if (directUrl) {
            const absUrl = new URL(directUrl, WITANIME_BASE_URL).href;
            // Exclude internal /watch/stream-gate/ wrapper because witanime.site enforces X-Frame-Options: DENY
            if (!absUrl.startsWith(WITANIME_BASE_URL)) {
              sources.push({
                label: stripTags(p.label || p.name || 'WitAnime Server'),
                url: absUrl,
                quality: p.quality ? String(p.quality) : undefined,
              });
            }
          }
        } catch {
          // skip failed individual player token
        }
      }
    }

    const result: WitAnimeStreamResult = {
      available: sources.length > 0,
      slug,
      episode,
      watchUrl,
      sources,
      downloads,
      subtitleTracks,
      blockedByAntiBot: sources.length === 0,
      reason:
        sources.length > 0
          ? undefined
          : 'WitAnime did not expose an embeddable external stream URL for this episode.',
    };
    sourcesCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60 * 1000, result });
    pruneCache(sourcesCache, 120);
    return result;
  } catch (err: any) {
    return {
      available: false,
      slug,
      episode,
      watchUrl,
      sources: [],
      downloads: [],
      subtitleTracks: [],
      reason: err?.message || 'Failed to reach WitAnime.',
    };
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
  const q = String(url.searchParams.get('q') || url.searchParams.get('search') || '').trim();
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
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
  const title = String(url.searchParams.get('title') || '').trim();
  const episode = Math.max(1, Number(url.searchParams.get('episode')) || 1);

  if (!slug && !title) {
    return Response.json({ error: 'slug or title parameter is required.' }, { status: 400, headers: CORS_HEADERS });
  }

  const result = await resolveWitAnimeSources({ slug, title, episode });
  return Response.json(result, {
    headers: {
      ...CORS_HEADERS,
      'Cache-Control': 'public, max-age=120',
    },
  });
}
