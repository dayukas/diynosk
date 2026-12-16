import { buildMediaProxyPath } from './mediaProxy.ts';
import type {
  WitAnimeMirrorOption,
  WitAnimeResolvedSource,
  WitAnimeStreamResult,
} from './witanimeProxy.ts';

export const MYSEED_BASE_URL = 'https://myseed.sbs';

const MYSEED_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
};

const searchCache = new Map<string, { expiresAt: number; items: MySeedSearchEntry[] }>();
const slugUrlCache = new Map<string, { expiresAt: number; url: string }>();
const filmResultCache = new Map<string, { expiresAt: number; result: WitAnimeStreamResult }>();

export function resetArabicFilmCachesForTests(): void {
  searchCache.clear();
  slugUrlCache.clear();
  filmResultCache.clear();
}

export interface MySeedSearchEntry {
  slug: string;
  title: string;
  url: string;
  isSeries: boolean;
  year: string;
  isDubbed: boolean;
}

export interface MySeedWatchServerRaw {
  serverIndex: string;
  quality: string;
  rawLink: string;
  name: string;
  isDirectArabseed: boolean;
}

function pruneMap<T extends { expiresAt: number }>(map: Map<string, T>, maxEntries: number): void {
  const now = Date.now();
  for (const [k, v] of map) {
    if (v.expiresAt <= now) map.delete(k);
  }
  if (map.size > maxEntries) {
    let remove = map.size - maxEntries;
    for (const k of map.keys()) {
      map.delete(k);
      if (--remove <= 0) break;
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

function decodeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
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

const DEAD_EMBED_DOMAINS = [
  'sibnet.ru',
  'verystream.com',
  'gounlimited.to',
  'uptostream.com',
  'uptobox.com',
  'openload.co',
  'oload.',
  'streamango.com',
];

function isDisallowedEmbedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return true;
  if (h === 'myseed.sbs' || h.endsWith('.myseed.sbs') || h.endsWith('.myseed.pics')) return true;
  for (const pat of DEAD_EMBED_DOMAINS) {
    if (pat.endsWith('.')) {
      if (h.includes(pat)) return true;
    } else if (h === pat || h.endsWith(`.${pat}`)) {
      return true;
    }
  }
  return false;
}

function normalizeExternalHttpsUrl(raw: string): string {
  const clean = decodeHtml(String(raw || '').trim());
  if (!clean) return '';
  const withProto = clean.startsWith('//') ? `https:${clean}` : clean;
  try {
    const u = new URL(withProto);
    if (u.protocol !== 'https:') return '';
    if (isDisallowedEmbedHost(u.hostname)) return '';
    return u.href;
  } catch {
    return '';
  }
}

export function decodeMySeedMirrorUrl(rawLink: string): string {
  const clean = decodeHtml(String(rawLink || '').trim());
  if (!clean) return '';

  // Unwrap https://m.myseed.pics/vid/?id=<base64>
  try {
    const u = new URL(clean.startsWith('/') ? `${MYSEED_BASE_URL}${clean}` : clean);
    if (u.hostname.endsWith('myseed.pics') || u.searchParams.has('id')) {
      const b64 = u.searchParams.get('id') || '';
      if (b64) {
        const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
        const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
        let decoded = '';
        if (typeof Buffer !== 'undefined') {
          decoded = Buffer.from(padded, 'base64').toString('utf8');
        } else if (typeof atob === 'function') {
          decoded = atob(padded);
        }
        const safeDecoded = normalizeExternalHttpsUrl(decoded);
        if (safeDecoded) return safeDecoded;
      }
    }
  } catch {
    // fall through
  }

  return normalizeExternalHttpsUrl(clean);
}

function canonicalMySeedEmbedHost(embedUrl: string): { id: string; label: string; priority: number } {
  let host = '';
  try {
    host = new URL(embedUrl).hostname.toLowerCase();
  } catch {
    host = '';
  }
  if (host.includes('mixdrop') || host.includes('mxdrop')) {
    return { id: 'mixdrop', label: 'MixDrop', priority: 90 };
  }
  if (host.includes('vidmoly')) {
    return { id: 'vidmoly', label: 'Vidmoly', priority: 86 };
  }
  if (host.includes('voe.')) {
    return { id: 'voe', label: 'Voe', priority: 82 };
  }
  if (host.includes('vidara')) {
    return { id: 'vidara', label: 'Vidara', priority: 78 };
  }
  if (host.includes('bysezejataos') || host.includes('filemoon')) {
    return { id: 'filemoon', label: 'Filemoon', priority: 74 };
  }
  if (host.includes('streamwish') || host.includes('wish')) {
    return { id: 'streamwish', label: 'StreamWish', priority: 76 };
  }
  const short = host.replace(/^www\./, '').split('.')[0] || 'mirror';
  const cleanId = short.replace(/[^a-z0-9_-]/g, '') || 'mirror';
  return {
    id: cleanId,
    label: short.charAt(0).toUpperCase() + short.slice(1),
    priority: 65,
  };
}

function qualityScoreLabel(q: string): { label: string; score: number } {
  const num = Number(String(q || '').replace(/[^\d]/g, '')) || 0;
  if (num >= 2160) return { label: '4K', score: 2160 };
  if (num >= 1080) return { label: 'FHD', score: 1080 };
  if (num >= 720) return { label: 'HD', score: 720 };
  return { label: 'SD', score: num || 480 };
}

function normalizeFilmTitleForCompare(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/^(?:فيلم|مسلسل|انمي|برنامج|عرض)\s+/g, '')
    .replace(/\b(?:مترجم|مترجمة|مدبلج|مدبلجة|اون\s*لاين|كامل|كاملة|بجودة|عالية)\b/g, ' ')
    .replace(/الموسم\s+(?:الأول|الاول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d+)/g, ' ')
    .replace(/\b(?:19\d\d|20\d\d)\b/g, ' ')
    .replace(/[:'"’!?.,()[\]{}\-–—_/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugEncodeUrl(rawUrl: string): string {
  const path = rawUrl.replace(/^https:\/\/myseed\.sbs\/?/i, '').replace(/\/+$/, '');
  if (!path) return '';
  if (typeof Buffer !== 'undefined') {
    return `myseed--${Buffer.from(path, 'utf8').toString('base64url')}`;
  }
  return '';
}

function decodeSlugUrl(slug: string): string {
  if (!slug.startsWith('myseed--')) return '';
  const body = slug.slice(8);
  if (!body || typeof Buffer === 'undefined') return '';
  try {
    const decoded = Buffer.from(body, 'base64url').toString('utf8').replace(/^\/+|\/+$/g, '');
    if (!decoded || decoded.includes('..') || decoded.includes('http:') || decoded.includes('https:')) {
      return '';
    }
    return `${MYSEED_BASE_URL}/${decoded}/`;
  } catch {
    return '';
  }
}

export function parseMySeedSearchHtml(html: string): MySeedSearchEntry[] {
  const out: MySeedSearchEntry[] = [];
  const seen = new Set<string>();
  const linkRe = /<a\b([^>]*href=["'](https:\/\/myseed\.sbs\/([^"'?#]+)\/?)["'][^>]*)>/gi;
  let m: RegExpExecArray | null;

  while ((m = linkRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const fullUrl = m[2];
    const pathSeg = (m[3] || '').replace(/\/+$/, '');
    const titleAttr = decodeHtml(attrs.match(/\btitle=["']([^"']+)["']/i)?.[1] || '');
    if (!titleAttr || !pathSeg) continue;
    if (
      /^(find|category|genre|tag|actor|director|escritor|wp-|page|years|quality)\b/i.test(pathSeg) ||
      pathSeg.includes('/page/')
    ) {
      continue;
    }
    const cleanUrl = `${MYSEED_BASE_URL}/${pathSeg}/`;
    if (seen.has(cleanUrl)) continue;
    seen.add(cleanUrl);

    const isSeries = pathSeg.startsWith('selary/') || /^\s*مسلسل\b/i.test(titleAttr);
    const yearMatch = titleAttr.match(/\b(19\d\d|20\d\d)\b/);
    const isDubbed = /مدبلج/.test(titleAttr);
    const slug = slugEncodeUrl(cleanUrl);
    if (!slug) continue;

    out.push({
      slug,
      title: titleAttr,
      url: cleanUrl,
      isSeries,
      year: yearMatch?.[1] || '',
      isDubbed,
    });
  }

  return out;
}

export function pickBestMySeedCandidate(
  entries: MySeedSearchEntry[],
  targetTitles: string[],
  kind: 'Film' | 'Series',
  year?: string
): MySeedSearchEntry | null {
  const cleanTargets = targetTitles.map(normalizeFilmTitleForCompare).filter(Boolean);
  if (entries.length === 0 || cleanTargets.length === 0) return null;

  let best: MySeedSearchEntry | null = null;
  let bestScore = -1;
  const wantSeries = kind === 'Series';

  for (const entry of entries) {
    if (wantSeries && !entry.isSeries && !entry.url.includes('/selary/')) continue;
    if (!wantSeries && (entry.isSeries || entry.url.includes('/selary/'))) continue;

    const normEntry = normalizeFilmTitleForCompare(entry.title);
    if (!normEntry) continue;
    const entryTokens = normEntry.split(' ').filter(Boolean);

    let titleScore = 0;
    for (const target of cleanTargets) {
      if (normEntry === target) {
        titleScore = Math.max(titleScore, 120);
        continue;
      }
      const targetTokens = target.split(' ').filter(Boolean);
      const overlap = targetTokens.filter((t) => entryTokens.includes(t)).length;
      if (overlap === 0) continue;
      const recall = overlap / Math.max(1, targetTokens.length);
      const precision = overlap / Math.max(1, entryTokens.length);
      if (recall >= 0.8 && precision >= 0.5) {
        titleScore = Math.max(titleScore, Math.round(recall * 60 + precision * 35));
      }
    }

    if (titleScore < 50) continue;

    let total = titleScore;
    if (wantSeries && entry.url.includes('/selary/')) total += 25;
    if (year && entry.year) {
      if (entry.year === year) total += 35;
      else total -= 35;
    }
    if (!entry.isDubbed) total += 10;

    if (total > bestScore) {
      bestScore = total;
      best = entry;
    }
  }

  return bestScore >= 60 ? best : null;
}

const ARABIC_ORDINALS: Array<[RegExp, number]> = [
  [/الحاد(?:ي|ى)\s*عشر/i, 11],
  [/الثان(?:ي|ى)\s*عشر/i, 12],
  [/الثالث\s*عشر/i, 13],
  [/الرابع\s*عشر/i, 14],
  [/الخامس\s*عشر/i, 15],
  [/السادس\s*عشر/i, 16],
  [/السابع\s*عشر/i, 17],
  [/الثامن\s*عشر/i, 18],
  [/التاسع\s*عشر/i, 19],
  [/العشرون/i, 20],
  [/الأول|الاول/i, 1],
  [/الثان(?:ي|ى)/i, 2],
  [/الثالث/i, 3],
  [/الرابع/i, 4],
  [/الخامس/i, 5],
  [/السادس/i, 6],
  [/السابع/i, 7],
  [/الثامن/i, 8],
  [/التاسع/i, 9],
  [/العاشر/i, 10],
];

function extractArabicSeasonNumber(text: string): number {
  const decoded = safeDecodeUri(stripTags(text));
  const numMatch =
    decoded.match(/(?:الموسم|season)\s*(\d{1,3})/i) ||
    decoded.match(/\bs(\d{1,3})\b/i);
  if (numMatch) {
    const n = Number(numMatch[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  for (const [re, num] of ARABIC_ORDINALS) {
    if (re.test(decoded)) return num;
  }
  return 0;
}

export function parseMySeedSeasonsHtml(html: string): Array<{ season: number; url: string }> {
  const swIdx = html.search(/class=["'][^"']*seasons__switcher[^"']*["']/i);
  if (swIdx === -1) return [];
  const blockEnd = html.indexOf('</div> </div>', swIdx);
  const block = html.slice(swIdx, blockEnd !== -1 ? blockEnd + 16 : swIdx + 6000);

  const out: Array<{ season: number; url: string }> = [];
  const seen = new Set<number>();
  const aRe = /<a\b([^>]*href=["'](https:\/\/myseed\.sbs\/selary\/[^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = aRe.exec(block)) !== null) {
    const url = m[2];
    const season = extractArabicSeasonNumber(`${m[3] || ''} ${safeDecodeUri(url)}`);
    if (season > 0 && !seen.has(season)) {
      seen.add(season);
      out.push({ season, url });
    }
  }
  return out.sort((a, b) => a.season - b.season);
}

export function parseMySeedEpisodesHtml(html: string): Array<{ episode: number; url: string }> {
  const epIdx = html.search(/class=["'][^"']*episodes__list[^"']*["']/i);
  if (epIdx === -1) return [];
  const after = html.slice(epIdx, epIdx + 65000);
  const nextSectionIdx = after.search(/<(?:footer|aside|section)\b|class=["'][^"']*(?:related|sidebar|comments)/i);
  const block = nextSectionIdx > 20 ? after.slice(0, nextSectionIdx) : after;

  const out: Array<{ episode: number; url: string }> = [];
  const seen = new Set<number>();
  const aRe = /<a\b([^>]*href=["'](https:\/\/myseed\.sbs\/[^"'?#]+)["'][^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  while ((m = aRe.exec(block)) !== null) {
    const attrs = m[1] || '';
    const rawUrl = m[2];
    if (rawUrl.includes('/selary/')) continue;
    const titleAttr = decodeHtml(attrs.match(/\btitle=["']([^"']+)["']/i)?.[1] || '');
    const inner = stripTags(m[3] || '');
    const label = `${titleAttr} ${inner} ${safeDecodeUri(rawUrl)}`;
    const epMatch =
      label.match(/(?:الحلقة|حلقة|episode)\s*(\d{1,4})/i) ||
      label.match(/-ep(?:s|isode)?(\d{1,4})(?:[/-]|$)/i);
    const ep = epMatch ? Number(epMatch[1]) : 0;
    if (ep > 0 && !seen.has(ep)) {
      seen.add(ep);
      out.push({ episode: ep, url: rawUrl.replace(/\/+$/, '') + '/' });
    }
  }

  return out.sort((a, b) => a.episode - b.episode);
}

export function parseMySeedWatchHtml(html: string): {
  postId: string;
  csrfToken: string;
  qualities: string[];
  servers: MySeedWatchServerRaw[];
} {
  const postId =
    html.match(/data-post=["'](\d+)["']/i)?.[1] ||
    html.match(/psot_id["']?\s*:\s*["']?(\d+)/i)?.[1] ||
    '';
  const csrfToken = html.match(/csrf__token["']?\s*[:=]\s*["']([^"']+)["']/i)?.[1] || '';

  const qSet = new Set<string>();
  const qRe = /data-quality=["'](\d{3,4})["']/gi;
  let qm: RegExpExecArray | null;
  while ((qm = qRe.exec(html)) !== null) {
    qSet.add(qm[1]);
  }
  const qualities = [...qSet].sort((a, b) => Number(b) - Number(a));

  const servers: MySeedWatchServerRaw[] = [];
  const liRe = /<li\b([^>]*\bdata-link=["']([^"']+)["'][^>]*)>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = liRe.exec(html)) !== null) {
    const attrs = lm[1] || '';
    const rawLink = decodeHtml(lm[2] || '');
    const serverIndex = attrs.match(/\bdata-server=["']([^"']+)["']/i)?.[1] || '0';
    const quality = attrs.match(/\bdata-qu=["']([^"']+)["']/i)?.[1] || '480';
    const name = decodeHtml(attrs.match(/\bdata-server-name=["']([^"']+)["']/i)?.[1] || 'Server');
    const isDirectArabseed = /\bdata-direct-arabseed=["']1["']/i.test(attrs) || rawLink.includes('vids.php');
    servers.push({ serverIndex, quality, rawLink, name, isDirectArabseed });
  }

  return { postId, csrfToken, qualities, servers };
}

async function resolveMySeedDirectGatewayMp4(
  vidsRelOrAbsUrl: string,
  watchUrl: string
): Promise<string> {
  const vidsUrl = vidsRelOrAbsUrl.startsWith('http')
    ? vidsRelOrAbsUrl
    : `${MYSEED_BASE_URL}/${vidsRelOrAbsUrl.replace(/^\/+/, '')}`;
  const vidsRes = await fetchWithTimeout(
    vidsUrl,
    {
      headers: {
        ...MYSEED_HEADERS,
        Referer: watchUrl,
      },
    },
    6000
  );
  if (!vidsRes.ok) return '';
  const vidsHtml = await vidsRes.text();
  const gwMatch = vidsHtml.match(/<iframe[^>]+src=["'](https:\/\/d\.myseed\.tv\/[^"']+)["']/i);
  const gwUrl = decodeHtml(gwMatch?.[1] || '');
  if (!gwUrl) return '';

  const gwRes = await fetchWithTimeout(
    gwUrl,
    {
      headers: {
        ...MYSEED_HEADERS,
        Referer: `${MYSEED_BASE_URL}/`,
      },
    },
    6000
  );
  if (!gwRes.ok) return '';
  const gwHtml = await gwRes.text();
  const mp4Match =
    gwHtml.match(/<source[^>]+src=["'](https:\/\/[^"']+\.mp4[^"']*)["']/i) ||
    gwHtml.match(/(https:\/\/[^"'\s<>]+\/video\.mp4(?:\?[^"'\s<>]*)?)/i);
  const mp4Url = decodeHtml(mp4Match?.[1] || '');
  if (!mp4Url) return '';

  // MySeed occasionally returns stale CDN nodes with HTTP 404 on a specific quality tier (e.g., 720p).
  // Verify the byte-range response before exposing this tier as a direct playable source.
  try {
    const checkRes = await fetchWithTimeout(
      mp4Url,
      {
        headers: {
          'User-Agent': MYSEED_HEADERS['User-Agent'],
          Referer: 'https://d.myseed.tv/',
          Range: 'bytes=0-1',
        },
      },
      4500
    );
    try {
      await checkRes.body?.cancel();
    } catch {
      // ignore stream cancel error
    }
    if (checkRes.status !== 200 && checkRes.status !== 206) {
      return '';
    }
    const ct = String(checkRes.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html')) return '';
  } catch {
    return '';
  }

  return mp4Url;
}

async function fetchMySeedSearch(query: string, kind: 'Film' | 'Series'): Promise<MySeedSearchEntry[]> {
  const clean = String(query || '').trim();
  if (!clean) return [];
  const cacheKey = `${kind}::${clean.toLowerCase()}`;
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.items;

  const typeParam = kind === 'Series' ? '&type=series' : '&type=movies';
  const res = await fetchWithTimeout(
    `${MYSEED_BASE_URL}/find/?word=${encodeURIComponent(clean)}${typeParam}`,
    { headers: MYSEED_HEADERS },
    6500
  ).catch(() => null);
  let items = res?.ok ? parseMySeedSearchHtml(await res.text()) : [];
  if (items.length === 0) {
    const fallbackRes = await fetchWithTimeout(
      `${MYSEED_BASE_URL}/find/?word=${encodeURIComponent(clean)}`,
      { headers: MYSEED_HEADERS },
      6500
    ).catch(() => null);
    if (fallbackRes?.ok) {
      items = parseMySeedSearchHtml(await fallbackRes.text());
    }
  }
  if (items.length > 0) {
    searchCache.set(cacheKey, { expiresAt: Date.now() + 20 * 60 * 1000, items });
    pruneMap(searchCache, 120);
  }
  return items;
}

export async function resolveArabicFilmSeriesSources(
  opts: {
    slug?: string;
    title?: string;
    titles?: string[];
    kind: 'Film' | 'Series';
    season?: number;
    episode?: number;
    year?: string;
    prefer?: string;
    refresh?: boolean;
  },
  helpers?: {
    extractMixDropMp4?: (url: string) => Promise<string>;
    extractVidmolyHls?: (url: string) => Promise<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }>;
    extractSendvidMp4?: (url: string) => Promise<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }>;
    probeArabicMirrorHealth?: (url: string, referer?: string) => Promise<'ok' | 'challenge' | 'dead'>;
  }
): Promise<WitAnimeStreamResult> {
  const kind = opts.kind;
  const season = Math.max(1, Number(opts.season) || 1);
  const episode = Math.max(1, Number(opts.episode) || 1);
  const year = String(opts.year || '').match(/\b(19\d\d|20\d\d)\b/)?.[1] || '';
  const preferClean = String(opts.prefer || '').trim().toLowerCase();
  const titles = Array.from(
    new Set(
      [opts.title, ...(Array.isArray(opts.titles) ? opts.titles : [])]
        .map((t) => String(t || '').trim())
        .filter(Boolean)
    )
  );

  const resultCacheKey = [
    kind,
    opts.slug || '',
    titles[0]?.toLowerCase() || '',
    year,
    season,
    episode,
  ].join('::');

  if (!opts.refresh) {
    const cached = filmResultCache.get(resultCacheKey);
    if (cached && cached.expiresAt > Date.now() && cached.result.available) {
      if (!preferClean) return cached.result;
      const prefMatch = cached.result.mirrors?.find((m) => m.url && m.id === preferClean);
      if (prefMatch?.url) {
        return {
          ...cached.result,
          sources: [
            {
              id: prefMatch.id,
              label: prefMatch.label,
              url: prefMatch.url,
              quality: prefMatch.quality,
              mediaType: prefMatch.mediaType || 'iframe',
              referrerPolicy: prefMatch.referrerPolicy || 'no-referrer',
            },
          ],
        };
      }
    }
  }

  let entryUrl = decodeSlugUrl(String(opts.slug || '').trim());
  let resolvedSlug = String(opts.slug || '').trim();

  if (!entryUrl && titles.length > 0) {
    const slugKey = `${kind}::${titles[0].toLowerCase()}::${year}`;
    const hit = slugUrlCache.get(slugKey);
    if (hit && hit.expiresAt > Date.now()) {
      entryUrl = hit.url;
      resolvedSlug = slugEncodeUrl(entryUrl);
    } else {
      for (const queryTitle of titles.slice(0, 3)) {
        const cleanQuery = normalizeFilmTitleForCompare(queryTitle) || queryTitle;
        const found = await fetchMySeedSearch(cleanQuery, kind);
        const picked = pickBestMySeedCandidate(found, titles, kind, year);
        if (picked) {
          entryUrl = picked.url;
          resolvedSlug = picked.slug;
          slugUrlCache.set(slugKey, { expiresAt: Date.now() + 24 * 60 * 60 * 1000, url: entryUrl });
          pruneMap(slugUrlCache, 250);
          break;
        }
      }
    }
  }

  if (!entryUrl) {
    return {
      available: false,
      slug: '',
      episode,
      watchUrl: MYSEED_BASE_URL,
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      reason: `Could not find "${titles[0] || 'this title'}" on Arabic ${kind === 'Series' ? 'series' : 'movie'} servers.`,
    };
  }

  let watchTargetBase = entryUrl;
  if (kind === 'Series') {
    const seriesRes = await fetchWithTimeout(entryUrl, { headers: MYSEED_HEADERS }, 7000).catch(() => null);
    if (!seriesRes || !seriesRes.ok) {
      return {
        available: false,
        slug: resolvedSlug,
        episode,
        watchUrl: entryUrl,
        sources: [],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
        reason: 'Arabic series page could not be loaded.',
      };
    }
    let seasonHtml = await seriesRes.text();
    const seasons = parseMySeedSeasonsHtml(seasonHtml);
    if (seasons.length > 0) {
      const targetSeason = seasons.find((s) => s.season === season);
      if (!targetSeason) {
        return {
          available: false,
          slug: resolvedSlug,
          episode,
          watchUrl: entryUrl,
          sources: [],
          mirrors: [],
          downloads: [],
          subtitleTracks: [],
          reason: `Season ${season} is not available yet on Arabic servers.`,
        };
      }
      if (targetSeason.url.replace(/\/+$/, '') !== entryUrl.replace(/\/+$/, '')) {
        const sRes = await fetchWithTimeout(
          targetSeason.url,
          { headers: { ...MYSEED_HEADERS, Referer: entryUrl } },
          7000
        ).catch(() => null);
        if (sRes?.ok) {
          seasonHtml = await sRes.text();
        }
      }
    }

    const episodes = parseMySeedEpisodesHtml(seasonHtml);
    const epMatch = episodes.find((e) => e.episode === episode);
    if (!epMatch) {
      return {
        available: false,
        slug: resolvedSlug,
        episode,
        watchUrl: entryUrl,
        sources: [],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
        reason: `Season ${season} · Episode ${episode} is not available yet on Arabic servers.`,
      };
    }
    watchTargetBase = epMatch.url;
  }

  const watchUrl = `${watchTargetBase.replace(/\/+$/, '')}/watch/`;
  const watchRes = await fetchWithTimeout(
    watchUrl,
    { headers: { ...MYSEED_HEADERS, Referer: watchTargetBase } },
    7000
  ).catch(() => null);
  if (!watchRes || !watchRes.ok) {
    return {
      available: false,
      slug: resolvedSlug,
      episode,
      watchUrl,
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      reason: 'Arabic watch page did not respond.',
    };
  }

  const watchHtml = await watchRes.text();
  const parsedWatch = parseMySeedWatchHtml(watchHtml);
  const qualities = parsedWatch.qualities.length > 0 ? parsedWatch.qualities : ['1080', '720', '480'];
  const initialDirect = parsedWatch.servers.find((s) => s.isDirectArabseed || s.serverIndex === '0');

  const resolveDirectForQuality = async (q: string): Promise<WitAnimeResolvedSource | null> => {
    try {
      let vidsPath = '';
      if (initialDirect && initialDirect.quality === q && initialDirect.rawLink) {
        vidsPath = initialDirect.rawLink;
      } else if (parsedWatch.postId && parsedWatch.csrfToken) {
        const srvRes = await fetchWithTimeout(
          `${MYSEED_BASE_URL}/get__watch__server/`,
          {
            method: 'POST',
            headers: {
              ...MYSEED_HEADERS,
              'X-Requested-With': 'XMLHttpRequest',
              Origin: MYSEED_BASE_URL,
              Referer: watchUrl,
              'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            },
            body: new URLSearchParams({
              post_id: parsedWatch.postId,
              quality: q,
              server: initialDirect?.serverIndex || '0',
              csrf_token: parsedWatch.csrfToken,
            }),
          },
          5500
        );
        if (srvRes.ok) {
          const json = (await srvRes.json()) as { type?: string; server?: string };
          if (json?.type === 'success' && json.server) {
            vidsPath = json.server;
          }
        }
      }
      if (!vidsPath) return null;
      const mp4Url = await resolveMySeedDirectGatewayMp4(vidsPath, watchUrl);
      if (!mp4Url) return null;
      const qMeta = qualityScoreLabel(q);
      return {
        id: `myseed_${q}`,
        label: `MySeed Direct · ${q}p`,
        url: buildMediaProxyPath(mp4Url, { ref: 'myseed', fmt: 'mp4' }),
        quality: qMeta.label,
        mediaType: 'video',
        referrerPolicy: 'no-referrer',
      };
    } catch {
      return null;
    }
  };

  const orderedQualities = [...qualities].sort((a, b) => Number(b) - Number(a)).slice(0, 3);
  const directResults = await Promise.all(orderedQualities.map((q) => resolveDirectForQuality(q)));
  const directSources = directResults.filter((x): x is WitAnimeResolvedSource => Boolean(x));

  type EmbedCandidate = WitAnimeResolvedSource & { priority?: number; hostId?: string };
  const rawEmbedCandidates: EmbedCandidate[] = [];
  const usedEmbedIds = new Set<string>();
  const seenEmbedUrls = new Set<string>();

  for (const srv of parsedWatch.servers) {
    if (srv.isDirectArabseed) continue;
    const decodedUrl = decodeMySeedMirrorUrl(srv.rawLink);
    if (!decodedUrl || seenEmbedUrls.has(decodedUrl)) continue;
    seenEmbedUrls.add(decodedUrl);
    const meta = canonicalMySeedEmbedHost(decodedUrl);
    let id = meta.id;
    let suffix = 2;
    while (usedEmbedIds.has(id)) {
      id = `${meta.id}${suffix++}`;
    }
    usedEmbedIds.add(id);
    rawEmbedCandidates.push({
      id,
      hostId: meta.id,
      label: meta.label,
      url: decodedUrl,
      quality: qualityScoreLabel(srv.quality).label,
      mediaType: 'iframe',
      referrerPolicy: 'no-referrer',
      priority: meta.priority,
    });
  }

  rawEmbedCandidates.sort((a, b) => (b.priority || 0) - (a.priority || 0));

  const verifiedEmbeds: EmbedCandidate[] = [];
  const extractedDirectEmbeds: EmbedCandidate[] = [];
  await Promise.all(
    rawEmbedCandidates.slice(0, 6).map(async (cand) => {
      const hostId = cand.hostId || '';

      if (hostId === 'vidmoly' && helpers?.extractVidmolyHls) {
        const vm = await helpers.extractVidmolyHls(cand.url).catch(() => ({
          dead: false,
          directUrl: '',
          mediaType: 'iframe' as const,
        }));
        if (vm.dead) return;
        if (vm.directUrl) {
          extractedDirectEmbeds.push({
            id: `${cand.id}_hls`,
            label: `${cand.label} Direct`,
            url: vm.directUrl,
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
            priority: cand.priority || 80,
          });
          return;
        }
      }

      if (hostId === 'sendvid' && helpers?.extractSendvidMp4) {
        const sv = await helpers.extractSendvidMp4(cand.url).catch(() => ({
          dead: false,
          directUrl: '',
          mediaType: 'iframe' as const,
        }));
        if (sv.dead) return;
        if (sv.directUrl) {
          extractedDirectEmbeds.push({
            id: `${cand.id}_mp4`,
            label: `${cand.label} Direct`,
            url: sv.directUrl,
            quality: cand.quality,
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
            priority: cand.priority || 78,
          });
          return;
        }
      }

      if (hostId === 'mixdrop' && helpers?.extractMixDropMp4) {
        const mdMp4 = await helpers.extractMixDropMp4(cand.url).catch(() => '');
        if (mdMp4) {
          extractedDirectEmbeds.push({
            id: `${cand.id}_mp4`,
            label: 'MixDrop MP4',
            url: buildMediaProxyPath(mdMp4, { ref: 'mixdrop', fmt: 'mp4' }),
            quality: cand.quality || 'HD',
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
            priority: cand.priority || 70,
          });
          return;
        }
      }

      if (helpers?.probeArabicMirrorHealth) {
        const status = await helpers.probeArabicMirrorHealth(cand.url, watchUrl).catch(() => 'ok' as const);
        if (status === 'dead') return;
        verifiedEmbeds.push({
          ...cand,
          priority: (cand.priority || 60) + (status === 'ok' ? 20 : 0),
        });
      } else {
        verifiedEmbeds.push(cand);
      }
    })
  );

  extractedDirectEmbeds.sort((a, b) => (b.priority || 0) - (a.priority || 0));
  verifiedEmbeds.sort((a, b) => (b.priority || 0) - (a.priority || 0));

  const allSources = [...directSources, ...extractedDirectEmbeds, ...verifiedEmbeds.slice(0, 4)].map((item) => {
    const clean = { ...item } as EmbedCandidate;
    delete clean.priority;
    delete clean.hostId;
    return clean as WitAnimeResolvedSource;
  });

  if (allSources.length === 0) {
    return {
      available: false,
      slug: resolvedSlug,
      episode,
      watchUrl,
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      reason: 'Arabic mirrors are unavailable for this title right now.',
    };
  }

  const mirrors: WitAnimeMirrorOption[] = allSources.map((s) => ({
    id: s.id || 'mirror',
    label: s.label,
    quality: s.quality || 'HD',
    version: 'sub',
    lang: 'ar',
    url: s.url,
    mediaType: s.mediaType || 'iframe',
    referrerPolicy: s.referrerPolicy || 'no-referrer',
  }));

  const selectedSources = preferClean
    ? (() => {
        const picked = mirrors.find((m) => m.id === preferClean);
        if (!picked) return directSources.length > 0 ? directSources : allSources.slice(0, 2);
        return [
          {
            id: picked.id,
            label: picked.label,
            url: picked.url || allSources[0].url,
            quality: picked.quality,
            mediaType: picked.mediaType || 'iframe',
            referrerPolicy: picked.referrerPolicy || 'no-referrer',
          },
        ];
      })()
    : directSources.length > 0
      ? directSources
      : allSources.slice(0, 2);

  const result: WitAnimeStreamResult = {
    available: true,
    slug: resolvedSlug,
    episode,
    watchUrl,
    sources: selectedSources,
    mirrors,
    downloads: [],
    subtitleTracks: [],
  };

  // Keep MySeed result cache short (4 min) since CDN tokens are signed with short lifetimes.
  filmResultCache.set(resultCacheKey, { expiresAt: Date.now() + 4 * 60 * 1000, result });
  pruneMap(filmResultCache, 120);

  return result;
}
