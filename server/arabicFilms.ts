import { buildMediaProxyPath } from './mediaProxy.ts';
import type {
  WitAnimeMirrorOption,
  WitAnimeResolvedSource,
  WitAnimeStreamResult,
} from './witanimeProxy.ts';

export const MYSEED_BASE_URL = 'https://myseed.sbs';
export const AFLAAM_BASE_URL = 'https://aflaam.com';
export const CIMACLUB_BASE_URL = 'https://cimaaclub.net';

const MYSEED_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
};

const searchCache = new Map<string, { expiresAt: number; items: MySeedSearchEntry[] }>();
const aflaamSearchCache = new Map<string, { expiresAt: number; items: AflaamSearchEntry[] }>();
const cimaClubSearchCache = new Map<string, { expiresAt: number; items: CimaClubSearchEntry[] }>();
const slugUrlCache = new Map<string, { expiresAt: number; url: string }>();
const filmResultCache = new Map<string, { expiresAt: number; result: WitAnimeStreamResult }>();
const inFlightFilmSources = new Map<string, Promise<WitAnimeStreamResult>>();

export function resetArabicFilmCachesForTests(): void {
  searchCache.clear();
  aflaamSearchCache.clear();
  cimaClubSearchCache.clear();
  slugUrlCache.clear();
  filmResultCache.clear();
  inFlightFilmSources.clear();
}

export interface AflaamSearchEntry {
  slug: string;
  title: string;
  url: string;
  isSeries: boolean;
  seasonHint: number;
  year: string;
}

