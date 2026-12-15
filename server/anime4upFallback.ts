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
import { buildMediaProxyPath } from './mediaProxy.ts';
import {
  resetArabicFilmCachesForTests,
  resolveArabicFilmSeriesSources,
} from './arabicFilms.ts';

export const ANIME4UP_BASE_URL = 'https://animee4up.com';
export const RISTOANIME_BASE_URL = 'https://ristoanime.cc';

const A4U_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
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

function isDisallowedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || hostIsPrivateIp(h) || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (
    h === 'animee4up.com' ||
    h.endsWith('.animee4up.com') ||
    h.includes('anime4up.') ||
    h === 'ristoanime.cc' ||
    h.endsWith('.ristoanime.cc')
  ) {
    return true;
  }
  return false;
}

function hostIsPrivateIp(h: string): boolean {
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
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
    if (/File was deleted|File Not Found|Video not found|This video has been removed|no longer available/i.test(html)) {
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
    if (res.ok) {
      const html = await res.text();
      const parsed = parseUqloadHtml(html);
      if (parsed.dead) {
        const deadOutcome = { dead: true, directUrl: '', mediaType: 'iframe' as const };
        setDirectCache(cacheKey, deadOutcome, 30 * 60 * 1000);
        return deadOutcome;
      }
      if (parsed.directUrl) {
        const outcome = { dead: false, directUrl: parsed.directUrl, mediaType: 'video' as const };
        setDirectCache(cacheKey, outcome);
        return outcome;
      }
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
      if (embedRes.ok) {
        const embedHtml = await embedRes.text();
        const parsed = parseUqloadHtml(embedHtml);
        if (parsed.dead) {
          const deadOutcome = { dead: true, directUrl: '', mediaType: 'iframe' as const };
          setDirectCache(cacheKey, deadOutcome, 30 * 60 * 1000);
          return deadOutcome;
        }
        if (parsed.directUrl) {
          const outcome = { dead: false, directUrl: parsed.directUrl, mediaType: 'video' as const };
          setDirectCache(cacheKey, outcome);
          return outcome;
        }
      }
    }
  } catch {
    // keep iframe fallback on network error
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
    if (res.status === 410) {
      setDirectCache(cacheKey, true, 30 * 60 * 1000);
      return true;
    }
    if (!res.ok) return false;
    const html = await res.text();
    const dead =
      /<title>\s*Video removed\s*<\/title>/i.test(html) ||
      /File was deleted|This video has left the building|Video not found|This video has been removed/i.test(html);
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

export async function unwrapMegaMaxDirectStreams(
  iframeUrl: string,
  serverId: string,
  serverLabel: string,
  fallbackQuality: string
): Promise<WitAnimeResolvedSource[]> {
  const cleanUrl = normalizeStreamUrl(iframeUrl);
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

    let dataPage: { version?: string; component?: string; props?: { streams?: { data?: MegaMaxStreamTier[] } } } | null = null;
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
      ? dataPage!.props!.streams!.data!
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
        const partialJson = (await partialRes.json()) as { props?: { streams?: { data?: MegaMaxStreamTier[] } } };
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
  const preferBaseId = preferClean.replace(/_(?:hls|mp4|embed)$/i, '');
  const exactPreferred = preferClean
    ? servers.find((s) => s.id === preferClean) ||
      servers.find((s) => s.id === preferBaseId) ||
      servers.find((s) => s.hostKey === preferClean.split('_')[0])
    : undefined;
  const targets = exactPreferred ? [exactPreferred] : servers;

  const resolveEndpoint = new URL(epUrl);
  resolveEndpoint.searchParams.set('a4sl_media', '1');

  const resolvedMap = new Map<string, WitAnimeResolvedSource>();
  const extraDirectMirrors: WitAnimeResolvedSource[] = [];
  const sources: WitAnimeResolvedSource[] = [];
  const seenHosts = new Set<string>();
  const limit = exactPreferred ? 1 : 3;

  for (const cand of targets) {
    const mirrorCacheKey = `${epCacheKey}::${cand.id}`;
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
            sources.push(cachedMp4);
          } else if (preferClean === cand.id && exactPreferred) {
            sources.push(embedBackup);
          } else {
            sources.push(...cachedDirects);
          }
          seenHosts.add(cand.hostKey);
          if (sources.length >= limit && (!exactPreferred || sources.length >= 1)) break;
        }
        continue;
      }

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
      const playUrl = normalizeStreamUrl(String(playJson?.play || ''));
      if (!playUrl) continue;

      if (cand.hostKey === 'mp4upload') {
        const dead = await isMp4uploadDead(playUrl);
        if (dead) continue;
      }

      if (cand.hostKey === 'megamax') {
        const directStreams = await unwrapMegaMaxDirectStreams(playUrl, cand.id, cand.label, cand.quality);
        const embedBackup: WitAnimeResolvedSource = {
          id: cand.id,
          label: directStreams.length > 0 ? `${cand.label} (Embed)` : cand.label,
          url: playUrl,
          quality: cand.quality,
          mediaType: 'iframe',
          referrerPolicy: 'no-referrer',
        };
        resolvedMirrorCache.set(mirrorCacheKey, {
          expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          source: embedBackup,
        });
        resolvedMap.set(cand.id, embedBackup);

        if (directStreams.length > 0) {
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
            sources.push(mp4 || directStreams[0]);
          } else if (preferClean === cand.id && exactPreferred) {
            sources.push(embedBackup);
          } else {
            sources.push(...directStreams);
          }
          seenHosts.add(cand.hostKey);
          if (exactPreferred) break;
          continue;
        }

        pruneCache(resolvedMirrorCache, 400);
        sources.push(embedBackup);
        seenHosts.add(cand.hostKey);
        if (sources.length >= limit) break;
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

      if (cand.hostKey === 'uqload') {
        const uq = await extractUqloadHls(playUrl);
        if (uq.dead) continue;
        if (uq.directUrl) {
          resolved = {
            id: cand.id,
            label: `${cand.label} Direct`,
            url: uq.directUrl,
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          };
        }
      }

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
    subtitleTracks: [],
  };
}