export interface CimaClubSearchEntry {
  slug: string;
  title: string;
  url: string;
  itemType: 'film' | 'series' | 'season' | 'episode';
  seasonHint: number;
  episodeHint: number;
  year: string;
  isDubbed: boolean;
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

async function withSoftTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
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
  if (
    h === 'myseed.sbs' ||
    h.endsWith('.myseed.sbs') ||
    h.endsWith('.myseed.pics') ||
    h === 'aflaam.com' ||
    h.endsWith('.aflaam.com') ||
    h === 'cimaaclub.net' ||
    h.endsWith('.cimaaclub.net')
  ) {
    return true;
  }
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
  if (host.includes('uqload')) {
    return { id: 'uqload', label: 'Uqload', priority: 95 };
  }
  if (host.includes('lulustream') || host.includes('luluvdo') || host.includes('luplaylu')) {
    return { id: 'lulustream', label: 'LuluStream', priority: 93 };
  }
  if (host.includes('mixdrop') || host.includes('mxdrop') || host.includes('m1xdrop')) {
    return { id: 'mixdrop', label: 'MixDrop', priority: 91 };
  }
  if (
    host.includes('earnvids') ||
    host.includes('fastvid') ||
    host.includes('fastved') ||
    host.includes('streamwish') ||
    host.includes('filelions') ||
    host.includes('vidhide') ||
    host.includes('fdewsdc') ||
    host.includes('fsdcmo') ||
    host.includes('wish')
  ) {
    return { id: 'earnvids', label: 'EarnVids', priority: 89 };
  }
  if (host.includes('vidmoly')) {
    return { id: 'vidmoly', label: 'Vidmoly', priority: 87 };
  }
  if (host.includes('sendvid')) {
    return { id: 'sendvid', label: 'Sendvid', priority: 85 };
  }
  if (host.includes('mp4upload')) {
    return { id: 'mp4upload', label: 'Mp4upload', priority: 84 };
  }
  if (host === 'ok.ru' || host.endsWith('.ok.ru')) {
    return { id: 'ok', label: 'OK.ru', priority: 84 };
  }
  if (host === 'vk.com' || host.endsWith('.vk.com') || host.includes('vkvideo')) {
    return { id: 'vk', label: 'VK', priority: 83 };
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
  if (host.includes('streamtape')) {
    return { id: 'streamtape', label: 'StreamTape', priority: 73 };
  }
  if (host.includes('dood') || host.includes('ds2play') || host.includes('d000') || host.includes('playmogo')) {
    return { id: 'doodstream', label: 'DoodStream', priority: 72 };
  }
  if (host.includes('vudeo')) {
    return { id: 'vudeo', label: 'Vudeo', priority: 70 };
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

function qualityRankPriority(qualityLabel: string, providerBoost = 0): number {
  const q = qualityLabel.trim().toUpperCase();
  const base =
    q === '4K' ? 300 : q === 'FHD' ? 260 : q === 'HD' ? 220 : 180;
  return base + providerBoost;
}

const ROMAN_TO_DIGIT: Record<string, string> = {
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
};

const WORD_NUM_TO_DIGIT: Record<string, string> = {
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
};

function normalizeFilmTitleForCompare(raw: string): string {
  const base = String(raw || '')
    .toLowerCase()
    .replace(/^(?:فيلم|مسلسل|انمي|برنامج|عرض)\s+/g, '')
    .replace(/(?:^|\s)(?:مترجم|مترجمة|مدبلج|مدبلجة|اون\s*لاين|كامل|كاملة|بجودة|عالية)(?=\s|$)/g, ' ')
    .replace(/الموسم\s+(?:الأول|الاول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d+)/g, ' ')
    .replace(/\b(?:19\d\d|20\d\d)\b/g, ' ')
    .replace(/\b(?:the\s+movie|part|chapter|vol(?:ume)?|episode)\b/g, ' ')
    .replace(/[:'"’!?.,()[\]{}\-–—_/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return '';
  return base
    .split(' ')
    .map((tok) => ROMAN_TO_DIGIT[tok] || WORD_NUM_TO_DIGIT[tok] || tok)
    .join(' ');
}

function extractTrailingSequelNumber(normTitle: string): number {
  const m = normTitle.match(/\b([2-9]|1[0-5])$/);
  return m ? Number(m[1]) : 0;
}

function scoreNormalizedTitleMatch(normEntry: string, cleanTargets: string[]): number {
  const entryTokens = normEntry.split(' ').filter(Boolean);
  const entrySeq = extractTrailingSequelNumber(normEntry);
  let titleScore = 0;

  for (const target of cleanTargets) {
    if (normEntry === target) {
      titleScore = Math.max(titleScore, 120);
      continue;
    }
    const targetSeq = extractTrailingSequelNumber(target);
    const targetTokens = target.split(' ').filter(Boolean);
    const overlap = targetTokens.filter((t) => entryTokens.includes(t)).length;
    if (overlap === 0) continue;
    const recall = overlap / Math.max(1, targetTokens.length);
    const precision = overlap / Math.max(1, entryTokens.length);
    if (recall >= 0.78 && precision >= 0.5) {
      let score = Math.round(recall * 60 + precision * 35);
      // Guard against matching a sequel against the original or wrong numbered entry
      if (targetSeq > 0 && entrySeq > 0 && targetSeq !== entrySeq) score -= 55;
      else if (targetSeq > 0 && entrySeq === 0) score -= 35;
      else if (targetSeq === 0 && entrySeq > 0) score -= 35;
      titleScore = Math.max(titleScore, score);
    }
  }

  return titleScore;
}

export function expandArabicSearchQueries(titles: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const clean = String(raw || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  // First pass: add the primary normalized query for every input title so alt titles are never crowded out
  for (const rawTitle of titles) {
    const normalized = normalizeFilmTitleForCompare(rawTitle);
    if (normalized) add(normalized);
  }

  // Second pass: add cleaned original and colon-head variants
  for (const rawTitle of titles) {
    const stripped = String(rawTitle || '')
      .replace(/\s*\((?:19\d\d|20\d\d|tv|movie|film)\)\s*/gi, ' ')
      .replace(/\bthe\s+movie\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!stripped) continue;
    add(stripped);
    if (stripped.includes(':')) {
      const head = stripped.split(':')[0].trim();
      if (head.length >= 3) add(head);
    }
  }

  return out.slice(0, 6);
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

const TRAILER_OR_PROMO_RE = /(?:^|[\s\-_/])(?:trailer|teaser|promo|اعلان|إعلان|تريلر|ترايلر)(?=$|[\s\-_/])/i;

function isYearMismatch(targetYear: string | undefined, entryYear: string | undefined, maxDiff: number): boolean {
  const t = Number(targetYear || 0);
  const e = Number(entryYear || 0);
  if (!Number.isFinite(t) || !Number.isFinite(e) || t < 1900 || e < 1900) return false;
  return Math.abs(t - e) >= maxDiff;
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
    if (TRAILER_OR_PROMO_RE.test(entry.title)) continue;
    if (isYearMismatch(year, entry.year, wantSeries ? 4 : 2)) continue;

    const normEntry = normalizeFilmTitleForCompare(entry.title);
    if (!normEntry) continue;
    const titleScore = scoreNormalizedTitleMatch(normEntry, cleanTargets);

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

function toAsciiUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).href;
  } catch {
    return encodeURI(rawUrl);
  }
}

function encodeProviderSlug(prefix: string, baseUrl: string, rawUrl: string): string {
  const escapedBase = baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const path = safeDecodeUri(rawUrl).replace(new RegExp(`^${escapedBase}/?`, 'i'), '').replace(/\/+$/, '');
  if (!path || typeof Buffer === 'undefined') return '';
  return `${prefix}--${Buffer.from(path, 'utf8').toString('base64url')}`;
}

function decodeProviderSlug(slug: string, prefix: string, baseUrl: string): string {
  const token = `${prefix}--`;
  if (!slug.startsWith(token)) return '';
  const body = slug.slice(token.length);
  if (!body || typeof Buffer === 'undefined') return '';
  try {
    const decoded = Buffer.from(body, 'base64url').toString('utf8').replace(/^\/+|\/+$/g, '');
    if (!decoded || decoded.includes('..') || decoded.includes('http:') || decoded.includes('https:')) {
      return '';
    }
    return toAsciiUrl(`${baseUrl}/${decoded}`);
  } catch {
    return '';
  }
}

async function verifyByteRangeMp4(mp4Url: string, referer: string): Promise<boolean> {
  try {
    const checkRes = await fetchWithTimeout(
      mp4Url,
      {
        headers: {
          'User-Agent': MYSEED_HEADERS['User-Agent'],
          Referer: referer,
          Range: 'bytes=0-1',
        },
      },
      3500
    );
    try {
      await checkRes.body?.cancel();
    } catch {
      // ignore stream cancel error
    }
    if (checkRes.status !== 200 && checkRes.status !== 206) {
      return false;
    }
    const ct = String(checkRes.headers.get('content-type') || '').toLowerCase();
    return !ct.includes('text/html');
  } catch {
    return false;
  }
}

type ProviderHelpers = {
  extractMixDropMp4?: (url: string) => Promise<string>;
  extractVidmolyHls?: (url: string) => Promise<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }>;
  extractSendvidMp4?: (url: string) => Promise<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }>;
  extractUqloadHls?: (url: string) => Promise<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }>;
  extractLuluStreamHls?: (url: string) => Promise<string>;
  extractEarnVidsStreamWishHls?: (
    url: string
  ) => Promise<{ dead: boolean; directUrl: string; mediaType: 'video' | 'iframe' }>;
  isMp4uploadDead?: (url: string) => Promise<boolean>;
  probeArabicMirrorHealth?: (url: string, referer?: string) => Promise<'ok' | 'challenge' | 'dead'>;
};

type RankedCandidate = WitAnimeResolvedSource & { priority: number; health?: 'ok' | 'challenge' };

async function unwrapExternalEmbeds(
  rawCandidates: Array<{ id: string; hostId: string; label: string; url: string; quality: string; priority: number }>,
  watchUrl: string,
  idPrefix: string,
  helpers?: ProviderHelpers
): Promise<RankedCandidate[]> {
  const results: RankedCandidate[] = [];
  const safeReferer = toAsciiUrl(watchUrl);

  await Promise.all(
    rawCandidates.slice(0, 9).map(async (cand) => {
      if (cand.hostId === 'mp4upload' && helpers?.isMp4uploadDead) {
        const dead = await helpers.isMp4uploadDead(cand.url).catch(() => false);
        if (dead) return;
      }
      const hostId = cand.hostId || '';
      const outId = idPrefix ? `${idPrefix}_${cand.id}` : cand.id;
      const outLabel = idPrefix ? `${idPrefix === 'cc' ? 'CimaClub' : idPrefix} · ${cand.label}` : cand.label;

      if (hostId === 'uqload' && helpers?.extractUqloadHls) {
        const uq = await helpers.extractUqloadHls(cand.url).catch(() => ({
          dead: false,
          directUrl: '',
          mediaType: 'iframe' as const,
        }));
        if (uq.dead) return;
        if (uq.directUrl) {
          results.push({
            id: `${outId}_hls`,
            label: `${outLabel} Direct`,
            url: uq.directUrl,
            quality: cand.quality || 'HD',
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
            priority: qualityRankPriority(cand.quality || 'HD', 4),
            health: 'ok',
          });
          return;
        }
      }

      if (hostId === 'lulustream' && helpers?.extractLuluStreamHls) {
        const luluHls = await helpers.extractLuluStreamHls(cand.url).catch(() => '');
        if (luluHls) {
          results.push({
            id: `${outId}_hls`,
            label: `${outLabel} Direct`,
            url: buildMediaProxyPath(luluHls, { ref: 'lulustream', fmt: 'hls' }),
            quality: cand.quality || 'HD',
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
            priority: qualityRankPriority(cand.quality || 'HD', 3),
            health: 'ok',
          });
          return;
        }
      }

      if (hostId === 'earnvids' && helpers?.extractEarnVidsStreamWishHls) {
        const ev = await helpers.extractEarnVidsStreamWishHls(cand.url).catch(() => ({
          dead: false,
          directUrl: '',
          mediaType: 'iframe' as const,
        }));
        if (ev.dead) return;
        if (ev.directUrl) {
          results.push({
            id: `${outId}_hls`,
            label: `${outLabel} Direct`,
            url: ev.directUrl,
            quality: cand.quality || 'HD',
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
            priority: qualityRankPriority(cand.quality || 'HD', 2),
            health: 'ok',
          });
          return;
        }
      }

      if (hostId === 'vidmoly' && helpers?.extractVidmolyHls) {
        const vm = await helpers.extractVidmolyHls(cand.url).catch(() => ({
          dead: false,
          directUrl: '',
          mediaType: 'iframe' as const,
        }));
        if (vm.dead) return;
        if (vm.directUrl) {
          results.push({
            id: `${outId}_hls`,
            label: `${outLabel} Direct`,
            url: vm.directUrl,
            quality: cand.quality || 'HD',
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
            priority: qualityRankPriority(cand.quality || 'HD', 1),
            health: 'ok',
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
          results.push({
            id: `${outId}_mp4`,
            label: `${outLabel} Direct`,
            url: sv.directUrl,
            quality: cand.quality || 'HD',
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
            priority: qualityRankPriority(cand.quality || 'HD', 0),
            health: 'ok',
          });
          return;
        }
      }

      if (hostId === 'mixdrop' && helpers?.extractMixDropMp4) {
        const mdMp4 = await helpers.extractMixDropMp4(cand.url).catch(() => '');
        if (mdMp4) {
          results.push({
            id: `${outId}_mp4`,
            label: `${outLabel} MP4`,
            url: buildMediaProxyPath(mdMp4, { ref: 'mixdrop', fmt: 'mp4' }),
            quality: cand.quality || 'HD',
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
            priority: qualityRankPriority(cand.quality || 'HD', -1),
            health: 'ok',
          });
          return;
        }
      }

      if (helpers?.probeArabicMirrorHealth) {
        const status = await helpers.probeArabicMirrorHealth(cand.url, safeReferer).catch(() => 'ok' as const);
        if (status === 'dead') return;
        results.push({
          id: outId,
          label: outLabel,
          url: cand.url,
          quality: cand.quality || 'HD',
          mediaType: 'iframe',
          referrerPolicy: 'no-referrer',
          priority: cand.priority + (status === 'ok' ? 20 : -25),
          health: status,
        });
      } else {
        results.push({
          id: outId,
          label: outLabel,
          url: cand.url,
          quality: cand.quality || 'HD',
          mediaType: 'iframe',
          referrerPolicy: 'no-referrer',
          priority: cand.priority,
          health: 'ok',
        });
      }
    })
  );

  return results;
}

/* ---------------- Aflaam (Ad-Free Direct MP4 Cinema & Series) ---------------- */

function cleanAflaamTitle(raw: string): string {
  return stripTags(raw)
    .replace(/^\d+(?:\.\d+)?\s+(?:Blu-?Ray|WEB-?DL|HDTV|HDRip|BRRip|DVD|CAM|TS)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseAflaamSearchHtml(html: string): AflaamSearchEntry[] {
  const map = new Map<string, AflaamSearchEntry>();
  const linkRe = /<a\b[^>]*href=["'](https:\/\/aflaam\.com\/(movie|series)\/\d+\/[^"'?#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  while ((m = linkRe.exec(html)) !== null) {
    const rawUrl = m[1].replace(/\/+$/, '');
    const pathType = m[2].toLowerCase();
    const text = cleanAflaamTitle(m[3] || '');
    const slugUrl = encodeProviderSlug('aflaam', AFLAAM_BASE_URL, rawUrl);
    if (!slugUrl) continue;

    const existing = map.get(rawUrl);
    if (existing && (!text || existing.title)) continue;

    const urlSeg = safeDecodeUri(rawUrl.split('/').pop() || '').replace(/-/g, ' ');
    const title = text || urlSeg;
    if (!title) continue;

    const isSeries = pathType === 'series';
    const yearMatch = title.match(/\b(19\d\d|20\d\d)\b/);
    let seasonHint = 0;
    if (isSeries) {
      seasonHint =
        extractArabicSeasonNumber(title) ||
        Number(title.match(/\s(\d{1,2})$/)?.[1] || 0) ||
        Number(urlSeg.match(/\b(\d{1,2})\s+\d+$/)?.[1] || 0);
    }

    map.set(rawUrl, {
      slug: slugUrl,
      title,
      url: toAsciiUrl(rawUrl),
      isSeries,
      seasonHint,
      year: yearMatch?.[1] || '',
    });
  }

  return [...map.values()];
}

export function pickBestAflaamCandidate(
  entries: AflaamSearchEntry[],
  targetTitles: string[],
  kind: 'Film' | 'Series',
  season = 1,
  year?: string
): AflaamSearchEntry | null {
  const cleanTargets = targetTitles.map(normalizeFilmTitleForCompare).filter(Boolean);
  if (entries.length === 0 || cleanTargets.length === 0) return null;

  let best: AflaamSearchEntry | null = null;
  let bestScore = -1;
  const wantSeries = kind === 'Series';

  for (const entry of entries) {
    if (wantSeries && !entry.isSeries) continue;
    if (!wantSeries && entry.isSeries) continue;

    const baseTitle = wantSeries
      ? entry.title.replace(/\s+(?:season\s*\d+|الموسم\s+.*|\d{1,2})$/i, '').trim()
      : entry.title;
    const normEntry = normalizeFilmTitleForCompare(baseTitle || entry.title);
    if (!normEntry) continue;
    const titleScore = scoreNormalizedTitleMatch(normEntry, cleanTargets);

    if (titleScore < 50) continue;
    if (TRAILER_OR_PROMO_RE.test(entry.title)) continue;
    if (isYearMismatch(year, entry.year, wantSeries ? 4 : 2)) continue;
    if (wantSeries && entry.seasonHint > 0 && entry.seasonHint !== season) continue;

    let total = titleScore;
    if (wantSeries && entry.seasonHint > 0 && entry.seasonHint === season) {
      total += 45;
    } else if (wantSeries && season === 1 && entry.seasonHint === 0) {
      total += 15;
    }
    if (year && entry.year) {
      if (entry.year === year) total += 30;
      else total -= 25;
    }

    if (total > bestScore) {
      bestScore = total;
      best = entry;
    }
  }

  return bestScore >= 60 ? best : null;
}

export function parseAflaamEpisodesHtml(html: string): Array<{ episode: number; url: string }> {
  const out: Array<{ episode: number; url: string }> = [];
  const seen = new Set<number>();
  const aRe = /<a\b([^>]*href=["'](https:\/\/aflaam\.com\/episode\/\d+\/[^"'?#]+)["'][^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  while ((m = aRe.exec(html)) !== null) {
    const rawUrl = m[2];
    const label = `${stripTags(m[3] || '')} ${safeDecodeUri(rawUrl)}`;
    const epMatch =
      label.match(/(?:الحلقة|حلقة|episode)[-_\s]*(\d{1,4})/i) ||
      safeDecodeUri(rawUrl).match(/\/(\d{1,4})$/);
    const ep = epMatch ? Number(epMatch[1]) : 0;
    if (ep > 0 && !seen.has(ep)) {
      seen.add(ep);
      out.push({ episode: ep, url: toAsciiUrl(rawUrl) });
    }
  }
  return out.sort((a, b) => a.episode - b.episode);
}

export function parseAflaamWatchMp4Sources(html: string): Array<{ url: string; qualityNum: string }> {
  const out: Array<{ url: string; qualityNum: string }> = [];
  const seen = new Set<string>();
  const pushMp4 = (rawSrc: string, qHint: string) => {
    const clean = decodeHtml(String(rawSrc || '').trim());
    if (!clean) return;
    const abs = clean.startsWith('//') ? `https:${clean}` : clean;
    if (!/^https:\/\/.+\.mp4/i.test(abs) || seen.has(abs)) return;
    seen.add(abs);
    const inferredQ =
      qHint ||
      abs.match(/[_.-](2160|1080|720|480|360)p?(?:[_./-]|$)/i)?.[1] ||
      '720';
    out.push({ url: abs, qualityNum: inferredQ });
  };

  const sourceRe = /<source\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = sourceRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const src = attrs.match(/\bsrc=["']((?:https?:)?\/\/[^"']+\.mp4[^"']*)["']/i)?.[1] || '';
    const q = attrs.match(/\bsize=["']?(\d{3,4})["']?/i)?.[1] || '';
    pushMp4(src, q);
  }

  if (out.length === 0) {
    const rawRe = /(https:\/\/[^"'\s<>]+\.mp4(?:\?[^"'\s<>]*)?)/gi;
    while ((m = rawRe.exec(html)) !== null) {
      pushMp4(m[1], '');
    }
  }
  return out;
}

async function fetchAflaamSearch(query: string): Promise<AflaamSearchEntry[]> {
  const clean = String(query || '').trim();
  if (!clean) return [];
  const cacheKey = clean.toLowerCase();
  const cached = aflaamSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.items;

  const res = await fetchWithTimeout(
    `${AFLAAM_BASE_URL}/search?q=${encodeURIComponent(clean)}`,
    { headers: MYSEED_HEADERS },
    6500
  ).catch(() => null);
  const items = res?.ok ? parseAflaamSearchHtml(await res.text()) : [];
  if (items.length > 0) {
    aflaamSearchCache.set(cacheKey, { expiresAt: Date.now() + 20 * 60 * 1000, items });
    pruneMap(aflaamSearchCache, 120);
  }
  return items;
}

async function resolveAflaamProviderSources(opts: {
  slug?: string;
  titles: string[];
  kind: 'Film' | 'Series';
  season: number;
  episode: number;
  year: string;
}): Promise<{
  slug: string;
  watchUrl: string;
  candidates: RankedCandidate[];
} | null> {
  let entryUrl = decodeProviderSlug(String(opts.slug || '').trim(), 'aflaam', AFLAAM_BASE_URL);
  if (entryUrl && opts.kind === 'Series') {
    const slugSeason = extractArabicSeasonNumber(safeDecodeUri(entryUrl));
    if (slugSeason > 0 && slugSeason !== opts.season) {
      entryUrl = '';
    }
  }
  let resolvedSlug = entryUrl ? String(opts.slug || '').trim() : '';

  if (!entryUrl && opts.titles.length > 0) {
    const normKey = normalizeFilmTitleForCompare(opts.titles[0]) || opts.titles[0].toLowerCase();
    const slugKey = `aflaam::${opts.kind}::${normKey}::${opts.season}::${opts.year}`;
    const hit = slugUrlCache.get(slugKey);
    if (hit && hit.expiresAt > Date.now()) {
      entryUrl = hit.url;
      resolvedSlug = encodeProviderSlug('aflaam', AFLAAM_BASE_URL, entryUrl);
    } else {
      for (const queryTitle of expandArabicSearchQueries(opts.titles).slice(0, 3)) {
        const found = await fetchAflaamSearch(queryTitle);
        const picked = pickBestAflaamCandidate(found, opts.titles, opts.kind, opts.season, opts.year);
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

  if (!entryUrl) return null;

  let itemPageUrl = entryUrl;
  const itemRes = await fetchWithTimeout(entryUrl, { headers: MYSEED_HEADERS }, 6500).catch(() => null);
  if (!itemRes?.ok) return null;
  let itemHtml = await itemRes.text();

  if (opts.kind === 'Series') {
    const episodes = parseAflaamEpisodesHtml(itemHtml);
    const epMatch = episodes.find((e) => e.episode === opts.episode);
    if (!epMatch) return null;
    itemPageUrl = epMatch.url;
    const epRes = await fetchWithTimeout(
      itemPageUrl,
      { headers: { ...MYSEED_HEADERS, Referer: entryUrl } },
      6500
    ).catch(() => null);
    if (!epRes?.ok) return null;
    itemHtml = await epRes.text();
  }

  const watchLinks = [
    ...new Set(
      [...itemHtml.matchAll(/https:\/\/aflaam\.com\/watch\/\d+\/\d+\/[^"'?#<>\s]+/gi)].map((m) =>
        toAsciiUrl(m[0])
      )
    ),
  ].slice(0, 2);

  if (watchLinks.length === 0) return null;

  const rawMp4s: Array<{ url: string; qualityNum: string }> = [];
  await Promise.all(
    watchLinks.map(async (wLink) => {
      const wRes = await fetchWithTimeout(
        wLink,
        { headers: { ...MYSEED_HEADERS, Referer: itemPageUrl } },
        6500
      ).catch(() => null);
      if (!wRes?.ok) return;
      const wHtml = await wRes.text();
      rawMp4s.push(...parseAflaamWatchMp4Sources(wHtml));
    })
  );

  const byQuality = new Map<string, string>();
  for (const item of rawMp4s) {
    if (!byQuality.has(item.qualityNum)) {
      byQuality.set(item.qualityNum, item.url);
    }
  }

  const verifiedCandidates: RankedCandidate[] = [];
  await Promise.all(
    [...byQuality.entries()].map(async ([qNum, mp4Url]) => {
      const ok = await verifyByteRangeMp4(mp4Url, `${AFLAAM_BASE_URL}/`);
      if (!ok) return;
      const qMeta = qualityScoreLabel(qNum);
      verifiedCandidates.push({
        id: `aflaam_${qNum}`,
        label: `Aflaam Direct · ${qNum}p`,
        url: buildMediaProxyPath(mp4Url, { ref: 'aflaam', fmt: 'mp4' }),
        quality: qMeta.label,
        mediaType: 'video',
        referrerPolicy: 'no-referrer',
        priority: qualityRankPriority(qMeta.label, 6),
        health: 'ok',
      });
    })
  );

  if (verifiedCandidates.length === 0) return null;

  return {
    slug: resolvedSlug,
    watchUrl: watchLinks[0],
    candidates: verifiedCandidates,
  };
}

/* ---------------- CimaClub (2024–2026 Catalog + Multi-Mirror Engine) ---------------- */

function cleanCimaClubTitle(raw: string): string {
  return stripTags(raw)
    .replace(/^(?:افلام|مسلسلات)\s+(?:اجنبي|عربي|انمي|تركي|هندي|اسيوي)\s+/gi, '')
    .replace(/^الحلقة\s+\d+(?:\s+والاخيرة)?\s+(?:افلام|مسلسلات)\s+\S+\s+/gi, '')
    .replace(/^\d+(?:\.\d+)?\s+/g, '')
    .replace(/(?:مشاهدة وتحميل|اون لاين).*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseCimaClubSearchHtml(html: string): CimaClubSearchEntry[] {
  const map = new Map<string, CimaClubSearchEntry>();
  const linkRe =
    /<a\b([^>]*href=["'](https:\/\/cimaaclub\.net\/(film|movie|series|season|episode)\/([^"'?#]+))["'][^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  while ((m = linkRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const fullUrl = toAsciiUrl(m[2]);
    const rawType = m[3].toLowerCase();
    const itemType: CimaClubSearchEntry['itemType'] =
      rawType === 'series'
        ? 'series'
        : rawType === 'season'
          ? 'season'
          : rawType === 'episode'
            ? 'episode'
            : 'film';

    if (map.has(fullUrl)) continue;
    const rawTitle = decodeHtml(attrs.match(/\btitle=["']([^"']+)["']/i)?.[1] || '') || cleanCimaClubTitle(m[5] || '');
    const decodedSlugTitle = safeDecodeUri(m[4] || '').replace(/-/g, ' ');
    const title = rawTitle || decodedSlugTitle;
    if (!title) continue;

    const slug = encodeProviderSlug('cimaclub', CIMACLUB_BASE_URL, fullUrl);
    if (!slug) continue;

    const combinedText = `${title} ${decodedSlugTitle}`;
    const yearMatch = combinedText.match(/\b(19\d\d|20\d\d)\b/);
    const seasonHint = extractArabicSeasonNumber(combinedText);
    const epMatch = combinedText.match(/(?:الحلقة|حلقة|episode)\s*(\d{1,4})/i);

    map.set(fullUrl, {
      slug,
      title,
      url: fullUrl,
      itemType,
      seasonHint,
      episodeHint: epMatch ? Number(epMatch[1]) : 0,
      year: yearMatch?.[1] || '',
      isDubbed: /مدبلج/.test(combinedText),
    });
  }

  return [...map.values()];
}

export function pickBestCimaClubCandidate(
  entries: CimaClubSearchEntry[],
  targetTitles: string[],
  kind: 'Film' | 'Series',
  season = 1,
  year?: string
): CimaClubSearchEntry | null {
  const cleanTargets = targetTitles.map(normalizeFilmTitleForCompare).filter(Boolean);
  if (entries.length === 0 || cleanTargets.length === 0) return null;

  let best: CimaClubSearchEntry | null = null;
  let bestScore = -1;
  const wantSeries = kind === 'Series';

  for (const entry of entries) {
    if (wantSeries && entry.itemType === 'film') continue;
    if (!wantSeries && entry.itemType !== 'film') continue;

    const cleanEntryTitle = wantSeries
      ? entry.title
          .replace(/(?:الموسم\s+.*|الحلقة\s+\d+.*)$/i, '')
          .replace(/\b(?:والاخيرة|والأخيرة)\b/g, ' ')
      : entry.title;
    const normEntry = normalizeFilmTitleForCompare(cleanEntryTitle);
    if (!normEntry) continue;
    const titleScore = scoreNormalizedTitleMatch(normEntry, cleanTargets);

    if (titleScore < 50) continue;
    if (TRAILER_OR_PROMO_RE.test(entry.title)) continue;
    if (isYearMismatch(year, entry.year, wantSeries ? 4 : 2)) continue;
    if (wantSeries && entry.itemType === 'season' && entry.seasonHint > 0 && entry.seasonHint !== season) {
      continue;
    }

    let total = titleScore;
    if (entry.itemType === 'series') total += 30;
    else if (entry.itemType === 'season') total += 20;
    if (wantSeries && entry.seasonHint > 0) {
      if (entry.seasonHint === season) total += 25;
      else total -= 35;
    }
    if (year && entry.year) {
      if (entry.year === year) total += 30;
      else total -= 30;
    }
    if (!entry.isDubbed) total += 10;

    if (total > bestScore) {
      bestScore = total;
      best = entry;
    }
  }

  return bestScore >= 60 ? best : null;
}

export function parseCimaClubWatchScripts(html: string): {
  watchResolveKey: string;
  csrfToken: string;
  servers: Array<{ name: string; resolve_token: string; rank: number }>;
} {
  const watchResolveKey = html.match(/watchResolveKey\s*=\s*["']([^"']+)["']/i)?.[1] || '';
  const csrfToken = html.match(/csrfToken\s*=\s*["']([^"']+)["']/i)?.[1] || '';
  const serversRaw = html.match(/const\s+servers\s*=\s*(\[[^\]]+\])/i)?.[1] || '[]';
  let servers: Array<{ name?: string; resolve_token?: string; rank?: number }> = [];
  try {
    servers = JSON.parse(serversRaw);
  } catch {
    servers = [];
  }
  return {
    watchResolveKey,
    csrfToken,
    servers: servers
      .filter((s) => Boolean(s?.name && s?.resolve_token))
      .map((s, idx) => ({
        name: String(s.name || ''),
        resolve_token: String(s.resolve_token || ''),
        rank: Number(s.rank) || idx + 1,
      })),
  };
}

function inferCimaClubQualityLabel(rawName: string): string {
  const upper = String(rawName || '').toUpperCase();
  if (/\b(?:4K|2160P?)\b/.test(upper)) return '4K';
  if (/\b(?:FHD|1080P?)\b/.test(upper)) return 'FHD';
  if (/\b(?:480P?|360P?|SD)\b/.test(upper)) return 'SD';
  return 'HD';
}

function cimaClubServerMeta(rawName: string): { hostId: string; label: string; priority: number } {
  const lower = rawName.toLowerCase();
  if (lower.includes('uqload')) return { hostId: 'uqload', label: 'Uqload', priority: 95 };
  if (lower.includes('lulustream') || lower.includes('luluvdo') || lower.includes('luplaylu') || lower.includes('lulu')) {
    return { hostId: 'lulustream', label: 'LuluStream', priority: 93 };
  }
  if (lower.includes('mxdrop') || lower.includes('mixdrop') || lower.includes('m1xdrop')) {
    return { hostId: 'mixdrop', label: 'MixDrop', priority: 91 };
  }
  if (
    lower.includes('earnvids') ||
    lower.includes('fsdcmo') ||
    lower.includes('streamwish') ||
    lower.includes('filelions') ||
    lower.includes('vidhide')
  ) {
    return { hostId: 'earnvids', label: rawName.trim() || 'EarnVids', priority: 89 };
  }
  if (lower.includes('vidmoly')) return { hostId: 'vidmoly', label: 'Vidmoly', priority: 87 };
  if (lower.includes('sendvid')) return { hostId: 'sendvid', label: 'Sendvid', priority: 85 };
  if (lower.includes('mp4upload')) return { hostId: 'mp4upload', label: 'Mp4upload', priority: 84 };
  if (lower === 'ok' || lower.includes('ok.ru')) return { hostId: 'ok', label: 'OK.ru', priority: 84 };
  if (lower === 'vk' || lower.includes('vk.com')) return { hostId: 'vk', label: 'VK', priority: 83 };
  if (lower.includes('voe')) return { hostId: 'voe', label: 'Voe', priority: 82 };
  if (lower.includes('streamtape')) return { hostId: 'streamtape', label: 'StreamTape', priority: 73 };
  if (lower.includes('dood') || lower.includes('playmogo')) {
    return { hostId: 'doodstream', label: 'DoodStream', priority: 72 };
  }
  if (lower.includes('vudeo')) return { hostId: 'vudeo', label: 'Vudeo', priority: 70 };
  if (lower.includes('listeamed') || lower.includes('vidguard')) {
    return { hostId: 'vidguard', label: 'VidGuard', priority: 68 };
  }
  return {
    hostId: lower.replace(/[^a-z0-9_-]/g, '') || 'mirror',
    label: rawName.trim() || 'Mirror',
    priority: 64,
  };
}

async function fetchCimaClubSearch(query: string): Promise<CimaClubSearchEntry[]> {
  const clean = String(query || '').trim();
  if (!clean) return [];
  const cacheKey = clean.toLowerCase();
  const cached = cimaClubSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.items;

  const res = await fetchWithTimeout(
    `${CIMACLUB_BASE_URL}/search?s=${encodeURIComponent(clean)}`,
    { headers: MYSEED_HEADERS },
    6500
  ).catch(() => null);
  const items = res?.ok ? parseCimaClubSearchHtml(await res.text()) : [];
  if (items.length > 0) {
    cimaClubSearchCache.set(cacheKey, { expiresAt: Date.now() + 20 * 60 * 1000, items });
    pruneMap(cimaClubSearchCache, 120);
  }
  return items;
}

function collectSeasonAndEpisodeLinks(html: string): {
  seriesLinks: string[];
  seasons: Array<{ season: number; url: string }>;
  episodes: Array<{ episode: number; url: string }>;
} {
  const seriesLinks = [
    ...new Set(
      [...html.matchAll(/https:\/\/cimaaclub\.net\/series\/[^"'?#<>\s]+/gi)].map((m) => toAsciiUrl(m[0]))
    ),
  ];

  const seasons: Array<{ season: number; url: string }> = [];
  const seenSeasons = new Set<number>();
  for (const m of html.matchAll(/https:\/\/cimaaclub\.net\/season\/[^"'?#<>\s]+/gi)) {
    const asciiUrl = toAsciiUrl(m[0]);
    const sNum = extractArabicSeasonNumber(safeDecodeUri(m[0]));
    if (sNum > 0 && !seenSeasons.has(sNum)) {
      seenSeasons.add(sNum);
      seasons.push({ season: sNum, url: asciiUrl });
    }
  }

  const episodes: Array<{ episode: number; url: string }> = [];
  const seenEps = new Set<number>();
  for (const m of html.matchAll(/https:\/\/cimaaclub\.net\/episode\/[^"'?#<>\s]+/gi)) {
    const asciiUrl = toAsciiUrl(m[0]);
    const epMatch = safeDecodeUri(m[0]).match(/(?:الحلقة|حلقة|episode)[-_\s]*(\d{1,4})/i);
    const ep = epMatch ? Number(epMatch[1]) : 0;
    if (ep > 0 && !seenEps.has(ep)) {
      seenEps.add(ep);
      episodes.push({ episode: ep, url: asciiUrl });
    }
  }

  return { seriesLinks, seasons, episodes };
}

async function resolveCimaClubProviderSources(
  opts: {
    slug?: string;
    titles: string[];
    kind: 'Film' | 'Series';
    season: number;
    episode: number;
    year: string;
  },
  helpers?: ProviderHelpers
): Promise<{
  slug: string;
  watchUrl: string;
  candidates: RankedCandidate[];
} | null> {
  let entryUrl = decodeProviderSlug(String(opts.slug || '').trim(), 'cimaclub', CIMACLUB_BASE_URL);
  if (entryUrl && opts.kind === 'Series' && entryUrl.includes('/season/')) {
    const slugSeason = extractArabicSeasonNumber(safeDecodeUri(entryUrl));
    if (slugSeason > 0 && slugSeason !== opts.season) {
      entryUrl = '';
    }
  }
  let resolvedSlug = entryUrl ? String(opts.slug || '').trim() : '';

  if (!entryUrl && opts.titles.length > 0) {
    const normKey = normalizeFilmTitleForCompare(opts.titles[0]) || opts.titles[0].toLowerCase();
    const slugKey = `cimaclub::${opts.kind}::${normKey}::${opts.season}::${opts.year}`;
    const hit = slugUrlCache.get(slugKey);
    if (hit && hit.expiresAt > Date.now()) {
      entryUrl = hit.url;
      resolvedSlug = encodeProviderSlug('cimaclub', CIMACLUB_BASE_URL, entryUrl);
    } else {
      for (const queryTitle of expandArabicSearchQueries(opts.titles).slice(0, 3)) {
        const found = await fetchCimaClubSearch(queryTitle);
        const picked = pickBestCimaClubCandidate(found, opts.titles, opts.kind, opts.season, opts.year);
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

  if (!entryUrl) return null;

  let targetPageUrl = entryUrl;
  const pageRes = await fetchWithTimeout(entryUrl, { headers: MYSEED_HEADERS }, 6500).catch(() => null);
  if (!pageRes?.ok) return null;
  let pageHtml = await pageRes.text();

  if (opts.kind === 'Series') {
    let nav = collectSeasonAndEpisodeLinks(pageHtml);

    // If landed on an episode or season that doesn't show the right season, traverse to /series/
    const directSeason = nav.seasons.find((s) => s.season === opts.season);
    if (!directSeason && nav.seriesLinks[0] && !entryUrl.includes('/series/')) {
      const serRes = await fetchWithTimeout(nav.seriesLinks[0], { headers: MYSEED_HEADERS }, 6500).catch(() => null);
      if (serRes?.ok) {
        pageHtml = await serRes.text();
        targetPageUrl = nav.seriesLinks[0];
        nav = collectSeasonAndEpisodeLinks(pageHtml);
      }
    }

    const matchedSeason = nav.seasons.find((s) => s.season === opts.season);
    if (matchedSeason && matchedSeason.url !== targetPageUrl) {
      const sRes = await fetchWithTimeout(
        matchedSeason.url,
        { headers: { ...MYSEED_HEADERS, Referer: targetPageUrl } },
        6500
      ).catch(() => null);
      if (sRes?.ok) {
        pageHtml = await sRes.text();
        targetPageUrl = matchedSeason.url;
        nav = collectSeasonAndEpisodeLinks(pageHtml);
      }
    } else if (nav.seasons.length > 0 && !matchedSeason) {
      return null;
    }

    const epMatch = nav.episodes.find((e) => e.episode === opts.episode);
    if (!epMatch) return null;
    targetPageUrl = epMatch.url;
    const epRes = await fetchWithTimeout(
      targetPageUrl,
      { headers: { ...MYSEED_HEADERS, Referer: entryUrl } },
      6500
    ).catch(() => null);
    if (!epRes?.ok) return null;
    pageHtml = await epRes.text();
  }

  const watchMatch = pageHtml.match(/https:\/\/cimaaclub\.net\/watch\/[^"'?#<>\s]+/i);
  if (!watchMatch) return null;
  const watchUrl = toAsciiUrl(watchMatch[0]);

  const watchRes = await fetchWithTimeout(
    watchUrl,
    { headers: { ...MYSEED_HEADERS, Referer: targetPageUrl } },
    6500
  ).catch(() => null);
  if (!watchRes?.ok) return null;

  const setCookies =
    typeof watchRes.headers.getSetCookie === 'function'
      ? watchRes.headers.getSetCookie()
      : watchRes.headers.get('set-cookie')
        ? [watchRes.headers.get('set-cookie') as string]
        : [];
  const cookieHeader = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  const watchHtml = await watchRes.text();
  const parsedScripts = parseCimaClubWatchScripts(watchHtml);
  if (!parsedScripts.watchResolveKey || !parsedScripts.csrfToken || parsedScripts.servers.length === 0) {
    return null;
  }

  const rankedServers = parsedScripts.servers
    .map((srv) => ({ srv, meta: cimaClubServerMeta(srv.name), quality: inferCimaClubQualityLabel(srv.name) }))
    .filter(({ srv }) => !/sibnet|4shared|uptostream|uptobox|openload|streamango/i.test(srv.name))
    .sort((a, b) => qualityRankPriority(b.quality, b.meta.priority) - qualityRankPriority(a.quality, a.meta.priority))
    .slice(0, 8);

  const rawEmbeds: Array<{ id: string; hostId: string; label: string; url: string; quality: string; priority: number }> =
    [];
  const usedIds = new Set<string>();
  const seenUrls = new Set<string>();

  await Promise.all(
    rankedServers.map(async ({ srv, meta, quality }) => {
      try {
        const res = await fetchWithTimeout(
          `${CIMACLUB_BASE_URL}/watch/resolve`,
          {
            method: 'POST',
            headers: {
              ...MYSEED_HEADERS,
              Accept: 'application/json',
              'Content-Type': 'application/json',
              'X-CSRF-TOKEN': parsedScripts.csrfToken,
              'X-Requested-With': 'XMLHttpRequest',
              Origin: CIMACLUB_BASE_URL,
              Referer: watchUrl,
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
            body: JSON.stringify({
              key: parsedScripts.watchResolveKey,
              token: srv.resolve_token,
              human_signal: null,
            }),
          },
          5500
        );
        if (!res.ok) return;
        const json = (await res.json()) as { ok?: boolean; url?: string };
        if (!json?.ok || !json.url) return;

        const bridgeUrl = toAsciiUrl(new URL(json.url, CIMACLUB_BASE_URL).href);
        const bridgeRes = await fetchWithTimeout(
          bridgeUrl,
          {
            headers: {
              ...MYSEED_HEADERS,
              Referer: watchUrl,
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
            redirect: 'manual',
          },
          5500
        );

        let rawExternal = '';
        if (bridgeRes.status >= 300 && bridgeRes.status < 400) {
          rawExternal = bridgeRes.headers.get('location') || '';
        } else if (bridgeRes.ok) {
          const bridgeHtml = await bridgeRes.text();
          rawExternal =
            bridgeHtml.match(/<iframe[^>]+src=["']([^"']+)["']/i)?.[1] ||
            bridgeHtml.match(/window\.location(?:\.href)?\s*=\s*["']([^"']+)["']/i)?.[1] ||
            '';
        }
        const safeExternal = normalizeExternalHttpsUrl(rawExternal);
        if (!safeExternal || seenUrls.has(safeExternal)) return;
        seenUrls.add(safeExternal);

        const hostMeta = canonicalMySeedEmbedHost(safeExternal);
        const finalHostId = hostMeta.id === 'mirror' ? meta.hostId : hostMeta.id;
        const finalLabel = hostMeta.id === 'mirror' ? meta.label : hostMeta.label;
        let id = finalHostId;
        let suffix = 2;
        while (usedIds.has(id)) id = `${finalHostId}${suffix++}`;
        usedIds.add(id);

        rawEmbeds.push({
          id,
          hostId: finalHostId,
          label: finalLabel,
          url: safeExternal,
          quality,
          priority: Math.max(meta.priority, hostMeta.priority),
        });
      } catch {
        // ignore single CimaClub mirror resolve failure
      }
    })
  );

  if (rawEmbeds.length === 0) return null;
  rawEmbeds.sort((a, b) => b.priority - a.priority);
  const unpacked = await unwrapExternalEmbeds(rawEmbeds, watchUrl, 'cc', helpers);
  if (unpacked.length === 0) return null;

  return {
    slug: resolvedSlug,
    watchUrl,
    candidates: unpacked,
  };
}

async function resolveMySeedProviderSources(
  opts: {
    slug?: string;
    titles: string[];
    kind: 'Film' | 'Series';
    season: number;
    episode: number;
    year: string;
  },
  helpers?: ProviderHelpers
): Promise<{
  slug: string;
  watchUrl: string;
  candidates: RankedCandidate[];
} | null> {
  let entryUrl = decodeSlugUrl(String(opts.slug || '').trim());
  let resolvedSlug = entryUrl ? String(opts.slug || '').trim() : '';

  if (!entryUrl && opts.titles.length > 0) {
    const normKey = normalizeFilmTitleForCompare(opts.titles[0]) || opts.titles[0].toLowerCase();
    const slugKey = `myseed::${opts.kind}::${normKey}::${opts.year}`;
    const hit = slugUrlCache.get(slugKey);
    if (hit && hit.expiresAt > Date.now()) {
      entryUrl = hit.url;
      resolvedSlug = slugEncodeUrl(entryUrl);
    } else {
      for (const queryTitle of expandArabicSearchQueries(opts.titles).slice(0, 3)) {
        const found = await fetchMySeedSearch(queryTitle, opts.kind);
        const picked = pickBestMySeedCandidate(found, opts.titles, opts.kind, opts.year);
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

  if (!entryUrl) return null;

  let watchTargetBase = entryUrl;
  if (opts.kind === 'Series') {
    const seriesRes = await fetchWithTimeout(entryUrl, { headers: MYSEED_HEADERS }, 7000).catch(() => null);
    if (!seriesRes || !seriesRes.ok) return null;
    let seasonHtml = await seriesRes.text();
    const seasons = parseMySeedSeasonsHtml(seasonHtml);
    if (seasons.length > 0) {
      const targetSeason = seasons.find((s) => s.season === opts.season);
      if (!targetSeason) return null;
      if (targetSeason.url.replace(/\/+$/, '') !== entryUrl.replace(/\/+$/, '')) {
        const sRes = await fetchWithTimeout(
          toAsciiUrl(targetSeason.url),
          { headers: { ...MYSEED_HEADERS, Referer: toAsciiUrl(entryUrl) } },
          7000
        ).catch(() => null);
        if (sRes?.ok) {
          seasonHtml = await sRes.text();
        }
      }
    }

    const episodes = parseMySeedEpisodesHtml(seasonHtml);
    const epMatch = episodes.find((e) => e.episode === opts.episode);
    if (!epMatch) return null;
    watchTargetBase = epMatch.url;
  }

  const watchUrl = toAsciiUrl(`${watchTargetBase.replace(/\/+$/, '')}/watch/`);
  const watchRes = await fetchWithTimeout(
    watchUrl,
    { headers: { ...MYSEED_HEADERS, Referer: toAsciiUrl(watchTargetBase) } },
    7000
  ).catch(() => null);
  if (!watchRes || !watchRes.ok) return null;

  const watchHtml = await watchRes.text();
  const parsedWatch = parseMySeedWatchHtml(watchHtml);
  const qualities = parsedWatch.qualities.length > 0 ? parsedWatch.qualities : ['1080', '720', '480'];
  const initialDirect = parsedWatch.servers.find((s) => s.isDirectArabseed || s.serverIndex === '0');

  const resolveDirectForQuality = async (q: string): Promise<RankedCandidate | null> => {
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
        priority: qualityRankPriority(qMeta.label, 8),
        health: 'ok',
      };
    } catch {
      return null;
    }
  };

  const orderedQualities = [...qualities].sort((a, b) => Number(b) - Number(a)).slice(0, 3);
  const directResults = await Promise.all(orderedQualities.map((q) => resolveDirectForQuality(q)));
  const directSources = directResults.filter((x): x is RankedCandidate => Boolean(x));

  const rawEmbedCandidates: Array<{
    id: string;
    hostId: string;
    label: string;
    url: string;
    quality: string;
    priority: number;
  }> = [];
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
      priority: meta.priority,
    });
  }

  rawEmbedCandidates.sort((a, b) => b.priority - a.priority);
  const embedResults = await unwrapExternalEmbeds(rawEmbedCandidates, watchUrl, '', helpers);
  const allCandidates = [...directSources, ...embedResults];
  if (allCandidates.length === 0) return null;

  return {
    slug: resolvedSlug,
    watchUrl,
    candidates: allCandidates,
  };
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
  helpers?: ProviderHelpers
): Promise<WitAnimeStreamResult> {
  const kind = opts.kind;
  const season = Math.max(1, Number(opts.season) || 1);
  const episode = Math.max(1, Number(opts.episode) || 1);
  const year = String(opts.year || '').match(/\b(19\d\d|20\d\d)\b/)?.[1] || '';
  const preferClean = String(opts.prefer || '').trim().toLowerCase();
  const incomingSlug = String(opts.slug || '').trim();
  const titles = Array.from(
    new Set(
      [opts.title, ...(Array.isArray(opts.titles) ? opts.titles : [])]
        .map((t) => String(t || '').trim())
        .filter(Boolean)
    )
  );

  const resultCacheKey = [
    kind,
    incomingSlug,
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

  const existingFlight = inFlightFilmSources.get(resultCacheKey);
  if (existingFlight && !opts.refresh) {
    const shared = await existingFlight;
    if (!preferClean) return shared;
    const prefMatch = shared.mirrors?.find((m) => m.url && m.id === preferClean);
    if (!prefMatch?.url) return shared;
    return {
      ...shared,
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

  const runMySeed = !incomingSlug || incomingSlug.startsWith('myseed--') || titles.length > 0;
  const runAflaam = !incomingSlug || incomingSlug.startsWith('aflaam--') || titles.length > 0;
  const runCimaClub = !incomingSlug || incomingSlug.startsWith('cimaclub--') || titles.length > 0;

  type ProviderResult = { slug: string; watchUrl: string; candidates: RankedCandidate[] } | null;

  const flight = (async (): Promise<WitAnimeStreamResult> => {
    const PROVIDER_TIMEOUT_MS = 9500;
    const DIRECT_GRACE_WINDOW_MS = 2500;

    const taskEntries: Array<Promise<ProviderResult>> = [];
    if (runMySeed) {
      taskEntries.push(
        withSoftTimeout(
          resolveMySeedProviderSources(
            {
              slug: incomingSlug.startsWith('myseed--') ? incomingSlug : '',
              titles,
              kind,
              season,
              episode,
              year,
            },
            helpers
          ).catch(() => null),
          PROVIDER_TIMEOUT_MS
        )
      );
    }
    if (runAflaam) {
      taskEntries.push(
        withSoftTimeout(
          resolveAflaamProviderSources({
            slug: incomingSlug.startsWith('aflaam--') ? incomingSlug : '',
            titles,
            kind,
            season,
            episode,
            year,
          }).catch(() => null),
          PROVIDER_TIMEOUT_MS
        )
      );
    }
    if (runCimaClub) {
      taskEntries.push(
        withSoftTimeout(
          resolveCimaClubProviderSources(
            {
              slug: incomingSlug.startsWith('cimaclub--') ? incomingSlug : '',
              titles,
              kind,
              season,
              episode,
              year,
            },
            helpers
          ).catch(() => null),
          PROVIDER_TIMEOUT_MS
        )
      );
    }

    // Collect results with a short grace window once any provider yields direct ad-free streams,
    // so one slow Arabic site cannot stall playback start.
    const settledResults: ProviderResult[] = new Array(taskEntries.length).fill(null);
    await new Promise<void>((resolveAll) => {
      let remaining = taskEntries.length;
      if (remaining === 0) {
        resolveAll();
        return;
      }
      let finished = false;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        if (finished) return;
        finished = true;
        if (graceTimer !== undefined) clearTimeout(graceTimer);
        resolveAll();
      };
      taskEntries.forEach((task, idx) => {
        task.then((res) => {
          settledResults[idx] = res;
          remaining--;
          if (remaining <= 0) {
            done();
            return;
          }
          if (
            !graceTimer &&
            res &&
            res.candidates.some((c) => c.mediaType === 'video')
          ) {
            graceTimer = setTimeout(done, DIRECT_GRACE_WINDOW_MS);
          }
        });
      });
    });

    const providers = settledResults.filter(
      (p): p is NonNullable<ProviderResult> => Boolean(p && p.candidates.length > 0)
    );

    if (providers.length === 0) {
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

    const combinedCandidates: RankedCandidate[] = [];
    const usedIds = new Set<string>();
    const usedLabels = new Set<string>();
    const seenUrls = new Set<string>();

    for (const prov of providers) {
      for (const c of prov.candidates) {
        if (!c.url || seenUrls.has(c.url)) continue;
        seenUrls.add(c.url);
        let id = c.id || 'mirror';
        let n = 2;
        while (usedIds.has(id)) {
          id = `${c.id || 'mirror'}_${n++}`;
        }
        usedIds.add(id);

        let label = c.label;
        let ln = 2;
        while (usedLabels.has(label)) {
          label = `${c.label} ${ln++}`;
        }
        usedLabels.add(label);

        combinedCandidates.push({ ...c, id, label });
      }
    }

    combinedCandidates.sort((a, b) => b.priority - a.priority);

    const directCandidates = combinedCandidates.filter((c) => c.mediaType === 'video');
    const cleanIframes = combinedCandidates.filter((c) => c.mediaType !== 'video' && c.health !== 'challenge');
    const challengeIframes = combinedCandidates.filter((c) => c.mediaType !== 'video' && c.health === 'challenge');

    const orderedForMirrors = [
      ...directCandidates,
      ...cleanIframes.slice(0, 8),
      ...challengeIframes.slice(0, 2),
    ];

    const stripCandidateMeta = (item: RankedCandidate): WitAnimeResolvedSource => ({
      id: item.id,
      label: item.label,
      url: item.url,
      quality: item.quality,
      mediaType: item.mediaType || 'iframe',
      referrerPolicy: item.referrerPolicy || 'no-referrer',
    });

    const allClean = orderedForMirrors.map(stripCandidateMeta);
    const directClean = directCandidates.map(stripCandidateMeta);

    const mirrors: WitAnimeMirrorOption[] = allClean.map((s) => ({
      id: s.id || 'mirror',
      label: s.label,
      quality: s.quality || 'HD',
      version: 'sub',
      lang: 'ar',
      url: s.url,
      mediaType: s.mediaType || 'iframe',
      referrerPolicy: s.referrerPolicy || 'no-referrer',
    }));

    const primaryProvider =
      providers.find((p) => p.candidates.some((c) => c.url === allClean[0]?.url)) || providers[0];

    const selectedSources = directClean.length > 0 ? directClean : allClean.slice(0, 2);

    const baseResult: WitAnimeStreamResult = {
      available: true,
      slug: primaryProvider.slug,
      episode,
      watchUrl: primaryProvider.watchUrl,
      sources: selectedSources,
      mirrors,
      downloads: [],
      subtitleTracks: [],
    };

    // Keep result cache short (4 min) since CDN tokens are signed with short lifetimes.
    filmResultCache.set(resultCacheKey, { expiresAt: Date.now() + 4 * 60 * 1000, result: baseResult });
    pruneMap(filmResultCache, 120);

    return baseResult;
  })();

  if (!opts.refresh) {
    inFlightFilmSources.set(resultCacheKey, flight);
  }
  try {
    const resolved = await flight;
    if (!preferClean || !resolved.available) return resolved;
    const picked = resolved.mirrors?.find((m) => m.id === preferClean && m.url);
    if (!picked?.url) return resolved;
    return {
      ...resolved,
      sources: [
        {
          id: picked.id,
          label: picked.label,
          url: picked.url,
          quality: picked.quality,
          mediaType: picked.mediaType || 'iframe',
          referrerPolicy: picked.referrerPolicy || 'no-referrer',
        },
      ],
    };
  } finally {
    if (inFlightFilmSources.get(resultCacheKey) === flight) {
      inFlightFilmSources.delete(resultCacheKey);
    }
  }
}