function canonicalRistoHost(rawUrl: string): { id: string; hostKey: string; label: string; quality: string; priority: number } {
  let host = '';
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    host = '';
  }
  if (host.includes('mega.nz')) return { id: 'mega', hostKey: 'mega', label: 'Mega', quality: 'FHD', priority: 100 };
  if (host.includes('vidmoly')) return { id: 'vidmoly', hostKey: 'vidmoly', label: 'Vidmoly', quality: 'FHD', priority: 90 };
  if (host.includes('mp4upload')) return { id: 'mp4upload', hostKey: 'mp4upload', label: 'Mp4upload', quality: 'HD', priority: 86 };
  if (host.includes('uqload')) return { id: 'uqload', hostKey: 'uqload', label: 'Uqload', quality: 'HD', priority: 84 };
  if (host.includes('ok.ru')) return { id: 'ok', hostKey: 'ok', label: 'OK.ru', quality: 'FHD', priority: 92 };
  if (host.includes('mail.ru')) return { id: 'mail', hostKey: 'mail', label: 'Mail.ru', quality: 'HD', priority: 94 };
  if (host.includes('turbovid')) return { id: 'turbovid', hostKey: 'turbovid', label: 'TurboVid', quality: 'HD', priority: 78 };
  if (host.includes('hgcloud')) return { id: 'hgcloud', hostKey: 'hgcloud', label: 'HGCloud', quality: 'HD', priority: 74 };
  if (host.includes('streamwish')) return { id: 'streamwish', hostKey: 'streamwish', label: 'StreamWish', quality: 'HD', priority: 76 };
  if (host.includes('filemoon')) return { id: 'filemoon', hostKey: 'filemoon', label: 'Filemoon', quality: 'HD', priority: 74 };
  const shortHost = host.replace(/^www\./, '').split('.')[0] || 'mirror';
  return {
    id: shortHost.replace(/[^a-z0-9_-]/g, '') || 'mirror',
    hostKey: shortHost.replace(/[^a-z0-9_-]/g, '') || 'mirror',
    label: shortHost.charAt(0).toUpperCase() + shortHost.slice(1),
    quality: 'HD',
    priority: 65,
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
          if (picked.startsWith('risto--')) ristoSeg = picked.slice(7);
        }
      }
    }

    if (!ristoSeg && candMap.size > 0) {
      const picked = helpers.pickBestCandidate([...candMap.values()], titles, opts.format);
      if (picked.startsWith('risto--')) ristoSeg = picked.slice(7);
    }
  }

  if (!ristoSeg) return null;

  const seriesUrl = `${RISTOANIME_BASE_URL}/series/${ristoSeg}/`;
  const seriesRes = await fetchWithTimeout(seriesUrl, { headers: A4U_HEADERS }, 6500).catch(() => null);
  if (!seriesRes || !seriesRes.ok) return null;
  const p1 = parseRistoEpisodesHtml(await seriesRes.text());
  const pickEp = (eps: Array<{ number: number; url: string; isMovie: boolean }>) =>
    opts.format === 'MOVIE'
      ? eps.find((e) => e.isMovie)?.url || eps.find((e) => e.number === episode)?.url || (eps.length === 1 ? eps[0].url : '')
      : eps.find((e) => e.number === episode)?.url || '';

  let epUrl = pickEp(p1.episodes);
  if (!epUrl && p1.maxPage > 1) {
    const pagesToCheck = Math.min(3, p1.maxPage);
    for (let pg = 2; pg <= pagesToCheck; pg++) {
      const pgRes = await fetchWithTimeout(`${seriesUrl}page/${pg}/`, { headers: A4U_HEADERS }, 6000).catch(() => null);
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

  const preferClean = String(opts.prefer || '').trim().toLowerCase();
  const preferred = preferClean
    ? parsedSources.find((s) => s.id === preferClean || s.id?.startsWith(preferClean.split('_')[0] || preferClean))
    : undefined;
  const candidatePool = preferred ? [preferred] : parsedSources;
  const enrichedSources: WitAnimeResolvedSource[] = [];

  for (const src of candidatePool) {
    let nextSrc = { ...src };
    if (src.id?.startsWith('mp4upload')) {
      if (await isMp4uploadDead(src.url)) continue;
    } else if (src.id?.startsWith('uqload')) {
      const uq = await extractUqloadHls(src.url);
      if (uq.dead) continue;
      if (uq.directUrl) {
        nextSrc = {
          ...src,
          label: `${src.label} Direct`,
          url: uq.directUrl,
          mediaType: 'video',
        };
      }
    }
    enrichedSources.push(nextSrc);
    if (!preferred && enrichedSources.length >= 3) break;
    if (preferred) break;
  }

  if (enrichedSources.length === 0) return null;
  const enrichedById = new Map(enrichedSources.map((s) => [s.id, s]));

  const mirrors: WitAnimeMirrorOption[] = parsedSources.map((orig) => {
    const s = enrichedById.get(orig.id) || orig;
    return {
      id: s.id || 'mirror',
      label: s.label,
      quality: s.quality || 'HD',
      version: 'sub',
      lang: 'ar',
      url: s.url,
      mediaType: s.mediaType || 'iframe',
      referrerPolicy: s.referrerPolicy || 'no-referrer',
    };
  });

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
      { extractMixDropMp4 }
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
    const slugInner = cleanSlug.replace(/^a4u--/, '');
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

