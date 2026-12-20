import type {
  AiringScheduleEntry,
  DetailCastMember,
  DetailExtras,
  FranchisePart,
  MediaItem,
  MediaKind,
  OriginStudioHubId,
  PersonFilmography,
  TMDBEpisode,
  TMDBSeason,
} from '../types/media';
import { isForeignArabicSlug } from './playerProviders';

const TMDB_API_KEY = 'ac1271906b48afb25efe70114396f54a';
const JIKAN_BASE_URL = '';

const TMDB_GENRES: Record<number, string> = {
  12: 'Adventure',
  14: 'Fantasy',
  16: 'Animation',
  18: 'Drama',
  27: 'Horror',
  28: 'Action',
  35: 'Comedy',
  36: 'History',
  37: 'Western',
  53: 'Thriller',
  80: 'Crime',
  99: 'Documentary',
  878: 'Sci-Fi',
  9648: 'Mystery',
  10402: 'Music',
  10749: 'Romance',
  10751: 'Family',
  10752: 'War',
  10765: 'Sci-Fi',
  10770: 'TV Movie',
};

export interface FeedPageState {
  nextPage: number;
  hasMore: boolean;
}

export type BrowseFeedKind = 'All' | MediaKind;

const categoryFeedCache = new Map<BrowseFeedKind, MediaItem[]>();
const categoryFeedPageState = new Map<BrowseFeedKind, FeedPageState>();
let explicitAnimeCache: MediaItem[] | null = null;
let explicitAnimePageState: FeedPageState | null = null;

const animeEpisodeCache = new Map<string, number>();
const animeEpisodeMetaCache = new Map<string, Record<number, AnimeEpisodeMeta>>();
const MAX_ANIME_EP_META_CACHE = 40;
const tmdbSeasonCache = new Map<string, TMDBSeason[]>();
const tmdbEpisodeCache = new Map<string, TMDBEpisode[]>();
const detailExtrasCache = new Map<string, DetailExtras>();

export interface AnimeEpisodeMeta {
  episode: number;
  title: string;
  image: string;
  runtime: number;
  airDate?: string;
  overview?: string;
}

async function apiJSON<T = any>(url: string, options: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { ...options, signal });
  let data: any = {};
  try {
    data = await response.json();
  } catch {
    // ignore non-JSON body
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return data as T;
}

const aniListInflight = new Map<string, Promise<any>>();
const aniZipCache = new Map<string, any>();
const aniZipInflight = new Map<string, Promise<any>>();
const MAX_ANIZIP_CACHE = 40;

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchAniListWithRetry(
  query: string,
  variables: Record<string, unknown>,
  signal?: AbortSignal
): Promise<any> {
  const body = JSON.stringify({ query, variables });
  const existing = aniListInflight.get(body);
  if (existing && !signal) return existing;

  const runner = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body,
        signal,
      });
      if (
        attempt === 0 &&
        (response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504)
      ) {
        const retryAfterSec = Number(response.headers.get('retry-after') || 0);
        const delayMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(2500, Math.max(300, retryAfterSec * 1000))
            : 550;
        await sleepWithSignal(delayMs, signal);
        continue;
      }
      let data: any = {};
      try {
        data = await response.json();
      } catch {
        // ignore non-JSON body
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return data;
    }
    throw new Error('AniList request failed');
  })();

  if (!signal) {
    aniListInflight.set(body, runner);
    runner.finally(() => {
      if (aniListInflight.get(body) === runner) aniListInflight.delete(body);
    });
  }
  return runner;
}

async function fetchAniZipMappingsCached(anilistId: string, signal?: AbortSignal): Promise<any | null> {
  const cleanId = String(anilistId || '').trim();
  if (!/^\d+$/.test(cleanId)) return null;
  if (aniZipCache.has(cleanId)) return aniZipCache.get(cleanId);
  const existing = aniZipInflight.get(cleanId);
  if (existing && !signal) return existing;

  const promise = apiJSON<any>(
    `https://api.ani.zip/mappings?anilist_id=${encodeURIComponent(cleanId)}`,
    { headers: { Accept: 'application/json' } },
    signal
  )
    .then((data) => {
      if (data && typeof data === 'object') {
        if (aniZipCache.size >= MAX_ANIZIP_CACHE) {
          const oldest = aniZipCache.keys().next().value;
          if (oldest) aniZipCache.delete(oldest);
        }
        aniZipCache.set(cleanId, data);
      }
      return data;
    })
    .finally(() => {
      if (aniZipInflight.get(cleanId) === promise) aniZipInflight.delete(cleanId);
    });

  if (!signal) aniZipInflight.set(cleanId, promise);
  return promise;
}

function countAiredEpisodesFromAniZip(aniZip: any): number {
  if (!aniZip || typeof aniZip !== 'object') return 0;
  const nowMs = Date.now();
  const episodesObj = aniZip.episodes;
  if (episodesObj && typeof episodesObj === 'object') {
    let maxAired = 0;
    let datedCount = 0;
    for (const [key, rawEp] of Object.entries(episodesObj)) {
      if (!/^\d+$/.test(key)) continue;
      const epNum = Number(key);
      if (!Number.isFinite(epNum) || epNum <= 0) continue;
      const ep = rawEp as any;
      const rawDate = ep?.airDateUtc || ep?.airDate || ep?.airdate;
      if (rawDate) {
        const parsedMs = Date.parse(String(rawDate));
        if (Number.isFinite(parsedMs)) {
          datedCount++;
          if (parsedMs <= nowMs && epNum > maxAired) {
            maxAired = epNum;
          }
          continue;
        }
      }
      if (!datedCount && epNum > maxAired) {
        maxAired = epNum;
      }
    }
    if (datedCount > 0) return maxAired;
    if (maxAired > 0) return maxAired;
  }
  return Math.max(0, Number(aniZip.episodeCount) || 0);
}

export function readSessionApiCache<T = any>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem('diynosk-api-cache-v2:' + key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || Date.now() - Number(entry.savedAt) > 600000) {
      sessionStorage.removeItem('diynosk-api-cache-v2:' + key);
      return null;
    }
    return entry.data as T;
  } catch {
    return null;
  }
}

export function writeSessionApiCache(key: string, data: unknown): void {
  try {
    sessionStorage.setItem('diynosk-api-cache-v2:' + key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // ignore storage limits
  }
}

function readPersistentFeedCache<T = any>(key: string, maxAgeMs = 1000 * 60 * 30): T | null {
  try {
    const raw = localStorage.getItem('diynosk-feed-v1:' + key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || Date.now() - Number(entry.savedAt) > maxAgeMs) {
      return null;
    }
    return entry.data as T;
  } catch {
    return null;
  }
}

function writePersistentFeedCache(key: string, data: unknown): void {
  try {
    localStorage.setItem('diynosk-feed-v1:' + key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // ignore quota errors
  }
}

export function getInstantHomeSnapshot(): {
  tmdb: MediaItem[];
  anime: MediaItem[];
  topRated: MediaItem[];
  newAndAiring: MediaItem[];
  upcoming: MediaItem[];
  weeklySchedule: AiringScheduleEntry[];
} {
  const readFeed = <T = MediaItem>(key: string, maxAgeMs = 1000 * 60 * 60 * 12): T[] =>
    readSessionApiCache<T[]>(key) || readPersistentFeedCache<T[]>(key, maxAgeMs) || [];
  return {
    tmdb: readFeed('home-tmdb'),
    anime: readFeed('home-anime'),
    topRated: readFeed('home-top-rated-v1'),
    newAndAiring: readFeed('home-new-airing-v1'),
    upcoming: readFeed('home-upcoming-v1'),
    weeklySchedule: readFeed<AiringScheduleEntry>('home-weekly-schedule-v1', 1000 * 60 * 60 * 3),
  };
}

export function isAdultAnimeItem(item?: Partial<MediaItem> | null): boolean {
  if (item?.kind !== 'Anime') return false;
  const genres = (item.genres || []).map((v) => String(v).trim().toLowerCase());
  return Boolean(item.isAdult) || genres.some((v) => v === 'hentai' || v === 'adult');
}

export function trustedArtworkUrl(value?: string): string {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' &&
      ['image.tmdb.org', 's4.anilist.co', 'cdn.myanimelist.net', 'images.witanime.site', 'witanime.org'].includes(
        url.hostname
      )
      ? url.href
      : '';
  } catch {
    return '';
  }
}

export function trustedTrailerThumbnail(key?: string): string {
  const value = String(key || '');
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(value)) return '';
  try {
    const url = new URL(`https://i.ytimg.com/vi/${encodeURIComponent(value)}/hqdefault.jpg`);
    return url.protocol === 'https:' && url.hostname === 'i.ytimg.com' ? url.href : '';
  } catch {
    return '';
  }
}

export function normalizeTMDB(item: any): MediaItem | null {
  const type = item.media_type;
  if (type !== 'movie' && type !== 'tv') return null;
  const title = item.title || item.name;
  if (!title) return null;
  const date = item.release_date || item.first_air_date || '';
  return {
    id: item.id,
    apiId: String(item.id),
    title,
    kind: type === 'movie' ? 'Film' : 'Series',
    source: 'TMDB',
    year: date.slice(0, 4),
    rating: Number.isFinite(item.vote_average) && item.vote_average > 0 ? item.vote_average.toFixed(1) : '',
    overview: item.overview || '',
    poster: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
    backdrop: item.backdrop_path ? `https://image.tmdb.org/t/p/w1280${item.backdrop_path}` : '',
    genres: (item.genre_ids || []).map((id: number) => TMDB_GENRES[id]).filter(Boolean),
    originLanguage: typeof item.original_language === 'string' ? item.original_language.toLowerCase() : '',
  };
}

export function normalizeAniList(item: any): MediaItem | null {
  const altTitles = [item.title?.english, item.title?.romaji, item.title?.native, item.title?.userPreferred].filter(
    Boolean
  );
  const title = altTitles[0];
  if (!title) return null;
  const nextEp = Number(item.nextAiringEpisode?.episode) || 0;
  const releasedEp = nextEp > 1 ? nextEp - 1 : 0;
  const totalEp = Number(item.episodes) || 0;
  const statusCue =
    releasedEp > 0
      ? `Ep ${releasedEp} out`
      : totalEp > 0
        ? `${totalEp} eps`
        : '';
  return {
    id: item.id,
    anilistId: item.id,
    malId: item.idMal || '',
    format: item.format || '',
    isAdult: Boolean(item.isAdult),
    title,
    altTitles,
    kind: 'Anime',
    source: 'AniList',
    year: String(item.startDate?.year || ''),
    rating: Number.isFinite(item.averageScore) && item.averageScore > 0 ? (item.averageScore / 10).toFixed(1) : '',
    overview: (item.description || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
    poster: item.coverImage?.extraLarge || item.coverImage?.large || item.coverImage?.medium || '',
    backdrop: item.bannerImage || '',
    genres: item.genres || [],
    originLanguage: 'ja',
    episodes: totalEp,
    nextEpisodeNumber: nextEp || undefined,
    nextAiringAt: item.nextAiringEpisode?.airingAt
      ? Number(item.nextAiringEpisode.airingAt) * 1000
      : undefined,
    statusCue: statusCue || undefined,
  };
}

function normalizeJikan(item: any): MediaItem | null {
  const title = item.title_english || item.title;
  if (!title) return null;
  return {
    id: item.mal_id,
    malId: item.mal_id,
    title,
    kind: item.type === 'Movie' ? 'Film' : 'Anime',
    source: 'Jikan',
    year: String(item.year || item.aired?.prop?.from?.year || ''),
    rating: Number.isFinite(item.score) ? item.score.toFixed(1) : '',
    overview: item.synopsis || '',
    poster: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '',
    backdrop: '',
    genres: (item.genres || []).map((g: any) => g.name).filter(Boolean),
    originLanguage: 'ja',
    episodes: item.episodes || 0,
  };
}

export function normalizeCatalogMatchTitle(raw?: string | null): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b5[\s-]*toubun\b/g, 'go toubun')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function stripAnimeEditionSuffix(normalizedTitle: string): string {
  return normalizedTitle
    .replace(/\b(the )?(movie|film|specials?|ova|ona)(\s+\d+)?$/g, '')
    .trim();
}

function isTmdbAnimatedEntry(item?: Partial<MediaItem> | null): boolean {
  if (!item || item.source !== 'TMDB') return false;
  const genres = Array.isArray(item.genres)
    ? item.genres.map((g) => String(g || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (genres.includes('animation')) return true;
  const originLang = String(item.originLanguage || '').trim().toLowerCase();
  return genres.length === 0 && originLang === 'ja';
}

function collectNormalizedTitles(item?: Partial<MediaItem> | null): string[] {
  if (!item) return [];
  const raw = [item.title, ...(Array.isArray(item.altTitles) ? item.altTitles : [])];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of raw) {
    const norm = normalizeCatalogMatchTitle(candidate);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

function areCatalogYearsCompatible(aYear?: string, bYear?: string): boolean {
  const ya = Number.parseInt(String(aYear || ''), 10);
  const yb = Number.parseInt(String(bYear || ''), 10);
  if (!Number.isFinite(ya) || !Number.isFinite(yb) || ya <= 0 || yb <= 0) return true;
  return Math.abs(ya - yb) <= 1;
}

export function isTmdbAnimeDuplicate(tmdbItem: MediaItem, animeItem: MediaItem): boolean {
  if (tmdbItem.source !== 'TMDB' || animeItem.kind !== 'Anime') return false;
  if (!isTmdbAnimatedEntry(tmdbItem)) return false;

  const tmdbTitles = collectNormalizedTitles(tmdbItem);
  const animeTitles = collectNormalizedTitles(animeItem);
  if (!tmdbTitles.length || !animeTitles.length) return false;

  const yearsClose = areCatalogYearsCompatible(tmdbItem.year, animeItem.year);
  for (const t of tmdbTitles) {
    for (const a of animeTitles) {
      if (t === a && yearsClose) {
        return true;
      }
    }
  }

  const tYear = Number.parseInt(String(tmdbItem.year || ''), 10);
  const aYear = Number.parseInt(String(animeItem.year || ''), 10);
  if (Number.isFinite(tYear) && Number.isFinite(aYear) && tYear === aYear && tYear > 0) {
    const aniFmt = String(animeItem.format || '').toUpperCase();
    const tmdbHasTrailingSymbol = /[*~★☆!]+$/.test(String(tmdbItem.title || '').trim());
    const tmdbIsSpecialOrFilm = tmdbItem.kind === 'Film' || tmdbHasTrailingSymbol;
    const aniIsSpecialOrFilm = ['MOVIE', 'SPECIAL', 'OVA', 'ONA'].includes(aniFmt);
    if (tmdbIsSpecialOrFilm && aniIsSpecialOrFilm) {
      for (const t of tmdbTitles) {
        const tBase = stripAnimeEditionSuffix(t);
        if (tBase.length < 6) continue;
        for (const a of animeTitles) {
          const aBase = stripAnimeEditionSuffix(a);
          if (aBase.length >= 6 && tBase === aBase) {
            return true;
          }
        }
      }
    }
  }

  return false;
}

function mergeAnimeEntryFields(preferred: MediaItem, secondary: MediaItem): MediaItem {
  const mergedAltTitles = [...new Set([...(preferred.altTitles || []), ...(secondary.altTitles || [])].filter(Boolean))];
  return {
    ...preferred,
    altTitles: mergedAltTitles.length ? mergedAltTitles : preferred.altTitles,
    backdrop: preferred.backdrop || secondary.backdrop,
    poster: preferred.poster || secondary.poster,
    witanimeSlug: preferred.witanimeSlug || secondary.witanimeSlug,
    witanimeUrl: preferred.witanimeUrl || secondary.witanimeUrl,
    episodes: preferred.episodes || secondary.episodes,
  };
}

export function dedupeMixedCatalogItems(items: MediaItem[]): MediaItem[] {
  const out: MediaItem[] = [];

  for (const item of items) {
    if (!item) continue;

    if (item.source === 'WitAnime') {
      const witNorm = normalizeCatalogMatchTitle(item.title);
      if (!witNorm) continue;

      let matchedIdx = out.findIndex(
        (existing) =>
          existing.kind === 'Anime' &&
          collectNormalizedTitles(existing).includes(witNorm)
      );

      if (matchedIdx < 0) {
        const witFmt = String(item.format || '').toUpperCase();
        const isEditionEntry =
          /\b(movie|film|specials?|ova|ona)\b/.test(witNorm) ||
          ['MOVIE', 'SPECIAL', 'OVA', 'ONA'].includes(witFmt);
        if (isEditionEntry) {
          const witBase = stripAnimeEditionSuffix(witNorm);
          if (witBase.length >= 6) {
            matchedIdx = out.findIndex((existing) => {
              if (existing.kind !== 'Anime' || existing.witanimeSlug) return false;
              const existingFmt = String(existing.format || '').toUpperCase();
              const existingNorm = normalizeCatalogMatchTitle(existing.title);
              const existingIsEdition =
                ['MOVIE', 'SPECIAL', 'OVA', 'ONA'].includes(existingFmt) ||
                /\b(movie|film|specials?|ova|ona)\b/.test(existingNorm);
              if (!existingIsEdition) return false;
              return collectNormalizedTitles(existing).some(
                (t) => stripAnimeEditionSuffix(t) === witBase
              );
            });
          }
        }
      }

      if (matchedIdx >= 0) {
        out[matchedIdx] = mergeAnimeEntryFields(out[matchedIdx], item);
      } else {
        out.push(item);
      }
      continue;
    }

    if (item.kind === 'Anime') {
      const itemNorm = normalizeCatalogMatchTitle(item.title);
      const sameAnimeIdx = out.findIndex((existing) => {
        if (existing.kind !== 'Anime') return false;
        if (item.anilistId && existing.anilistId && String(item.anilistId) === String(existing.anilistId)) {
          return true;
        }
        return itemNorm.length > 0 && normalizeCatalogMatchTitle(existing.title) === itemNorm && areCatalogYearsCompatible(existing.year, item.year);
      });

      if (sameAnimeIdx >= 0) {
        const existing = out[sameAnimeIdx];
        const preferIncoming =
          item.source === 'AniList' && existing.source !== 'AniList';
        out[sameAnimeIdx] = preferIncoming
          ? mergeAnimeEntryFields(item, existing)
          : mergeAnimeEntryFields(existing, item);
        continue;
      }

      let replacedSlot = -1;
      for (let i = out.length - 1; i >= 0; i--) {
        if (out[i].source === 'TMDB' && isTmdbAnimeDuplicate(out[i], item)) {
          if (replacedSlot < 0) {
            replacedSlot = i;
          } else {
            out.splice(i, 1);
            if (replacedSlot > i) replacedSlot--;
          }
        }
      }

      if (replacedSlot >= 0) {
        out[replacedSlot] = mergeAnimeEntryFields(item, out[replacedSlot]);
      } else {
        out.push(item);
      }
      continue;
    }

    if (item.source === 'TMDB') {
      const dupAnimeIdx = out.findIndex(
        (existing) => existing.kind === 'Anime' && isTmdbAnimeDuplicate(item, existing)
      );
      if (dupAnimeIdx >= 0) {
        if (!out[dupAnimeIdx].backdrop && item.backdrop) {
          out[dupAnimeIdx] = { ...out[dupAnimeIdx], backdrop: item.backdrop };
        }
        continue;
      }
    }

    const itemKeyId = String(item.id || item.apiId || '').trim();
    const itemNorm = normalizeCatalogMatchTitle(item.title);
    const alreadyExists = out.some((existing) => {
      if (existing.kind !== item.kind) return false;
      const existingId = String(existing.id || existing.apiId || '').trim();
      if (itemKeyId && existingId && itemKeyId === existingId) return true;
      return itemNorm.length > 0 && normalizeCatalogMatchTitle(existing.title) === itemNorm && existing.year === item.year;
    });
    if (!alreadyExists) {
      out.push(item);
    }
  }

  return out;
}

export function mergeApiFeedItems(existing: MediaItem[], incoming: MediaItem[]): MediaItem[] {
  return dedupeMixedCatalogItems([...(existing || []), ...(incoming || [])]);
}

export function getCategoryFeedPageState(kind: BrowseFeedKind): FeedPageState {
  if (!categoryFeedPageState.has(kind)) {
    const cached = readSessionApiCache<FeedPageState>(`category-state:${kind}`);
    const initial: FeedPageState = {
      nextPage: kind === 'Anime' || kind === 'All' ? 2 : 3,
      hasMore: true,
    };
    categoryFeedPageState.set(kind, cached && Number(cached.nextPage) > 0 ? cached : initial);
  }
  return categoryFeedPageState.get(kind)!;
}

function setCategoryFeedPageState(kind: BrowseFeedKind, state: FeedPageState): void {
  categoryFeedPageState.set(kind, state);
  writeSessionApiCache(`category-state:${kind}`, state);
}

export function getExplicitAnimePageState(): FeedPageState {
  if (!explicitAnimePageState) {
    const cached = readSessionApiCache<FeedPageState>('explicit-anime-state');
    explicitAnimePageState = cached && Number(cached.nextPage) > 0 ? cached : { nextPage: 2, hasMore: true };
  }
  return explicitAnimePageState;
}

function setExplicitAnimePageState(state: FeedPageState): void {
  explicitAnimePageState = state;
  writeSessionApiCache('explicit-anime-state', state);
}

export function getCachedCategoryFeed(kind: BrowseFeedKind): MediaItem[] | undefined {
  return categoryFeedCache.get(kind);
}

export function getCachedExplicitAnime(): MediaItem[] | null {
  return explicitAnimeCache;
}

export async function fetchHomeTMDB(signal?: AbortSignal): Promise<MediaItem[]> {
  const cached = readSessionApiCache<MediaItem[]>('home-tmdb');
  if (cached) return cached;
  if (!TMDB_API_KEY) throw new Error('TMDB key missing');
  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    include_adult: 'false',
    language: 'en-US',
  });
  const data = await apiJSON(`https://api.themoviedb.org/3/trending/all/week?${params}`, {}, signal);
  const items = (data.results || []).map(normalizeTMDB).filter(Boolean) as MediaItem[];
  writeSessionApiCache('home-tmdb', items);
  if (items.length) writePersistentFeedCache('home-tmdb', items);
  return items;
}

export async function fetchHomeAnime(signal?: AbortSignal): Promise<MediaItem[]> {
  const cached = readSessionApiCache<MediaItem[]>('home-anime');
  if (cached) return cached;
  const query =
    'query { Page(page:1,perPage:16) { media(type:ANIME,isAdult:false,sort:TRENDING_DESC) { id idMal title { english romaji native userPreferred } format bannerImage coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult nextAiringEpisode { episode airingAt } } } }';
  const data = await apiJSON(
    'https://graphql.anilist.co',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query }),
    },
    signal
  );
  if (data.errors?.length) throw new Error('AniList GraphQL error');
  const items = (data.data?.Page?.media || []).map(normalizeAniList).filter(Boolean) as MediaItem[];
  writeSessionApiCache('home-anime', items);
  if (items.length) writePersistentFeedCache('home-anime', items);
  return items;
}

function interleaveFeedGroups(tmdbItems: MediaItem[], animeItems: MediaItem[]): MediaItem[] {
  const out: MediaItem[] = [];
  let t = 0;
  let a = 0;
  while (t < tmdbItems.length || a < animeItems.length) {
    if (t < tmdbItems.length) out.push(tmdbItems[t++]);
    if (t < tmdbItems.length) out.push(tmdbItems[t++]);
    if (a < animeItems.length) out.push(animeItems[a++]);
  }
  return out;
}

async function fetchCategoryFeedNetwork(kind: BrowseFeedKind, signal?: AbortSignal): Promise<MediaItem[]> {
  if (kind === 'All') {
    const params = new URLSearchParams({
      api_key: TMDB_API_KEY,
      include_adult: 'false',
      language: 'en-US',
    });
    const animeQuery =
      'query ($page:Int!) { Page(page:$page,perPage:20) { pageInfo { hasNextPage } media(type:ANIME,isAdult:false,sort:TRENDING_DESC) { id idMal title { english romaji native userPreferred } format bannerImage coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult } } }';

    const [tmdbRes, animeRes] = await Promise.allSettled([
      Promise.all(
        [1, 2].map(async (page) => {
          params.set('page', String(page));
          return apiJSON(`https://api.themoviedb.org/3/trending/all/week?${params}`, {}, signal);
        })
      ),
      apiJSON(
        'https://graphql.anilist.co',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: animeQuery, variables: { page: 1 } }),
        },
        signal
      ),
    ]);

    const tmdbPages = tmdbRes.status === 'fulfilled' ? tmdbRes.value : [];
    const lastTmdbPage = tmdbPages[tmdbPages.length - 1] || {};
    const tmdbItems = tmdbPages.flatMap((page) => page.results || []).map(normalizeTMDB).filter(Boolean) as MediaItem[];
    const tmdbHasMore = 2 < Number(lastTmdbPage.total_pages || 5) && (lastTmdbPage.results || []).length > 0;

    const animePage = animeRes.status === 'fulfilled' ? animeRes.value?.data?.Page : null;
    const animeRaw = animePage?.media || [];
    const animeItems = animeRaw.map(normalizeAniList).filter(Boolean) as MediaItem[];
    const animeHasMore = Boolean(animePage?.pageInfo?.hasNextPage ?? animeRaw.length >= 20);

    if (tmdbRes.status === 'rejected' && animeRes.status === 'rejected') {
      throw new Error('Could not load catalog feed');
    }

    setCategoryFeedPageState('All', {
      nextPage: 2,
      hasMore: tmdbHasMore || animeHasMore,
    });
    return interleaveFeedGroups(tmdbItems, animeItems);
  }

  if (kind === 'Anime') {
    const query =
      'query ($page:Int!) { Page(page:$page,perPage:40) { pageInfo { hasNextPage } media(type:ANIME,isAdult:false,sort:TRENDING_DESC) { id idMal title { english romaji native userPreferred } format coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult } } }';
    const data = await apiJSON(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { page: 1 } }),
      },
      signal
    );
    if (data.errors?.length) throw new Error('AniList GraphQL error');
    const pageData = data.data?.Page;
    setCategoryFeedPageState(kind, {
      nextPage: 2,
      hasMore: Boolean(pageData?.pageInfo?.hasNextPage ?? (pageData?.media || []).length >= 40),
    });
    return (pageData?.media || []).map(normalizeAniList).filter(Boolean) as MediaItem[];
  }

  const media = kind === 'Film' ? 'movie' : 'tv';
  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    include_adult: 'false',
    language: 'en-US',
  });
  const pages = await Promise.all(
    [1, 2].map(async (page) => {
      params.set('page', String(page));
      return apiJSON(`https://api.themoviedb.org/3/trending/${media}/week?${params}`, {}, signal);
    })
  );
  const lastPage = pages[pages.length - 1] || {};
  const totalPages = Number(lastPage.total_pages) || 5;
  setCategoryFeedPageState(kind, {
    nextPage: 3,
    hasMore: totalPages > 2 && (lastPage.results || []).length > 0,
  });
  return pages.flatMap((page) => page.results || []).map(normalizeTMDB).filter(Boolean) as MediaItem[];
}

export async function fetchCategoryFeed(kind: BrowseFeedKind, signal?: AbortSignal): Promise<MediaItem[]> {
  const existing = categoryFeedCache.get(kind);
  if (existing) return existing;
  const cached = readSessionApiCache<MediaItem[]>(`category:${kind}`);
  if (cached) {
    getCategoryFeedPageState(kind);
    const unique = mergeApiFeedItems([], cached);
    if (unique.length !== cached.length) writeSessionApiCache(`category:${kind}`, unique);
    categoryFeedCache.set(kind, unique);
    return unique;
  }
  const raw = await fetchCategoryFeedNetwork(kind, signal);
  const items = mergeApiFeedItems([], raw);
  if (!signal?.aborted) {
    writeSessionApiCache(`category:${kind}`, items);
    categoryFeedCache.set(kind, items);
  }
  getCategoryFeedPageState(kind);
  return items;
}

export async function fetchExplicitAnime(signal?: AbortSignal): Promise<MediaItem[]> {
  if (Array.isArray(explicitAnimeCache)) return explicitAnimeCache;
  const cached = readSessionApiCache<MediaItem[]>('explicit-anime');
  if (cached) {
    explicitAnimeCache = cached;
    getExplicitAnimePageState();
    return cached;
  }
  const query =
    'query ($page:Int!) { Page(page:$page,perPage:40) { pageInfo { hasNextPage } media(type:ANIME,isAdult:true,sort:TRENDING_DESC) { id idMal isAdult title { english romaji native userPreferred } format coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes } } }';
  const data = await apiJSON(
    'https://graphql.anilist.co',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: { page: 1 } }),
    },
    signal
  );
  if (data.errors?.length) throw new Error('AniList explicit anime query failed');
  const pageData = data.data?.Page;
  setExplicitAnimePageState({
    nextPage: 2,
    hasMore: Boolean(pageData?.pageInfo?.hasNextPage ?? (pageData?.media || []).length >= 40),
  });
  explicitAnimeCache = mergeApiFeedItems(
    [],
    (pageData?.media || []).map(normalizeAniList).filter(Boolean) as MediaItem[]
  );
  writeSessionApiCache('explicit-anime', explicitAnimeCache);
  return explicitAnimeCache;
}

export async function fetchNextCategoryFeedPage(kind: BrowseFeedKind, signal?: AbortSignal): Promise<MediaItem[]> {
  const state = getCategoryFeedPageState(kind);
  if (!state.hasMore) return [];
  const page = state.nextPage;

  if (kind === 'All') {
    const tmdbPage = page + 1;
    const params = new URLSearchParams({
      api_key: TMDB_API_KEY,
      include_adult: 'false',
      language: 'en-US',
      page: String(tmdbPage),
    });
    const animeQuery =
      'query ($page:Int!) { Page(page:$page,perPage:20) { pageInfo { hasNextPage } media(type:ANIME,isAdult:false,sort:TRENDING_DESC) { id idMal title { english romaji native userPreferred } format bannerImage coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult } } }';

    const [tmdbRes, animeRes] = await Promise.allSettled([
      apiJSON(`https://api.themoviedb.org/3/trending/all/week?${params}`, {}, signal),
      apiJSON(
        'https://graphql.anilist.co',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: animeQuery, variables: { page } }),
        },
        signal
      ),
    ]);

    if (tmdbRes.status === 'rejected' && animeRes.status === 'rejected') {
      throw new Error('Pagination request failed');
    }

    const tmdbData = tmdbRes.status === 'fulfilled' ? tmdbRes.value : {};
    const tmdbResults = tmdbData.results || [];
    const tmdbItems = tmdbResults.map(normalizeTMDB).filter(Boolean) as MediaItem[];
    const tmdbHasMore = tmdbPage < Number(tmdbData.total_pages || tmdbPage) && tmdbResults.length > 0;

    const animePageData = animeRes.status === 'fulfilled' ? animeRes.value?.data?.Page || {} : {};
    const animeRaw = animePageData.media || [];
    const animeItems = animeRaw.map(normalizeAniList).filter(Boolean) as MediaItem[];
    const animeHasMore = Boolean(animePageData.pageInfo?.hasNextPage ?? animeRaw.length >= 20);

    const items = interleaveFeedGroups(tmdbItems, animeItems);
    setCategoryFeedPageState('All', {
      nextPage: page + 1,
      hasMore: tmdbHasMore || animeHasMore,
    });
    const merged = mergeApiFeedItems(categoryFeedCache.get('All') || [], items);
    categoryFeedCache.set('All', merged);
    writeSessionApiCache('category:All', merged);
    return items;
  }

  if (kind === 'Anime') {
    const query =
      'query ($page:Int!) { Page(page:$page,perPage:40) { pageInfo { hasNextPage } media(type:ANIME,isAdult:false,sort:TRENDING_DESC) { id idMal title { english romaji native userPreferred } format coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult } } }';
    const data = await apiJSON(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { page } }),
      },
      signal
    );
    if (data.errors?.length) throw new Error('AniList pagination request failed');
    const pageData = data.data?.Page || {};
    const raw = pageData.media || [];
    const items = raw.map(normalizeAniList).filter(Boolean) as MediaItem[];
    setCategoryFeedPageState(kind, {
      nextPage: page + 1,
      hasMore: Boolean(pageData.pageInfo?.hasNextPage ?? raw.length >= 40),
    });
    const merged = mergeApiFeedItems(categoryFeedCache.get(kind) || [], items);
    categoryFeedCache.set(kind, merged);
    writeSessionApiCache(`category:${kind}`, merged);
    return items;
  }

  const media = kind === 'Film' ? 'movie' : 'tv';
  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    include_adult: 'false',
    language: 'en-US',
    page: String(page),
  });
  const data = await apiJSON(`https://api.themoviedb.org/3/trending/${media}/week?${params}`, {}, signal);
  const results = data.results || [];
  setCategoryFeedPageState(kind, {
    nextPage: page + 1,
    hasMore: page < Number(data.total_pages || page) && results.length > 0,
  });
  const items = results.map(normalizeTMDB).filter(Boolean) as MediaItem[];
  const merged = mergeApiFeedItems(categoryFeedCache.get(kind) || [], items);
  categoryFeedCache.set(kind, merged);
  writeSessionApiCache(`category:${kind}`, merged);
  return items;
}

export async function fetchNextExplicitAnimePage(signal?: AbortSignal): Promise<MediaItem[]> {
  const state = getExplicitAnimePageState();
  if (!state.hasMore) return [];
  const page = state.nextPage;
  const query =
    'query ($page:Int!) { Page(page:$page,perPage:40) { pageInfo { hasNextPage } media(type:ANIME,isAdult:true,sort:TRENDING_DESC) { id idMal isAdult title { english romaji native userPreferred } format coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes } } }';
  const data = await apiJSON(
    'https://graphql.anilist.co',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: { page } }),
    },
    signal
  );
  if (data.errors?.length) throw new Error('AniList explicit anime pagination failed');
  const pageData = data.data?.Page || {};
  const raw = pageData.media || [];
  const items = raw.map(normalizeAniList).filter(Boolean) as MediaItem[];
  setExplicitAnimePageState({
    nextPage: page + 1,
    hasMore: Boolean(pageData.pageInfo?.hasNextPage ?? raw.length >= 40),
  });
  explicitAnimeCache = mergeApiFeedItems(explicitAnimeCache || [], items);
  writeSessionApiCache('explicit-anime', explicitAnimeCache);
  return items;
}

function titleMatchesQuery(item: MediaItem, query: string): boolean {
  const titles = Array.isArray(item?.altTitles) ? item.altTitles : [String(item?.title || '')];
  const cleanQuery = String(query || '').trim().toLowerCase();
  if (!cleanQuery) return true;
  const ignored = new Set(['the', 'a', 'an', 'of', 'and', 'or', 'in', 'on', 'to', 'for', 'with']);
  const terms = cleanQuery
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((x) => x.length > 1 && !ignored.has(x));
  if (!terms.length) return titles.some((t) => String(t || '').toLowerCase().includes(cleanQuery));
  return titles.some((t) => {
    const words = String(t || '')
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9]+/);
    return terms.every((term) => words.some((word) => word === term || (term.length >= 4 && word.startsWith(term))));
  });
}

async function searchTMDB(query: string, filter: string, signal?: AbortSignal): Promise<MediaItem[]> {
  const cacheKey = `tmdb-search:${filter}:${query.trim().toLowerCase()}`;
  const cached = readSessionApiCache<MediaItem[]>(cacheKey);
  if (cached) return cached;
  if (!TMDB_API_KEY) throw new Error('TMDB key missing');
  const params = new URLSearchParams({
    query,
    include_adult: 'false',
    language: 'en-US',
    page: '1',
    api_key: TMDB_API_KEY,
  });
  const data = await apiJSON(`https://api.themoviedb.org/3/search/multi?${params}`, {}, signal);
  const items = (data.results || [])
    .map(normalizeTMDB)
    .filter(
      (item: MediaItem | null): item is MediaItem =>
        Boolean(item) &&
        ((filter === 'Film' && item!.kind === 'Film') ||
          (filter === 'Series' && item!.kind === 'Series') ||
          !['Film', 'Series'].includes(filter))
    );
  writeSessionApiCache(cacheKey, items);
  return items;
}

async function searchAnime(
  query: string,
  signal?: AbortSignal
): Promise<{ items: MediaItem[]; source: string; aniError?: string; jikanError?: string }> {
  const cacheKey = `anime:${query.trim().toLowerCase()}`;
  const cached = readSessionApiCache<{ items: MediaItem[]; source: string }>(cacheKey);
  if (cached) return cached;
  let aniError = '';
  try {
    const gql =
      'query ($search: String!) { Page(page: 1, perPage: 12) { media(search: $search, type: ANIME, isAdult: false, sort: SEARCH_MATCH) { id idMal title { english romaji native userPreferred } format coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult } } }';
    const data = await apiJSON(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: gql, variables: { search: query } }),
      },
      signal
    );
    if (data.errors?.length) throw new Error('AniList GraphQL error');
    const items = (data.data?.Page?.media || [])
      .map(normalizeAniList)
      .filter((item: MediaItem | null): item is MediaItem => Boolean(item) && !isAdultAnimeItem(item) && titleMatchesQuery(item!, query));
    if (items.length) {
      const result = { items, source: 'AniList' };
      writeSessionApiCache(cacheKey, result);
      return result;
    }
  } catch (error: any) {
    if (signal?.aborted) throw error;
    aniError = error?.message || 'AniList unavailable';
  }
  const base = JIKAN_BASE_URL.replace(/\/+$/, '');
  if (!base) {
    return {
      items: [],
      source: 'Jikan',
      aniError,
      jikanError: 'Jikan public API retired; configure a working Jikan v4 base URL.',
    };
  }
  try {
    const params = new URLSearchParams({ q: query, limit: '12', sfw: 'true' });
    const data = await apiJSON(`${base}/anime?${params}`, {}, signal);
    const items = (data.data || [])
      .map(normalizeJikan)
      .filter((item: MediaItem | null): item is MediaItem => Boolean(item) && !isAdultAnimeItem(item) && titleMatchesQuery(item!, query));
    return { items, source: 'Jikan', aniError };
  } catch (error: any) {
    if (signal?.aborted) throw error;
    return { items: [], source: 'Jikan', aniError, jikanError: error?.message || 'Jikan fallback unavailable' };
  }
}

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

function normalizeWitAnimeCatalogEntry(entry: WitAnimeCatalogEntry): MediaItem {
  return {
    id: entry.slug,
    title: entry.title,
    altTitles: [entry.title],
    kind: 'Anime',
    source: 'WitAnime',
    format: entry.format || 'TV',
    year: '',
    rating: entry.rating || '',
    overview: '',
    poster: trustedArtworkUrl(entry.poster),
    backdrop: '',
    genres: [],
    originLanguage: 'ja',
    episodes: entry.latestEpisode || 0,
    witanimeSlug: entry.slug,
    witanimeUrl: entry.url,
    statusCue: entry.latestEpisode ? `Ep ${entry.latestEpisode} out` : undefined,
  };
}

function readPersistentWitStorage<T = any>(key: string, maxAgeMs: number): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Date.now() - Number(parsed.savedAt || 0) > maxAgeMs) return null;
    return parsed.data as T;
  } catch {
    return null;
  }
}

function writePersistentWitStorage(key: string, data: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // ignore storage quota errors
  }
}

const prewarmedRelayAt = new Map<string, number>();

export const DEFAULT_CLIENT_WITANIME_RELAY_URL = 'https://diynosk.ai.studio';

export function resolveClientWitRelayOrigins(
  rawEnvOverride?: string,
  currentOriginOverride?: string
): string[] {
  try {
    const rawEnv =
      rawEnvOverride !== undefined
        ? rawEnvOverride
        : String((import.meta as any)?.env?.VITE_WITANIME_RELAY_URL || '');
    const effectiveInput = rawEnv.trim() || DEFAULT_CLIENT_WITANIME_RELAY_URL;
    const parts = effectiveInput
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const selfOrigin =
      currentOriginOverride !== undefined
        ? currentOriginOverride
        : typeof window !== 'undefined' && window.location?.origin
          ? window.location.origin
          : '';
    let normalizedSelf = '';
    if (selfOrigin) {
      try {
        normalizedSelf = new URL(selfOrigin).origin;
      } catch {
        normalizedSelf = '';
      }
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of parts) {
      try {
        const u = new URL(raw);
        if (u.protocol !== 'https:') continue;
        if (normalizedSelf && u.origin === normalizedSelf) continue;
        const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
        if (
          !host ||
          host === 'localhost' ||
          host.endsWith('.local') ||
          host.endsWith('.internal') ||
          host.endsWith('.workers.dev') ||
          /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
          /^172\.(1[6-9]|2\d|3[01])\./.test(host)
        ) {
          continue;
        }
        if (!seen.has(u.origin)) {
          seen.add(u.origin);
          out.push(u.origin);
        }
      } catch {
        // ignore invalid relay entry
      }
    }
    return out;
  } catch {
    return [];
  }
}

function resolveClientRelayTimeoutMs(relayOrigin: string): number {
  try {
    const host = new URL(relayOrigin).hostname.toLowerCase();
    if (
      host.endsWith('.onrender.com') ||
      host.endsWith('.hf.space') ||
      host.endsWith('.leapcell.dev')
    ) {
      return 38000;
    }
  } catch {
    // fallback to default timeout
  }
  return 9500;
}

function prewarmWitAnimeRelays(): void {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  const now = Date.now();
  for (const origin of resolveClientWitRelayOrigins()) {
    const lastWarm = prewarmedRelayAt.get(origin) || 0;
    if (now - lastWarm < 8 * 60 * 1000) continue;
    prewarmedRelayAt.set(origin, now);
    void fetch(`${origin}/api/health`, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
    }).catch(() => {});
  }
}

async function fetchRelayJsonWithTimeout<T = any>(
  url: string,
  origin: string,
  signal?: AbortSignal
): Promise<T> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), resolveClientRelayTimeoutMs(origin));
  try {
    return await apiJSON<T>(url, {}, controller.signal);
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onParentAbort);
    }
  }
}

export async function fetchWitAnimeCatalog(
  query = '',
  page = 1,
  signal?: AbortSignal
): Promise<{ items: WitAnimeCatalogEntry[]; source: 'WitAnime'; page: number; query: string }> {
  const cleanQuery = String(query || '').trim();
  const safePage = Math.max(1, Math.min(20, Number(page) || 1));
  const cacheKey = `witanime-cat:${cleanQuery.toLowerCase()}:${safePage}`;
  const cached = readSessionApiCache<{ items: WitAnimeCatalogEntry[]; source: 'WitAnime'; page: number; query: string }>(
    cacheKey
  );
  if (cached && cached.items?.length) return cached;

  prewarmWitAnimeRelays();

  const params = new URLSearchParams();
  if (cleanQuery) params.set('q', cleanQuery);
  if (safePage > 1) params.set('page', String(safePage));
  const qs = params.toString() ? `?${params.toString()}` : '';

  let data: {
    items?: WitAnimeCatalogEntry[];
    source?: 'WitAnime';
    page?: number;
    query?: string;
    rateLimited?: boolean;
    statusCode?: number;
  } = {};
  try {
    data = await apiJSON(`/api/witanime/catalog${qs}`, {}, signal);
  } catch {
    data = { items: [], rateLimited: true };
  }

  let items = Array.isArray(data?.items) ? data.items : [];
  if (items.length === 0 && (data?.rateLimited || data?.statusCode === 403 || data?.statusCode === 401)) {
    for (const relayOrigin of resolveClientWitRelayOrigins()) {
      if (signal?.aborted) break;
      const relayData = await fetchRelayJsonWithTimeout<typeof data>(
        `${relayOrigin}/api/witanime/catalog${qs}`,
        relayOrigin,
        signal
      ).catch(() => null);
      if (relayData?.items?.length) {
        items = relayData.items;
        break;
      }
    }
    if (items.length === 0 && !signal?.aborted) {
      const { fetchWitAnimeCatalogViaNativeBridge, hasWitAnimeNativeBridge } = await import(
        './witanimeNativeBridge'
      );
      if (hasWitAnimeNativeBridge()) {
        const nativeRes = await fetchWitAnimeCatalogViaNativeBridge(cleanQuery, safePage).catch(() => null);
        if (nativeRes?.items?.length) items = nativeRes.items;
      }
    }
  }

  const normalized = {
    items,
    source: 'WitAnime' as const,
    page: Number(data?.page) || safePage,
    query: String(data?.query ?? cleanQuery),
  };
  if (normalized.items.length > 0) {
    writeSessionApiCache(cacheKey, normalized);
    writePersistentWitStorage(`diynosk-wit-cat-v1:${cleanQuery.toLowerCase()}:${safePage}`, normalized);
  }
  return normalized;
}

export async function fetchWitAnimeDetail(
  slug: string,
  signal?: AbortSignal
): Promise<WitAnimeDetail | null> {
  const cleanSlug = String(slug || '').trim();
  if (!cleanSlug) return null;
  const cacheKey = `witanime-detail:${cleanSlug}`;
  const cached = readSessionApiCache<WitAnimeDetail>(cacheKey);
  if (cached) return cached;

  let detail: WitAnimeDetail | null = null;
  try {
    detail = await apiJSON<WitAnimeDetail>(
      `/api/witanime/anime?slug=${encodeURIComponent(cleanSlug)}`,
      {},
      signal
    );
  } catch (err) {
    if (signal?.aborted) throw err;
    detail = null;
  }

  if ((!detail || !detail.episodes?.length) && !signal?.aborted) {
    for (const relayOrigin of resolveClientWitRelayOrigins()) {
      if (signal?.aborted) break;
      const relayDetail = await fetchRelayJsonWithTimeout<WitAnimeDetail>(
        `${relayOrigin}/api/witanime/anime?slug=${encodeURIComponent(cleanSlug)}`,
        relayOrigin,
        signal
      ).catch(() => null);
      if (relayDetail?.slug && relayDetail.episodes?.length) {
        detail = relayDetail;
        break;
      }
      if (!detail && relayDetail?.slug) {
        detail = relayDetail;
      }
    }
  }

  if (detail?.slug) {
    writeSessionApiCache(cacheKey, detail);
    writePersistentWitStorage(`diynosk-wit-detail-v1:${cleanSlug}`, detail);
  }
  return detail || null;
}

function witTitleCacheKey(raw: string): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function witSourcesStorageKey(slugOrTitleKey: string, episode: number, track: 'sub' | 'dub'): string {
  return `diynosk-wit-src-v3:${slugOrTitleKey}::${episode}::${track}`;
}

function isContaminatedWitPayload(res: Partial<WitAnimeStreamResult> | null | undefined): boolean {
  if (!res) return false;
  const slugLower = typeof res.slug === 'string' ? res.slug.trim().toLowerCase() : '';
  if (isForeignArabicSlug(slugLower)) {
    return true;
  }
  const watchLower = typeof res.watchUrl === 'string' ? res.watchUrl.toLowerCase() : '';
  if (watchLower.includes('animee4up.com') || watchLower.includes('ristoanime.cc')) {
    return true;
  }
  const hasMegaMax = (arr?: Array<{ id?: string; label?: string; url?: string }>) =>
    Array.isArray(arr) &&
    arr.some((item) => {
      const id = String(item?.id || '').trim().toLowerCase();
      const label = String(item?.label || '').trim().toLowerCase();
      const url = String(item?.url || '').trim().toLowerCase();
      return (
        /^megamax/.test(id) ||
        /^megamax/.test(label) ||
        url.includes('animee4up.com') ||
        url.includes('ristoanime.cc')
      );
    });
  return hasMegaMax(res.sources) || hasMegaMax(res.mirrors);
}

const publishedSharedWitKeys = new Set<string>();

function scheduleSharedWitPublish(
  res: WitAnimeStreamResult,
  track: 'sub' | 'dub',
  rawTitle: string | undefined,
  rawTitles: string[] | undefined,
  format: string | undefined,
  force = false
): void {
  if (!res?.available || !res.sources?.length || isContaminatedWitPayload(res)) return;
  const dedupeKey = `${res.slug || witTitleCacheKey(rawTitle || '')}::${res.episode || 1}::${track}`;
  if (!force && publishedSharedWitKeys.has(dedupeKey)) return;
  publishedSharedWitKeys.add(dedupeKey);

  const seenTitleNorms = new Set<string>();
  const titleList = [rawTitle || '', ...(rawTitles || [])]
    .map((t) => String(t || '').trim())
    .filter((t) => {
      const norm = witTitleCacheKey(t);
      if (!norm || seenTitleNorms.has(norm)) return false;
      seenTitleNorms.add(norm);
      return true;
    });

  void import('./firebase')
    .then((fb) => fb.publishWitAnimeCacheFromResult(res, track, titleList, format || ''))
    .catch(() => {});
}

export async function fetchWitAnimeSources(
  opts: {
    slug?: string;
    title?: string;
    titles?: string[];
    format?: string;
    episode?: number;
    prefer?: string;
    track?: 'sub' | 'dub';
    refresh?: boolean;
  },
  signal?: AbortSignal
): Promise<WitAnimeStreamResult> {
  const episode = Math.max(1, Number(opts.episode) || 1);
  const track = opts.track === 'dub' ? 'dub' : 'sub';
  const rawIncomingSlug = String(opts.slug || '').trim();
  const cleanSlug = isForeignArabicSlug(rawIncomingSlug) ? '' : rawIncomingSlug;
  const titleNorm = witTitleCacheKey(opts.title || opts.titles?.[0] || '');
  const slugStorageKey = titleNorm
    ? `diynosk-wit-slug-v1:${titleNorm}:${String(opts.format || '').toUpperCase()}`
    : '';
  const cachedMappedSlug = slugStorageKey
    ? readPersistentWitStorage<string>(slugStorageKey, 1000 * 60 * 60 * 24 * 30) || ''
    : '';
  const mappedSlug =
    cleanSlug || (cachedMappedSlug && !isForeignArabicSlug(cachedMappedSlug) ? cachedMappedSlug : '');

  const primaryStorageKey = mappedSlug
    ? witSourcesStorageKey(`slug:${mappedSlug}`, episode, track)
    : titleNorm
      ? witSourcesStorageKey(`title:${titleNorm}`, episode, track)
      : '';

  if (!opts.refresh && primaryStorageKey) {
    const stored = readPersistentWitStorage<WitAnimeStreamResult>(
      primaryStorageKey,
      1000 * 60 * 60 * 24 * 7
    );
    if (stored && isContaminatedWitPayload(stored)) {
      try {
        window.localStorage?.removeItem(primaryStorageKey);
      } catch {
        // ignore storage errors
      }
    } else if (stored && stored.available && Array.isArray(stored.sources) && stored.sources.length > 0) {
      const primaryIsDirectVideo = stored.sources[0]?.mediaType === 'video';
      const storedFreshForDirect =
        !primaryIsDirectVideo ||
        Boolean(readPersistentWitStorage(primaryStorageKey, 1000 * 60 * 60 * 3));
      if (storedFreshForDirect) {
        scheduleSharedWitPublish(stored, track, opts.title, opts.titles, opts.format);
        if (!opts.prefer) {
          return stored;
        }
        const prefKey = opts.prefer.trim().toLowerCase();
        const prefBase = prefKey.split('_')[0] || prefKey;
        const matchedMirror = stored.mirrors?.find(
          (m) => m.url && (m.id === prefKey || m.id.split('_')[0] === prefBase)
        );
        if (matchedMirror?.url) {
          return {
            ...stored,
            sources: [
              {
                id: matchedMirror.id,
                label: matchedMirror.label,
                url: matchedMirror.url,
                quality: matchedMirror.quality,
                mediaType: matchedMirror.mediaType || 'iframe',
                referrerPolicy: matchedMirror.referrerPolicy || 'no-referrer',
              },
            ],
          };
        }
      }
    }
  }

  prewarmWitAnimeRelays();

  const params = new URLSearchParams();
  if (mappedSlug || cleanSlug) params.set('slug', mappedSlug || cleanSlug);
  if (opts.title) params.set('title', opts.title);
  if (Array.isArray(opts.titles)) {
    for (const t of opts.titles.slice(0, 6)) {
      if (t) params.append('titles', t);
    }
  }
  if (opts.format) params.set('format', opts.format);
  params.set('episode', String(episode));
  if (opts.prefer) params.set('prefer', opts.prefer);
  params.set('track', track);
  params.set('v', 'wit3');
  if (opts.refresh) params.set('refresh', '1');

  let result: WitAnimeStreamResult;
  try {
    result = await apiJSON<WitAnimeStreamResult>(`/api/witanime/sources?${params.toString()}`, {}, signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    result = {
      available: false,
      slug: mappedSlug || cleanSlug,
      episode,
      watchUrl: 'https://witanime.site',
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      statusCode: 502,
      reason: 'Could not reach WitAnime stream resolver.',
    };
  }

  if (isContaminatedWitPayload(result)) {
    result = {
      available: false,
      slug: '',
      episode,
      watchUrl: 'https://witanime.site',
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      statusCode: 502,
      reason: 'WitAnime cache invalidated — please retry for native WitAnime servers.',
    };
  }

  if (!result.available && !signal?.aborted && (result.statusCode === 403 || result.statusCode === 401 || result.statusCode === 429 || result.statusCode === 502)) {
    for (const relayOrigin of resolveClientWitRelayOrigins()) {
      if (signal?.aborted) break;
      const relayParams = new URLSearchParams(params);
      if (result.slug && !relayParams.get('slug')) {
        relayParams.set('slug', result.slug);
      }
      const relayRes = await fetchRelayJsonWithTimeout<WitAnimeStreamResult>(
        `${relayOrigin}/api/witanime/sources?${relayParams.toString()}`,
        relayOrigin,
        signal
      ).catch(() => null);
      if (relayRes?.available && relayRes.sources?.length && !isContaminatedWitPayload(relayRes)) {
        result = relayRes;
        break;
      }
      if (!result.slug && relayRes?.slug && !isForeignArabicSlug(relayRes.slug)) {
        result = { ...result, slug: relayRes.slug };
      }
    }

    if (!result.available && !signal?.aborted) {
      try {
        const { lookupSharedWitEpisode, lookupSharedWitSlugFromTitles } = await import(
          '../../server/witanimeCacheStore'
        );
        let sharedSlug = result.slug || mappedSlug || cleanSlug;
        if (!sharedSlug) {
          const seenTitleNorms = new Set<string>();
          const allTitles = [opts.title || '', ...(opts.titles || [])]
            .map((t) => String(t || '').trim())
            .filter((t) => {
              const norm = witTitleCacheKey(t);
              if (!norm || seenTitleNorms.has(norm)) return false;
              seenTitleNorms.add(norm);
              return true;
            });
          sharedSlug = await lookupSharedWitSlugFromTitles(allTitles, opts.format || '');
        }
        if (sharedSlug) {
          const sharedEp = await lookupSharedWitEpisode({
            slug: sharedSlug,
            episode,
            track,
            prefer: opts.prefer || '',
          });
          if (sharedEp?.available && sharedEp.sources?.length && !isContaminatedWitPayload(sharedEp)) {
            result = sharedEp;
          } else if (!result.slug) {
            result = { ...result, slug: sharedSlug };
          }
        }
      } catch {
        // shared Firestore cache lookup is best-effort
      }
    }

    if (!result.available) {
      const { hasWitAnimeNativeBridge, resolveWitAnimeViaNativeBridge } = await import(
        './witanimeNativeBridge'
      );
      if (hasWitAnimeNativeBridge()) {
        const nativeCandidateSlug = isForeignArabicSlug(mappedSlug || cleanSlug)
          ? ''
          : mappedSlug || cleanSlug;
        const nativeRes = await resolveWitAnimeViaNativeBridge({
          slug: nativeCandidateSlug,
          title: opts.title,
          titles: opts.titles,
          format: opts.format,
          episode,
          prefer: opts.prefer,
          track,
        }).catch(() => null);
        if (nativeRes && (nativeRes.available || nativeRes.slug) && !isContaminatedWitPayload(nativeRes)) {
          result = nativeRes;
        }
      }
    }
  }

  if (!result.available && primaryStorageKey) {
    const stale = readPersistentWitStorage<WitAnimeStreamResult>(
      primaryStorageKey,
      1000 * 60 * 60 * 24 * 30
    );
    if (stale?.available && stale.sources?.length && !isContaminatedWitPayload(stale)) {
      return stale;
    }
  }

  if (result.slug && !isForeignArabicSlug(result.slug) && slugStorageKey) {
    writePersistentWitStorage(slugStorageKey, result.slug);
  }

  if (
    result.available &&
    Array.isArray(result.sources) &&
    result.sources.length > 0 &&
    !isContaminatedWitPayload(result)
  ) {
    const resolvedKey = result.slug
      ? witSourcesStorageKey(`slug:${result.slug}`, episode, track)
      : primaryStorageKey;
    if (resolvedKey) {
      const prevRaw = opts.refresh
        ? null
        : readPersistentWitStorage<WitAnimeStreamResult>(resolvedKey, 1000 * 60 * 60 * 24 * 30);
      const prev = prevRaw && !isContaminatedWitPayload(prevRaw) ? prevRaw : null;
      const mergedMirrors = (result.mirrors || prev?.mirrors || []).map((m) => {
        if (m.url) return m;
        const fromSource = result.sources.find((s) => s.id === m.id && s.url);
        if (fromSource) {
          return {
            ...m,
            url: fromSource.url,
            mediaType: fromSource.mediaType || 'iframe',
            referrerPolicy: fromSource.referrerPolicy || 'no-referrer',
          };
        }
        const fromPrev = prev?.mirrors?.find((pm) => pm.id === m.id && pm.url);
        return fromPrev ? { ...m, url: fromPrev.url, mediaType: fromPrev.mediaType, referrerPolicy: fromPrev.referrerPolicy } : m;
      });
      const toPersist: WitAnimeStreamResult = {
        ...result,
        mirrors: mergedMirrors,
        sources: opts.prefer && prev?.sources?.length ? prev.sources : result.sources,
      };
      writePersistentWitStorage(resolvedKey, toPersist);
      if (primaryStorageKey && primaryStorageKey !== resolvedKey) {
        writePersistentWitStorage(primaryStorageKey, toPersist);
      }
      // Best-effort publish to shared WitAnime Firestore cache when signed in as owner/helper
      scheduleSharedWitPublish(
        toPersist,
        track,
        opts.title,
        opts.titles,
        opts.format,
        Boolean(opts.refresh || opts.prefer)
      );
    }
  }

  return result;
}

export async function fetchArabicAnimeSources(
  opts: {
    slug?: string;
    title?: string;
    titles?: string[];
    kind?: MediaKind;
    format?: string;
    season?: number;
    episode?: number;
    year?: string;
    prefer?: string;
    refresh?: boolean;
  },
  signal?: AbortSignal
): Promise<WitAnimeStreamResult> {
  const kind: MediaKind = opts.kind === 'Film' || opts.kind === 'Series' ? opts.kind : 'Anime';
  const season = Math.max(1, Number(opts.season) || 1);
  const episode = Math.max(1, Number(opts.episode) || 1);
  const cleanSlug = String(opts.slug || '').trim();
  const arabicSlug =
    cleanSlug.startsWith('a4u--') ||
    cleanSlug.startsWith('risto--') ||
    cleanSlug.startsWith('myseed--') ||
    cleanSlug.startsWith('aflaam--') ||
    cleanSlug.startsWith('cimaclub--')
      ? cleanSlug
      : '';
  const titleNorm = witTitleCacheKey(opts.title || opts.titles?.[0] || '');
  const mappedSlug =
    arabicSlug ||
    (titleNorm
      ? readPersistentWitStorage<string>(
          `diynosk-ar-slug-v1:${kind}:${titleNorm}:${String(opts.format || '').toUpperCase()}`,
          1000 * 60 * 60 * 24 * 30
        ) || ''
      : '');

  const epKeyPart = kind === 'Series' ? `${season}x${episode}` : String(episode);
  const primaryStorageKey = mappedSlug
    ? `diynosk-ar-src-v1:${kind}:slug:${mappedSlug}::${epKeyPart}`
    : titleNorm
      ? `diynosk-ar-src-v1:${kind}:title:${titleNorm}::${epKeyPart}`
      : '';
  const cacheMaxAgeMs =
    kind === 'Film' ||
    kind === 'Series' ||
    mappedSlug.startsWith('myseed--') ||
    mappedSlug.startsWith('aflaam--') ||
    mappedSlug.startsWith('cimaclub--')
      ? 1000 * 60 * 6
      : 1000 * 60 * 60 * 24 * 7;

  if (!opts.refresh && primaryStorageKey) {
    const stored = readPersistentWitStorage<WitAnimeStreamResult>(
      primaryStorageKey,
      cacheMaxAgeMs
    );
    if (stored && stored.available && Array.isArray(stored.sources) && stored.sources.length > 0) {
      if (!opts.prefer) {
        return stored;
      }
      const prefKey = opts.prefer.trim().toLowerCase();
      const prefBase = prefKey.split('_')[0] || prefKey;
      const matchedMirror = stored.mirrors?.find(
        (m) => m.url && (m.id === prefKey || m.id.split('_')[0] === prefBase)
      );
      if (matchedMirror?.url) {
        return {
          ...stored,
          sources: [
            {
              id: matchedMirror.id,
              label: matchedMirror.label,
              url: matchedMirror.url,
              quality: matchedMirror.quality,
              mediaType: matchedMirror.mediaType || 'iframe',
              referrerPolicy: matchedMirror.referrerPolicy || 'no-referrer',
            },
          ],
        };
      }
    }
  }

  const params = new URLSearchParams();
  if (mappedSlug) params.set('slug', mappedSlug);
  if (opts.title) params.set('title', opts.title);
  if (Array.isArray(opts.titles)) {
    for (const t of opts.titles.slice(0, 6)) {
      if (t) params.append('titles', t);
    }
  }
  params.set('kind', kind);
  if (opts.format) params.set('format', opts.format);
  if (opts.year) params.set('year', opts.year);
  if (kind === 'Series') params.set('season', String(season));
  params.set('episode', String(episode));
  if (opts.prefer) params.set('prefer', opts.prefer);
  if (opts.refresh) params.set('refresh', '1');

  let result: WitAnimeStreamResult;
  try {
    result = await apiJSON<WitAnimeStreamResult>(`/api/arabic/sources?${params.toString()}`, {}, signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    result = {
      available: false,
      slug: mappedSlug,
      episode,
      watchUrl: kind === 'Anime' ? 'https://animee4up.com' : 'https://myseed.sbs',
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      statusCode: 502,
      reason: 'Could not reach Arabic stream resolver.',
    };
  }

  if ((!result.available || !result.sources?.length) && !signal?.aborted) {
    for (const relayOrigin of resolveClientWitRelayOrigins()) {
      if (signal?.aborted) break;
      const relayRes = await fetchRelayJsonWithTimeout<WitAnimeStreamResult>(
        `${relayOrigin}/api/arabic/sources?${params.toString()}`,
        relayOrigin,
        signal
      ).catch(() => null);
      if (relayRes?.available && relayRes.sources?.length) {
        result = relayRes;
        break;
      }
    }
  }

  if (result.slug && titleNorm) {
    writePersistentWitStorage(
      `diynosk-ar-slug-v1:${kind}:${titleNorm}:${String(opts.format || '').toUpperCase()}`,
      result.slug
    );
  }

  if (result.available && Array.isArray(result.sources) && result.sources.length > 0) {
    const resolvedKey = result.slug
      ? `diynosk-ar-src-v1:${kind}:slug:${result.slug}::${epKeyPart}`
      : primaryStorageKey;
    if (resolvedKey) {
      const prev = opts.refresh
        ? null
        : readPersistentWitStorage<WitAnimeStreamResult>(resolvedKey, cacheMaxAgeMs);
      const mergedMirrors = (result.mirrors || prev?.mirrors || []).map((m) => {
        if (m.url) return m;
        const fromSource = result.sources.find((s) => s.id === m.id && s.url);
        if (fromSource) {
          return {
            ...m,
            url: fromSource.url,
            mediaType: fromSource.mediaType || 'iframe',
            referrerPolicy: fromSource.referrerPolicy || 'no-referrer',
          };
        }
        const fromPrev = prev?.mirrors?.find((pm) => pm.id === m.id && pm.url);
        return fromPrev ? { ...m, url: fromPrev.url, mediaType: fromPrev.mediaType, referrerPolicy: fromPrev.referrerPolicy } : m;
      });
      const toPersist: WitAnimeStreamResult = {
        ...result,
        mirrors: mergedMirrors,
        sources: opts.prefer && prev?.sources?.length ? prev.sources : result.sources,
      };
      writePersistentWitStorage(resolvedKey, toPersist);
      if (primaryStorageKey && primaryStorageKey !== resolvedKey) {
        writePersistentWitStorage(primaryStorageKey, toPersist);
      }
    }
  }

  return result;
}

export async function resolveAniListForTitle(
  title: string,
  signal?: AbortSignal
): Promise<MediaItem | null> {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return null;
  const cacheKey = `anilist-title:${cleanTitle.toLowerCase()}`;
  const cached = readSessionApiCache<MediaItem | null>(cacheKey);
  if (cached !== null) return cached;

  const gql =
    'query ($search: String!) { Page(page: 1, perPage: 5) { media(search: $search, type: ANIME, isAdult: false, sort: SEARCH_MATCH) { id idMal title { english romaji native userPreferred } format bannerImage coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult } } }';
  const data = await apiJSON(
    'https://graphql.anilist.co',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: gql, variables: { search: cleanTitle } }),
    },
    signal
  );
  const candidates = (data?.data?.Page?.media || [])
    .map(normalizeAniList)
    .filter((item: MediaItem | null): item is MediaItem => Boolean(item) && !isAdultAnimeItem(item));
  const best = candidates[0] || null;
  if (best) writeSessionApiCache(cacheKey, best);
  return best;
}

export async function searchCatalog(
  query: string,
  filter: string,
  signal?: AbortSignal,
  options?: { includeWitAnime?: boolean }
): Promise<{ items: MediaItem[]; warnings: string; providerSummary: string }> {
  const typeFilter = ['Film', 'Series', 'Anime'].includes(filter) ? filter : 'All';
  const wantsTMDB = typeFilter !== 'Anime';
  const wantsAnime = typeFilter === 'All' || typeFilter === 'Anime';
  const includeWitAnime = options?.includeWitAnime !== false;

  const tmdbPromise = wantsTMDB
    ? searchTMDB(query, typeFilter, signal)
        .then((items) => ({ items, error: '' }))
        .catch((err) => ({ items: [] as MediaItem[], error: err?.message || 'TMDB unavailable' }))
    : Promise.resolve({ items: [] as MediaItem[], error: '' });

  const animePromise = wantsAnime
    ? searchAnime(query, signal).catch((err) => ({
        items: [] as MediaItem[],
        source: 'AniList',
        aniError: err?.message || 'Anime search unavailable',
        jikanError: '',
      }))
    : Promise.resolve({ items: [] as MediaItem[], source: '', aniError: '', jikanError: '' });

  const witanimePromise = wantsAnime && includeWitAnime
    ? fetchWitAnimeCatalog(query, 1, signal)
        .then((res) => (res.items || []).map(normalizeWitAnimeCatalogEntry))
        .catch(() => [] as MediaItem[])
    : Promise.resolve([] as MediaItem[]);

  const [tmdb, anime, witanimeItems] = await Promise.all([tmdbPromise, animePromise, witanimePromise]);

  let items = dedupeMixedCatalogItems([...tmdb.items, ...anime.items, ...witanimeItems]);
  if (['Mystery', 'Sci-Fi', 'Drama'].includes(filter)) {
    items = items.filter((item) => item.genres.some((g) => g.toLowerCase() === filter.toLowerCase()));
  }

  const finalItems = items.slice(0, 24).map((item, index) => ({ ...item, searchOrder: index }));
  const errors: string[] = [];
  if (tmdb.error) errors.push('TMDB search unavailable.');
  if (anime.aniError && witanimeItems.length === 0 && (typeFilter === 'Anime' || finalItems.length === 0)) {
    errors.push('Anime search unavailable.');
  } else if (anime.jikanError && witanimeItems.length === 0 && (typeFilter === 'Anime' || finalItems.length === 0)) {
    errors.push('AniList had no matches.');
  }

  const foundSources = [...new Set(finalItems.map((i) => i.source).filter(Boolean))];
  const providerSummary = finalItems.length
    ? foundSources.join(' + ')
    : typeFilter === 'Anime'
      ? includeWitAnime
        ? 'AniList + WitAnime'
        : 'AniList'
      : typeFilter === 'Film' || typeFilter === 'Series'
        ? 'TMDB'
        : includeWitAnime
          ? 'TMDB + AniList + WitAnime'
          : 'TMDB + AniList';

  return { items: finalItems, warnings: errors.join(' '), providerSummary };
}

export async function fetchAnimeReleasedCount(
  anilistId: string,
  signal?: AbortSignal,
  witanimeSlug?: string
): Promise<number> {
  const cleanAnilist = String(anilistId || '').trim();
  const cleanSlug = String(witanimeSlug || '').trim();
  const cacheKey = cleanAnilist || (cleanSlug ? `wit:${cleanSlug}` : '');
  if (!cacheKey) throw new Error('AniList ID is unavailable');
  if (animeEpisodeCache.has(cacheKey)) return animeEpisodeCache.get(cacheKey)!;

  const sessionCached = readSessionApiCache<number>(`anime-ep-count:${cacheKey}`);
  if (typeof sessionCached === 'number' && sessionCached > 0) {
    animeEpisodeCache.set(cacheKey, sessionCached);
    return sessionCached;
  }

  let primaryError: unknown = null;

  if (/^\d+$/.test(cleanAnilist)) {
    // 1. Primary: AniList GraphQL with automatic 429/5xx retry
    try {
      const query =
        'query ($id:Int!, $page:Int!) { Media(id:$id,type:ANIME) { id episodes status nextAiringEpisode { episode airingAt } airingSchedule(notYetAired:false,page:$page,perPage:50) { pageInfo { lastPage } nodes { episode airingAt } } } }';
      const data = await fetchAniListWithRetry(
        query,
        { id: Number(cleanAnilist), page: 1 },
        signal
      );
      if (data.errors?.length) throw new Error('AniList schedule unavailable');
      const media = data.data?.Media;
      if (!media) throw new Error('Anime was not found');
      const total = Math.max(0, Number(media.episodes) || 0);
      const now = Math.floor(Date.now() / 1000);
      let scheduleNodes: any[] = media.airingSchedule?.nodes || [];
      const next = Number(media.nextAiringEpisode?.episode) || 0;
      const lastPage = Math.max(1, Number(media.airingSchedule?.pageInfo?.lastPage) || 1);
      if (!total && !next && lastPage > 1) {
        try {
          const tailData = await fetchAniListWithRetry(
            query,
            { id: Number(cleanAnilist), page: lastPage },
            signal
          );
          if (tailData.data?.Media?.airingSchedule?.nodes?.length) {
            scheduleNodes = tailData.data.Media.airingSchedule.nodes;
          }
        } catch {
          // ignore fallback pagination error
        }
      }
      const schedule = scheduleNodes
        .filter((x: any) => Number(x.airingAt) <= now)
        .map((x: any) => Number(x.episode))
        .filter(Number.isFinite);
      let released = 0;
      if (media.status === 'FINISHED') released = total;
      else if (next > 0) released = Math.max(0, Math.min(total || next - 1, next - 1));
      else if (schedule.length) released = Math.max(...schedule);
      else if (media.status === 'CANCELLED') released = total;
      const count = Math.max(0, Math.min(total || released, released));
      if (count > 0) {
        animeEpisodeCache.set(cacheKey, count);
        writeSessionApiCache(`anime-ep-count:${cacheKey}`, count);
        return count;
      }
      if (!cleanSlug && media.status === 'NOT_YET_RELEASED') {
        animeEpisodeCache.set(cacheKey, 0);
        return 0;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      primaryError = err;
    }

    // 2. Fallback: fast CORS-open api.ani.zip mappings (no AniList 30 req/min limit)
    try {
      const aniZip = await fetchAniZipMappingsCached(cleanAnilist, signal);
      const aniZipCount = countAiredEpisodesFromAniZip(aniZip);
      if (aniZipCount > 0) {
        animeEpisodeCache.set(cacheKey, aniZipCount);
        writeSessionApiCache(`anime-ep-count:${cacheKey}`, aniZipCount);
        return aniZipCount;
      }
      if (aniZip && typeof aniZip === 'object' && !cleanSlug && !primaryError) {
        return 0;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
    }
  }

  // 3. Fallback: WitAnime episode list when slug is available
  if (cleanSlug) {
    const detail = await fetchWitAnimeDetail(cleanSlug, signal).catch(() => null);
    const witCount = Math.max(0, detail?.episodes?.length || 0, Number(detail?.numberOfEpisodes) || 0);
    if (witCount > 0) {
      animeEpisodeCache.set(cacheKey, witCount);
      writeSessionApiCache(`anime-ep-count:${cacheKey}`, witCount);
      return witCount;
    }
    return 0;
  }

  if (primaryError) throw primaryError;
  throw new Error('AniList ID is unavailable');
}

function cleanAnimeEpisodeTitle(raw: string): string {
  return String(raw || '')
    .replace(/`/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeEpisodeImageUrl(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('https://')) return s;
  if (s.startsWith('http://')) return `https://${s.slice(7)}`;
  return '';
}

function parseStreamingEpisodeNumber(rawTitle: string): { episode: number; title: string } | null {
  const cleaned = cleanAnimeEpisodeTitle(rawTitle);
  const m = cleaned.match(/^(?:episode|ep\.?)\s*(\d+)(?:\s*[-:–—]\s*(.*))?$/i);
  if (!m) return null;
  const ep = Number(m[1]);
  if (!Number.isFinite(ep) || ep <= 0) return null;
  return { episode: ep, title: (m[2] || '').trim() };
}

export async function fetchAnimeEpisodeMetadata(
  anilistId: string,
  signal?: AbortSignal
): Promise<Record<number, AnimeEpisodeMeta>> {
  const cleanId = String(anilistId || '').trim();
  if (!/^\d+$/.test(cleanId)) return {};
  if (animeEpisodeMetaCache.has(cleanId)) {
    return animeEpisodeMetaCache.get(cleanId)!;
  }

  const out: Record<number, AnimeEpisodeMeta> = {};

  try {
    const aniZip = await fetchAniZipMappingsCached(cleanId, signal);
    const episodesObj = aniZip?.episodes;
    if (episodesObj && typeof episodesObj === 'object') {
      for (const [key, rawEp] of Object.entries(episodesObj)) {
        if (!/^\d+$/.test(key)) continue;
        const epNum = Number(key);
        if (!Number.isFinite(epNum) || epNum <= 0) continue;
        const ep = rawEp as any;
        const rawTitle =
          ep?.title?.en ||
          ep?.title?.['x-jat'] ||
          ep?.title?.ja ||
          (typeof ep?.title === 'string' ? ep.title : '');
        const image = normalizeEpisodeImageUrl(ep?.image || '');
        const title = cleanAnimeEpisodeTitle(rawTitle);
        const runtime = Math.max(0, Number(ep?.runtime) || Number(ep?.length) || 0);
        const overview = typeof ep?.overview === 'string' ? ep.overview.trim() : undefined;
        const airDate = typeof ep?.airDate === 'string' ? ep.airDate.trim() : undefined;
        if (title || image || runtime > 0) {
          out[epNum] = { episode: epNum, title, image, runtime, airDate, overview };
        }
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }

  const hasImages = Object.values(out).some((e) => Boolean(e.image));
  if (!hasImages) {
    try {
      const query = 'query ($id:Int!) { Media(id:$id,type:ANIME) { streamingEpisodes { title thumbnail } } }';
      const data = await apiJSON<any>(
        'https://graphql.anilist.co',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query, variables: { id: Number(cleanId) } }),
        },
        signal
      );
      const list: any[] = data?.data?.Media?.streamingEpisodes || [];
      for (const item of list) {
        const parsed = parseStreamingEpisodeNumber(item?.title || '');
        if (!parsed) continue;
        const thumb = normalizeEpisodeImageUrl(item?.thumbnail || '');
        const existing = out[parsed.episode];
        if (!existing) {
          out[parsed.episode] = {
            episode: parsed.episode,
            title: parsed.title,
            image: thumb,
            runtime: 0,
          };
        } else {
          if (!existing.image && thumb) existing.image = thumb;
          if (!existing.title && parsed.title) existing.title = parsed.title;
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
    }
  }

  if (Object.keys(out).length > 0) {
    if (animeEpisodeMetaCache.size >= MAX_ANIME_EP_META_CACHE) {
      const oldestKey = animeEpisodeMetaCache.keys().next().value;
      if (oldestKey) animeEpisodeMetaCache.delete(oldestKey);
    }
    animeEpisodeMetaCache.set(cleanId, out);
  }
  return out;
}

export async function fetchTMDBSeasons(apiId: string, signal?: AbortSignal): Promise<TMDBSeason[]> {
  if (!/^\d+$/.test(apiId)) throw new Error('TMDB series ID is unavailable');
  if (tmdbSeasonCache.has(apiId)) return tmdbSeasonCache.get(apiId)!;
  const params = new URLSearchParams({ api_key: TMDB_API_KEY, language: 'en-US' });
  const data = await apiJSON(`https://api.themoviedb.org/3/tv/${encodeURIComponent(apiId)}?${params}`, {}, signal);
  const today = new Date().toISOString().slice(0, 10);
  const seasons = (data.seasons || [])
    .filter(
      (x: any) =>
        Number(x.season_number) > 0 &&
        Number(x.episode_count || 0) > 0 &&
        (!x.air_date || x.air_date <= today)
    )
    .sort((a: any, b: any) => Number(a.season_number) - Number(b.season_number));
  tmdbSeasonCache.set(apiId, seasons);
  return seasons;
}

export async function fetchTMDBSeasonEpisodes(
  apiId: string,
  season: number,
  signal?: AbortSignal
): Promise<TMDBEpisode[]> {
  const key = `${apiId}:${season}`;
  if (tmdbEpisodeCache.has(key)) return tmdbEpisodeCache.get(key)!;
  const params = new URLSearchParams({ api_key: TMDB_API_KEY, language: 'en-US' });
  const data = await apiJSON(
    `https://api.themoviedb.org/3/tv/${encodeURIComponent(apiId)}/season/${Number(season)}?${params}`,
    {},
    signal
  );
  const today = new Date().toISOString().slice(0, 10);
  const episodes = (data.episodes || [])
    .filter((x: any) => Number(x.episode_number) > 0 && x.air_date && x.air_date <= today)
    .sort((a: any, b: any) => Number(a.episode_number) - Number(b.episode_number));
  tmdbEpisodeCache.set(key, episodes);
  return episodes;
}

const ANILIST_RELATION_LABEL: Record<string, string> = {
  PREQUEL: 'Prequel',
  SEQUEL: 'Sequel',
  PARENT: 'Main Story',
  SIDE_STORY: 'Side Story',
  SPIN_OFF: 'Spin-off',
  ALTERNATIVE: 'Alternative',
};

const ANILIST_RELATION_PRIORITY: Record<string, number> = {
  PARENT: 0,
  PREQUEL: 1,
  SEQUEL: 2,
  SIDE_STORY: 3,
  SPIN_OFF: 4,
  ALTERNATIVE: 5,
};

export async function fetchDetailExtras(item: MediaItem, signal?: AbortSignal): Promise<DetailExtras> {
  const id =
    item.kind === 'Anime'
      ? String(item.anilistId || (item.source === 'AniList' ? item.id : '') || '')
      : String(item.apiId || item.id || '');
  const key = `${item.kind}:${item.source}:${id}`;
  if (detailExtrasCache.has(key)) return detailExtrasCache.get(key)!;
  const sessionExtras = readSessionApiCache<DetailExtras>(`detail-extras:${key}`);
  if (sessionExtras) {
    detailExtrasCache.set(key, sessionExtras);
    return sessionExtras;
  }

  if (!/^\d+$/.test(id) || (item.kind !== 'Anime' && item.source !== 'TMDB')) {
    return { trailerKey: '', cast: [], recommendations: [] };
  }

  if (item.kind === 'Anime') {
    try {
      const query =
        'query ($id:Int!) { Media(id:$id,type:ANIME) { id trailer { id site } characters(sort:ROLE,perPage:12) { nodes { id name { full } image { medium } } } relations { edges { relationType(version:2) node { id idMal type format bannerImage title { english romaji native userPreferred } coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult } } } recommendations(sort:RATING_DESC,perPage:12) { nodes { mediaRecommendation { id idMal title { english romaji native userPreferred } format coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult } } } } }';
      const result = await fetchAniListWithRetry(query, { id: Number(id) }, signal);
      if (result.errors?.length) throw new Error('AniList details unavailable');
      const media = result.data?.Media;
      if (!media) throw new Error('AniList title not found');
      const trailerKey =
        media.trailer?.site?.toLowerCase() === 'youtube' && trustedTrailerThumbnail(media.trailer.id)
          ? String(media.trailer.id)
          : '';
      const cast: DetailCastMember[] = (media.characters?.nodes || [])
        .map((p: any) => ({
          id: p?.id,
          kind: 'anilist_character' as const,
          name: String(p?.name?.full || '').trim(),
          character: '',
          image: trustedArtworkUrl(p?.image?.medium || ''),
        }))
        .filter((p: DetailCastMember) => p.name);

      const seenRel = new Set<string>();
      const rawFranchise: Array<{ part: FranchisePart; order: number; yearNum: number }> = [];
      for (const edge of media.relations?.edges || []) {
        const relType = String(edge?.relationType || '');
        const label = ANILIST_RELATION_LABEL[relType];
        const node = edge?.node;
        if (!label || !node || node.type !== 'ANIME') continue;
        const normalized = normalizeAniList(node);
        if (!normalized || isAdultAnimeItem(normalized)) continue;
        const relKey = String(normalized.anilistId || normalized.id);
        if (seenRel.has(relKey) || relKey === id) continue;
        seenRel.add(relKey);
        rawFranchise.push({
          part: { item: normalized, relationLabel: label },
          order: ANILIST_RELATION_PRIORITY[relType] ?? 9,
          yearNum: Number(normalized.year || 9999),
        });
      }
      rawFranchise.sort((a, b) => a.order - b.order || a.yearNum - b.yearNum);
      const franchiseParts = rawFranchise.map((x) => x.part).slice(0, 12);

      const recommendations = (media.recommendations?.nodes || [])
        .map((n: any) => n?.mediaRecommendation)
        .filter(Boolean)
        .map(normalizeAniList)
        .filter((t: MediaItem | null): t is MediaItem => Boolean(t) && !isAdultAnimeItem(t) && t!.title !== item.title);
      const extras: DetailExtras = {
        trailerKey,
        cast,
        recommendations,
        franchiseTitle: franchiseParts.length > 0 ? 'Part of the Saga' : undefined,
        franchiseParts: franchiseParts.length > 0 ? franchiseParts : undefined,
      };
      detailExtrasCache.set(key, extras);
      writeSessionApiCache(`detail-extras:${key}`, extras);
      return extras;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      // Fallback: resolve TMDB ID via item.tmdbId or api.ani.zip mappings so trailer/cast/recs still load
      try {
        let tmdbId = item.source === 'TMDB' && item.apiId ? String(item.apiId).trim() : '';
        if (!/^\d+$/.test(tmdbId)) {
          const aniZip = await fetchAniZipMappingsCached(id, signal).catch(() => null);
          const mappedTmdb = aniZip?.mappings?.themoviedb_id;
          if (mappedTmdb && /^\d+$/.test(String(mappedTmdb))) {
            tmdbId = String(mappedTmdb);
          }
        }
        if (/^\d+$/.test(tmdbId) && TMDB_API_KEY) {
          const isMovie = String(item.format || '').toUpperCase() === 'MOVIE';
          const path = isMovie ? 'movie' : 'tv';
          const tmdbParams = new URLSearchParams({
            api_key: TMDB_API_KEY,
            language: 'en-US',
            append_to_response: isMovie ? 'videos,credits,recommendations' : 'videos,aggregate_credits,recommendations',
          });
          const tmdbRes = await apiJSON(
            `https://api.themoviedb.org/3/${path}/${encodeURIComponent(tmdbId)}?${tmdbParams}`,
            {},
            signal
          );
          const videos = (tmdbRes.videos?.results || []).filter(
            (v: any) => v?.site === 'YouTube' && trustedTrailerThumbnail(v.key)
          );
          const trailer =
            videos.find((v: any) => v.type === 'Trailer' && v.official) ||
            videos.find((v: any) => v.type === 'Trailer') ||
            videos.find((v: any) => v.type === 'Teaser') ||
            null;
          const rawCast = isMovie ? tmdbRes.credits?.cast || [] : tmdbRes.aggregate_credits?.cast || [];
          const cast: DetailCastMember[] = rawCast
            .slice(0, 12)
            .map((p: any) => ({
              id: p?.id,
              kind: 'tmdb_person' as const,
              name: String(p?.name || '').trim(),
              character: isMovie ? String(p?.character || '') : String(p?.roles?.[0]?.character || ''),
              image: p?.profile_path ? `https://image.tmdb.org/t/p/w185${p.profile_path}` : '',
            }))
            .filter((p: DetailCastMember) => p.name);
          const recommendations = (tmdbRes.recommendations?.results || [])
            .filter((t: any) => !t.adult)
            .map((t: any) => normalizeTMDB({ ...t, media_type: path }))
            .filter((t: MediaItem | null): t is MediaItem => Boolean(t) && t!.title !== item.title);
          const fallbackExtras: DetailExtras = {
            trailerKey: trailer ? String(trailer.key) : '',
            cast,
            recommendations,
          };
          detailExtrasCache.set(key, fallbackExtras);
          writeSessionApiCache(`detail-extras:${key}`, fallbackExtras);
          return fallbackExtras;
        }
      } catch (fbErr) {
        if (fbErr instanceof DOMException && fbErr.name === 'AbortError') throw fbErr;
      }
      // Graceful degraded fallback (not cached so Retry details can fetch fresh later)
      return { trailerKey: '', cast: [], recommendations: [] };
    }
  }

  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    language: 'en-US',
    append_to_response: item.kind === 'Film' ? 'videos,credits,recommendations,similar' : 'videos,aggregate_credits,recommendations,similar',
  });
  const path = item.kind === 'Film' ? 'movie' : 'tv';
  const result = await apiJSON(`https://api.themoviedb.org/3/${path}/${encodeURIComponent(id)}?${params}`, {}, signal);
  const videos = (result.videos?.results || []).filter(
    (v: any) => v?.site === 'YouTube' && trustedTrailerThumbnail(v.key)
  );
  const trailer =
    videos.find((v: any) => v.type === 'Trailer' && v.official) ||
    videos.find((v: any) => v.type === 'Trailer') ||
    videos.find((v: any) => v.type === 'Teaser' && v.official) ||
    videos.find((v: any) => v.type === 'Teaser') ||
    null;
  const rawCast = item.kind === 'Film' ? result.credits?.cast || [] : result.aggregate_credits?.cast || [];
  const cast: DetailCastMember[] = rawCast
    .slice(0, 12)
    .map((p: any) => ({
      id: p?.id,
      kind: 'tmdb_person' as const,
      name: String(p?.name || '').trim(),
      character: item.kind === 'Series' ? String(p?.roles?.[0]?.character || '') : String(p?.character || ''),
      image: p?.profile_path ? `https://image.tmdb.org/t/p/w185${p.profile_path}` : '',
    }))
    .filter((p: DetailCastMember) => p.name);
  const rawRecs = result.recommendations?.results?.length ? result.recommendations.results : result.similar?.results || [];
  const recommendations = rawRecs
    .filter((t: any) => !t.adult)
    .map((t: any) => normalizeTMDB({ ...t, media_type: item.kind === 'Film' ? 'movie' : 'tv' }))
    .filter((t: MediaItem | null): t is MediaItem => Boolean(t) && t!.title !== item.title);

  let franchiseTitle: string | undefined;
  let franchiseParts: FranchisePart[] | undefined;
  const colId = result?.belongs_to_collection?.id;
  if (item.kind === 'Film' && colId && TMDB_API_KEY) {
    try {
      const colParams = new URLSearchParams({ api_key: TMDB_API_KEY, language: 'en-US' });
      const colData = await apiJSON(
        `https://api.themoviedb.org/3/collection/${encodeURIComponent(String(colId))}?${colParams}`,
        {},
        signal
      );
      const rawParts = Array.isArray(colData?.parts) ? colData.parts : [];
      const sortedParts: MediaItem[] = rawParts
        .filter((p: any) => !p.adult && (p.poster_path || p.backdrop_path))
        .sort((a: any, b: any) => String(a.release_date || '9999-12-31').localeCompare(String(b.release_date || '9999-12-31')))
        .map((p: any) => normalizeTMDB({ ...p, media_type: 'movie' }))
        .filter((p: MediaItem | null): p is MediaItem => Boolean(p));
      if (sortedParts.length > 1) {
        franchiseTitle = String(colData?.name || result.belongs_to_collection?.name || 'Part of the Saga');
        franchiseParts = sortedParts.map((partItem: MediaItem, idx: number) => ({
          item: partItem,
          relationLabel: partItem.year ? `#${idx + 1} · ${partItem.year}` : `Part ${idx + 1}`,
        }));
      }
    } catch {
      // Ignore collection fetch failure so detail view still opens smoothly
    }
  }

  const extras: DetailExtras = {
    trailerKey: trailer ? String(trailer.key) : '',
    cast,
    recommendations,
    franchiseTitle,
    franchiseParts,
  };
  detailExtrasCache.set(key, extras);
  return extras;
}

const animeWidescreenCache = new Map<string, string>();

export function getCachedAnimeWidescreenBackdrop(item?: MediaItem | null): string {
  if (!item || item.kind !== 'Anime') return '';
  const key = String(item.anilistId || item.id || item.title);
  if (animeWidescreenCache.has(key)) return animeWidescreenCache.get(key) || '';
  const cached = readSessionApiCache<string>(`anime-hd-bd:${key}`);
  if (typeof cached === 'string') {
    animeWidescreenCache.set(key, cached);
    return cached;
  }
  return '';
}

export async function resolveAnimeWidescreenBackdrop(item: MediaItem, signal?: AbortSignal): Promise<string> {
  if (item.kind !== 'Anime') return trustedArtworkUrl(item.backdrop);
  const key = String(item.anilistId || item.id || item.title);
  if (animeWidescreenCache.has(key)) return animeWidescreenCache.get(key) || '';
  const cached = readSessionApiCache<string>(`anime-hd-bd:${key}`);
  if (typeof cached === 'string') {
    animeWidescreenCache.set(key, cached);
    return cached;
  }
  if (!TMDB_API_KEY) return '';

  const stripSuffix = (raw: string) =>
    raw
      .replace(/[:\-–]\s*(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+|final\s+season)$/i, '')
      .replace(/\s+(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+|final\s+season)$/i, '')
      .trim();

  const rawCandidates = [item.title, ...(item.altTitles || [])]
    .filter(Boolean)
    .flatMap((t) => [t, stripSuffix(t)])
    .filter((t) => t.length > 1);
  const queries = [...new Set(rawCandidates)].slice(0, 3);

  for (const q of queries) {
    try {
      const params = new URLSearchParams({
        api_key: TMDB_API_KEY,
        include_adult: 'false',
        language: 'en-US',
        query: q,
        page: '1',
      });
      const data = await apiJSON(`https://api.themoviedb.org/3/search/multi?${params}`, {}, signal);
      const hit = (data.results || []).find(
        (r: any) =>
          (r.media_type === 'tv' || r.media_type === 'movie') &&
          r.backdrop_path &&
          !r.adult
      );
      if (hit?.backdrop_path) {
        const url = trustedArtworkUrl(`https://image.tmdb.org/t/p/w1280${hit.backdrop_path}`);
        if (url) {
          animeWidescreenCache.set(key, url);
          writeSessionApiCache(`anime-hd-bd:${key}`, url);
          return url;
        }
      }
    } catch {
      if (signal?.aborted) return '';
    }
  }

  animeWidescreenCache.set(key, '');
  writeSessionApiCache(`anime-hd-bd:${key}`, '');
  return '';
}

export async function fetchTopRatedTMDB(signal?: AbortSignal): Promise<MediaItem[]> {
  const cached = readSessionApiCache<MediaItem[]>('home-top-rated-v1');
  if (cached) return cached;
  if (!TMDB_API_KEY) return [];
  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    include_adult: 'false',
    language: 'en-US',
    page: '1',
  });
  const [moviesRes, tvRes] = await Promise.allSettled([
    apiJSON(`https://api.themoviedb.org/3/movie/top_rated?${params}`, {}, signal),
    apiJSON(`https://api.themoviedb.org/3/tv/top_rated?${params}`, {}, signal),
  ]);
  const movies =
    moviesRes.status === 'fulfilled'
      ? (moviesRes.value?.results || [])
          .map((m: any) => normalizeTMDB({ ...m, media_type: 'movie' }))
          .filter(Boolean) as MediaItem[]
      : [];
  const series =
    tvRes.status === 'fulfilled'
      ? (tvRes.value?.results || [])
          .map((s: any) => normalizeTMDB({ ...s, media_type: 'tv' }))
          .filter(Boolean) as MediaItem[]
      : [];
  const mixed: MediaItem[] = [];
  const max = Math.max(movies.length, series.length);
  for (let i = 0; i < max; i++) {
    if (movies[i]) mixed.push({ ...movies[i], spotlightLabel: 'Top Rated' });
    if (series[i]) mixed.push({ ...series[i], spotlightLabel: 'Top Rated' });
  }
  const unique = mergeApiFeedItems([], mixed).slice(0, 20);
  if (unique.length) {
    writeSessionApiCache('home-top-rated-v1', unique);
    writePersistentFeedCache('home-top-rated-v1', unique);
  }
  return unique;
}

export async function fetchNewAndAiring(signal?: AbortSignal): Promise<MediaItem[]> {
  const cached = readSessionApiCache<MediaItem[]>('home-new-airing-v1');
  if (cached) return cached;
  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    include_adult: 'false',
    language: 'en-US',
    page: '1',
  });
  const airingAnimeQuery =
    'query { Page(page:1,perPage:10) { media(type:ANIME,isAdult:false,status:RELEASING,sort:TRENDING_DESC) { id idMal title { english romaji native userPreferred } format bannerImage coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult nextAiringEpisode { episode airingAt } } } }';

  const [nowPlayingRes, onAirRes, animeRes] = await Promise.allSettled([
    TMDB_API_KEY ? apiJSON(`https://api.themoviedb.org/3/movie/now_playing?${params}`, {}, signal) : Promise.resolve({ results: [] }),
    TMDB_API_KEY ? apiJSON(`https://api.themoviedb.org/3/tv/on_the_air?${params}`, {}, signal) : Promise.resolve({ results: [] }),
    apiJSON(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: airingAnimeQuery }),
      },
      signal
    ),
  ]);

  const movies =
    nowPlayingRes.status === 'fulfilled'
      ? (nowPlayingRes.value?.results || [])
          .map((m: any) => normalizeTMDB({ ...m, media_type: 'movie' }))
          .filter(Boolean)
          .map((item: MediaItem) => ({ ...item, spotlightLabel: 'New Release', statusCue: 'In theaters' }))
      : [];
  const series =
    onAirRes.status === 'fulfilled'
      ? (onAirRes.value?.results || [])
          .map((s: any) => normalizeTMDB({ ...s, media_type: 'tv' }))
          .filter(Boolean)
          .map((item: MediaItem) => ({ ...item, spotlightLabel: 'On Air', statusCue: 'New episodes' }))
      : [];
  const anime =
    animeRes.status === 'fulfilled'
      ? (animeRes.value?.data?.Page?.media || [])
          .map(normalizeAniList)
          .filter(Boolean)
          .map((item: MediaItem) => ({
            ...item,
            spotlightLabel: 'Airing Now',
            statusCue: item.statusCue || 'Airing',
          }))
      : [];

  const mixed: MediaItem[] = [];
  const max = Math.max(movies.length, series.length, anime.length);
  for (let i = 0; i < max; i++) {
    if (movies[i]) mixed.push(movies[i]);
    if (anime[i]) mixed.push(anime[i]);
    if (series[i]) mixed.push(series[i]);
  }
  const unique = mergeApiFeedItems([], mixed).slice(0, 24);
  if (unique.length) {
    writeSessionApiCache('home-new-airing-v1', unique);
    writePersistentFeedCache('home-new-airing-v1', unique);
  }
  return unique;
}

const categoryNewUploadsCache = new Map<MediaKind, MediaItem[]>();

export function formatRecentUploadAge(airingAtMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - airingAtMs) / 1000));
  if (diffSec < 3600) return 'Just uploaded';
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 172800) return 'Yesterday';
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function getCachedCategoryNewUploads(kind: MediaKind): MediaItem[] | null {
  const mem = categoryNewUploadsCache.get(kind);
  if (mem?.length) return mem;
  const sessionHit = readSessionApiCache<MediaItem[]>(`category-new-uploads-v1:${kind}`);
  if (sessionHit?.length) {
    categoryNewUploadsCache.set(kind, sessionHit);
    return sessionHit;
  }
  const diskHit = readPersistentFeedCache<MediaItem[]>(`category-new-uploads-v1:${kind}`, 1000 * 60 * 60 * 6);
  if (diskHit?.length) {
    categoryNewUploadsCache.set(kind, diskHit);
    return diskHit;
  }
  return null;
}

export async function fetchCategoryNewUploads(kind: MediaKind, signal?: AbortSignal): Promise<MediaItem[]> {
  const existing = categoryNewUploadsCache.get(kind);
  if (existing?.length) return existing;
  const sessionHit = readSessionApiCache<MediaItem[]>(`category-new-uploads-v1:${kind}`);
  if (sessionHit?.length) {
    categoryNewUploadsCache.set(kind, sessionHit);
    return sessionHit;
  }

  let items: MediaItem[] = [];

  if (kind === 'Film') {
    if (!TMDB_API_KEY) return [];
    const params = new URLSearchParams({
      api_key: TMDB_API_KEY,
      include_adult: 'false',
      language: 'en-US',
    });
    const pages = await Promise.all(
      [1, 2].map((page) => {
        params.set('page', String(page));
        return apiJSON(`https://api.themoviedb.org/3/movie/now_playing?${params}`, {}, signal);
      })
    );
    const today = new Date().toISOString().slice(0, 10);
    const recentCutoffMs = Date.now() - 21 * 86400 * 1000;
    const rawList = pages
      .flatMap((p) => p?.results || [])
      .filter((m: any) => !m?.adult && (m?.poster_path || m?.backdrop_path) && (!m?.release_date || m.release_date <= today))
      .sort((a: any, b: any) => {
        const dateCmp = String(b?.release_date || '').localeCompare(String(a?.release_date || ''));
        if (dateCmp !== 0) return dateCmp;
        return Number(b?.popularity || 0) - Number(a?.popularity || 0);
      });

    items = mergeApiFeedItems(
      [],
      rawList
        .map((m: any) => {
          const norm = normalizeTMDB({ ...m, media_type: 'movie' });
          if (!norm) return null;
          const relMs = m?.release_date ? Date.parse(String(m.release_date)) : 0;
          const cue = relMs && relMs >= recentCutoffMs ? 'Just uploaded' : 'New release';
          return { ...norm, spotlightLabel: 'New Upload', statusCue: cue } satisfies MediaItem;
        })
        .filter(Boolean) as MediaItem[]
    ).slice(0, 24);
  } else if (kind === 'Series') {
    if (!TMDB_API_KEY) return [];
    const params = new URLSearchParams({
      api_key: TMDB_API_KEY,
      include_adult: 'false',
      language: 'en-US',
      page: '1',
    });
    const [todayRes, onAirP1Res, onAirP2Res] = await Promise.allSettled([
      apiJSON(`https://api.themoviedb.org/3/tv/airing_today?${params}`, {}, signal),
      apiJSON(`https://api.themoviedb.org/3/tv/on_the_air?${params}`, {}, signal),
      apiJSON(`https://api.themoviedb.org/3/tv/on_the_air?${new URLSearchParams({ api_key: TMDB_API_KEY, include_adult: 'false', language: 'en-US', page: '2' })}`, {}, signal),
    ]);

    if (todayRes.status === 'rejected' && onAirP1Res.status === 'rejected') {
      throw new Error('Could not load new series uploads');
    }

    const todayItems =
      todayRes.status === 'fulfilled'
        ? (todayRes.value?.results || [])
            .filter((s: any) => !s?.adult && (s?.poster_path || s?.backdrop_path))
            .map((s: any) => normalizeTMDB({ ...s, media_type: 'tv' }))
            .filter((item: MediaItem | null): item is MediaItem => Boolean(item))
            .map((item: MediaItem) => ({ ...item, spotlightLabel: 'New Upload', statusCue: 'Uploaded today' }))
        : [];

    const onAirRaw = [
      ...(onAirP1Res.status === 'fulfilled' ? onAirP1Res.value?.results || [] : []),
      ...(onAirP2Res.status === 'fulfilled' ? onAirP2Res.value?.results || [] : []),
    ];
    const onAirItems = onAirRaw
      .filter((s: any) => !s?.adult && (s?.poster_path || s?.backdrop_path))
      .map((s: any) => normalizeTMDB({ ...s, media_type: 'tv' }))
      .filter((item: MediaItem | null): item is MediaItem => Boolean(item))
      .map((item: MediaItem) => ({ ...item, spotlightLabel: 'New Upload', statusCue: 'New episodes' }));

    items = mergeApiFeedItems(todayItems, onAirItems).slice(0, 24);
  } else {
    const nowSec = Math.floor(Date.now() / 1000);
    const weekAgoSec = nowSec - 7 * 86400;
    const query =
      'query ($start:Int!,$end:Int!) { Page(page:1,perPage:48) { airingSchedules(airingAt_greater:$start,airingAt_lesser:$end,sort:TIME_DESC) { id episode airingAt media { id idMal type format isAdult episodes averageScore genres description startDate { year } bannerImage coverImage { extraLarge large medium } title { english romaji native userPreferred } } } } }';
    const data = await apiJSON(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { start: weekAgoSec, end: nowSec } }),
      },
      signal
    );
    if (data.errors?.length) throw new Error('AniList recent uploads error');
    const rows = Array.isArray(data?.data?.Page?.airingSchedules) ? data.data.Page.airingSchedules : [];
    const seenIds = new Set<string>();
    const out: MediaItem[] = [];
    for (const row of rows) {
      if (!row?.media || row.media.type !== 'ANIME' || row.media.isAdult) continue;
      const episode = Number(row.episode || 0);
      const airingMs = Number(row.airingAt || 0) * 1000;
      const normalized = normalizeAniList({
        ...row.media,
        ...(episode && airingMs ? { nextAiringEpisode: { episode, airingAt: row.airingAt } } : {}),
      });
      if (!normalized || isAdultAnimeItem(normalized)) continue;
      const key = String(normalized.id);
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      out.push({
        ...normalized,
        spotlightLabel: 'New Upload',
        statusCue: episode && airingMs ? `Ep ${episode} · ${formatRecentUploadAge(airingMs)}` : 'New episode',
      });
      if (out.length >= 24) break;
    }
    items = out;
  }

  if (items.length && !signal?.aborted) {
    categoryNewUploadsCache.set(kind, items);
    writeSessionApiCache(`category-new-uploads-v1:${kind}`, items);
    writePersistentFeedCache(`category-new-uploads-v1:${kind}`, items);
  }
  return items;
}

export async function fetchWeeklyAiringSchedule(signal?: AbortSignal): Promise<AiringScheduleEntry[]> {
  const cached = readSessionApiCache<AiringScheduleEntry[]>('home-weekly-schedule-v1');
  if (cached) return cached;

  const nowSec = Math.floor(Date.now() / 1000);
  const start = nowSec - 3600 * 3;
  const end = nowSec + 7 * 86400;

  const query =
    'query ($start:Int!,$end:Int!) { Page(page:1,perPage:48) { airingSchedules(airingAt_greater:$start,airingAt_lesser:$end,sort:TIME) { id episode airingAt media { id idMal type format isAdult episodes averageScore genres description startDate { year } bannerImage coverImage { extraLarge large medium } title { english romaji native userPreferred } } } } }';

  const data = await apiJSON(
    'https://graphql.anilist.co',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: { start, end } }),
    },
    signal
  );

  if (data.errors?.length) throw new Error('AniList schedule error');

  const rows = Array.isArray(data?.data?.Page?.airingSchedules) ? data.data.Page.airingSchedules : [];
  const entries: AiringScheduleEntry[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row?.media || row.media.type !== 'ANIME' || row.media.isAdult) continue;
    const airingMs = Number(row.airingAt || 0) * 1000;
    const episode = Number(row.episode || 0);
    if (!airingMs || !episode) continue;
    const normalized = normalizeAniList({
      ...row.media,
      nextAiringEpisode: { episode, airingAt: row.airingAt },
    });
    if (!normalized || isAdultAnimeItem(normalized)) continue;
    const dedup = `${normalized.id}:${episode}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    entries.push({
      id: Number(row.id) || Number(normalized.id) * 1000 + episode,
      episode,
      airingAt: airingMs,
      media: {
        ...normalized,
        spotlightLabel: 'Scheduled',
        statusCue: `Ep ${episode}`,
      },
    });
  }

  entries.sort((a, b) => a.airingAt - b.airingAt);
  if (entries.length) {
    writeSessionApiCache('home-weekly-schedule-v1', entries);
    writePersistentFeedCache('home-weekly-schedule-v1', entries);
  }
  return entries;
}

export async function fetchUpcomingTMDB(signal?: AbortSignal): Promise<MediaItem[]> {
  const cached = readSessionApiCache<MediaItem[]>('home-upcoming-v1');
  if (cached) return cached;
  if (!TMDB_API_KEY) return [];
  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    include_adult: 'false',
    language: 'en-US',
    page: '1',
  });
  const data = await apiJSON(`https://api.themoviedb.org/3/movie/upcoming?${params}`, {}, signal);
  const today = new Date().toISOString().slice(0, 10);
  const items = (data?.results || [])
    .filter((m: any) => !m.adult && m.backdrop_path && (!m.release_date || m.release_date >= today))
    .map((m: any) => normalizeTMDB({ ...m, media_type: 'movie' }))
    .filter(Boolean)
    .map((item: MediaItem) => ({ ...item, spotlightLabel: 'Coming Soon', statusCue: 'Upcoming' }))
    .slice(0, 8);
  if (items.length) {
    writeSessionApiCache('home-upcoming-v1', items);
    writePersistentFeedCache('home-upcoming-v1', items);
  }
  return items;
}

const trailerKeyCache = new Map<string, string>();

export async function fetchItemTrailerKey(item: MediaItem, signal?: AbortSignal): Promise<string> {
  const id =
    item.kind === 'Anime'
      ? String(item.anilistId || (item.source === 'AniList' ? item.id : '') || '')
      : String(item.apiId || item.id || '');
  const key = `${item.kind}:${item.source}:${id}`;
  if (trailerKeyCache.has(key)) return trailerKeyCache.get(key) || '';
  const extrasCached = detailExtrasCache.get(key);
  if (extrasCached) {
    trailerKeyCache.set(key, extrasCached.trailerKey || '');
    return extrasCached.trailerKey || '';
  }

  try {
    const extras = await fetchDetailExtras(item, signal);
    trailerKeyCache.set(key, extras.trailerKey || '');
    return extras.trailerKey || '';
  } catch {
    return '';
  }
}

const routeMediaCache = new Map<string, MediaItem>();

export async function fetchMediaByRouteId(
  routeKind: 'movie' | 'tv' | 'anime',
  rawId: string,
  signal?: AbortSignal
): Promise<MediaItem | null> {
  const cleanId = String(rawId || '').trim();
  if (!/^\d+$/.test(cleanId)) return null;
  const cacheKey = `${routeKind}:${cleanId}`;
  if (routeMediaCache.has(cacheKey)) return routeMediaCache.get(cacheKey)!;

  if (routeKind === 'anime') {
    const query =
      'query ($id:Int!) { Media(id:$id,type:ANIME) { id idMal title { english romaji native userPreferred } format bannerImage coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult nextAiringEpisode { episode airingAt } } }';
    const data = await apiJSON(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { id: Number(cleanId) } }),
      },
      signal
    );
    const media = data?.data?.Media;
    const normalized = media ? normalizeAniList(media) : null;
    if (normalized) routeMediaCache.set(cacheKey, normalized);
    return normalized;
  }

  if (!TMDB_API_KEY) return null;
  const params = new URLSearchParams({ api_key: TMDB_API_KEY, language: 'en-US' });
  const raw = await apiJSON(`https://api.themoviedb.org/3/${routeKind}/${encodeURIComponent(cleanId)}?${params}`, {}, signal);
  const genreIds = Array.isArray(raw?.genres) ? raw.genres.map((g: any) => Number(g?.id)).filter(Boolean) : raw?.genre_ids || [];
  const normalized = normalizeTMDB({ ...raw, media_type: routeKind, genre_ids: genreIds });
  if (normalized) routeMediaCache.set(cacheKey, normalized);
  return normalized;
}

const filmographyCache = new Map<string, PersonFilmography>();

export async function fetchPersonFilmography(
  person: DetailCastMember,
  signal?: AbortSignal
): Promise<PersonFilmography> {
  const kind = person.kind || 'tmdb_person';
  const id = String(person.id || '').trim();
  const key = `${kind}:${id || person.name}`;
  if (filmographyCache.has(key)) return filmographyCache.get(key)!;

  if (!/^\d+$/.test(id)) {
    return {
      id: person.id || person.name,
      kind,
      name: person.name,
      role: person.character || '',
      image: person.image || '',
      biography: '',
      knownFor: '',
      credits: [],
    };
  }

  if (kind === 'anilist_character') {
    const query =
      'query ($id:Int!) { Character(id:$id) { id name { full } image { large medium } description media(sort:POPULARITY_DESC,perPage:24) { nodes { id idMal title { english romaji native userPreferred } type format bannerImage coverImage { extraLarge large medium } startDate { year } averageScore description genres episodes isAdult } } } }';
    const data = await apiJSON(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { id: Number(id) } }),
      },
      signal
    );
    const char = data?.data?.Character;
    const rawMedia = (char?.media?.nodes || []).filter((m: any) => m?.type === 'ANIME');
    const credits = rawMedia
      .map(normalizeAniList)
      .filter((m: MediaItem | null): m is MediaItem => Boolean(m) && !isAdultAnimeItem(m));

    const cleanBio = String(char?.description || '')
      .replace(/~!([\s\S]*?)!~/g, '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const result: PersonFilmography = {
      id,
      kind: 'anilist_character',
      name: String(char?.name?.full || person.name),
      role: person.character || 'Anime Character',
      image: trustedArtworkUrl(char?.image?.large || char?.image?.medium || person.image || ''),
      biography: cleanBio,
      knownFor: `${credits.length} anime appearance${credits.length === 1 ? '' : 's'}`,
      credits,
    };
    filmographyCache.set(key, result);
    return result;
  }

  if (!TMDB_API_KEY) {
    throw new Error('TMDB API key missing');
  }
  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    language: 'en-US',
    append_to_response: 'combined_credits',
  });
  const data = await apiJSON(`https://api.themoviedb.org/3/person/${encodeURIComponent(id)}?${params}`, {}, signal);
  const rawCast = Array.isArray(data?.combined_credits?.cast) ? data.combined_credits.cast : [];
  const rawCrew = Array.isArray(data?.combined_credits?.crew) ? data.combined_credits.crew : [];
  const combined = [...rawCast, ...rawCrew]
    .filter((entry: any) => !entry.adult && (entry.media_type === 'movie' || entry.media_type === 'tv') && (entry.poster_path || entry.backdrop_path))
    .sort((a: any, b: any) => Number(b.popularity || 0) - Number(a.popularity || 0));

  const seen = new Set<string>();
  const credits: MediaItem[] = [];
  for (const raw of combined) {
    const item = normalizeTMDB(raw);
    if (!item) continue;
    const dedup = `${item.kind}:${item.id}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    credits.push(item);
    if (credits.length >= 24) break;
  }

  const result: PersonFilmography = {
    id,
    kind: 'tmdb_person',
    name: String(data?.name || person.name),
    role: person.character || '',
    image: data?.profile_path ? `https://image.tmdb.org/t/p/w342${data.profile_path}` : person.image || '',
    biography: String(data?.biography || '').trim(),
    knownFor: [data?.known_for_department, data?.place_of_birth].filter(Boolean).join(' · '),
    credits,
  };
  filmographyCache.set(key, result);
  return result;
}

export const ORIGIN_LANGUAGE_OPTIONS = [
  { value: 'All', label: 'All Languages' },
  { value: 'en', label: 'English' },
  { value: 'ko', label: 'Korean (K-Drama / Film)' },
  { value: 'ja', label: 'Japanese (Anime / J-Cinema)' },
  { value: 'tr', label: 'Turkish (Dizi / Film)' },
  { value: 'es', label: 'Spanish' },
  { value: 'ar', label: 'Arabic' },
  { value: 'fr', label: 'French' },
  { value: 'hi', label: 'Hindi' },
] as const;

export interface OriginStudioHubConfig {
  id: OriginStudioHubId;
  label: string;
  subtitle: string;
}

export const STUDIO_ORIGIN_HUBS: OriginStudioHubConfig[] = [
  { id: 'kdrama', label: 'K-Drama & Korea', subtitle: 'Acclaimed Korean series & cinema' },
  { id: 'ghibli', label: 'Studio Ghibli', subtitle: 'Timeless hand-drawn anime films' },
  { id: 'mappa', label: 'MAPPA', subtitle: 'High-impact modern anime' },
  { id: 'hbo', label: 'HBO Originals', subtitle: 'Prestige series & limited dramas' },
  { id: 'a24', label: 'A24 Films', subtitle: 'Distinctive independent cinema' },
  { id: 'netflix', label: 'Netflix Originals', subtitle: 'Global streaming hits' },
  { id: 'turkish', label: 'Turkish Drama', subtitle: 'Top Turkish series & cinema' },
  { id: 'arabic', label: 'Arabic Cinema', subtitle: 'Popular Arab series & films' },
];

const studioHubCache = new Map<string, MediaItem[]>();

async function fetchAniListStudioMedia(studioId: number, signal?: AbortSignal): Promise<MediaItem[]> {
  const query = `query ($id:Int!) {
    Studio(id:$id) {
      id
      name
      media(sort:POPULARITY_DESC, perPage:18, isMain:true) {
        nodes {
          id idMal type format bannerImage isAdult
          title { english romaji native userPreferred }
          coverImage { extraLarge large medium }
          startDate { year }
          averageScore description genres episodes
        }
      }
    }
  }`;
  const data = await apiJSON(
    'https://graphql.anilist.co',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: { id: studioId } }),
    },
    signal
  );
  const nodes = (data?.data?.Studio?.media?.nodes || []).filter((n: any) => n?.type === 'ANIME');
  return nodes
    .map(normalizeAniList)
    .filter((item: MediaItem | null): item is MediaItem => Boolean(item && !isAdultAnimeItem(item) && item.poster));
}

async function fetchTMDBDiscoverMedia(
  mediaType: 'movie' | 'tv',
  extraParams: Record<string, string>,
  signal?: AbortSignal
): Promise<MediaItem[]> {
  const params = new URLSearchParams({
    api_key: TMDB_API_KEY,
    language: 'en-US',
    include_adult: 'false',
    sort_by: 'popularity.desc',
    'vote_count.gte': '20',
    page: '1',
    ...extraParams,
  });
  const data = await apiJSON(`https://api.themoviedb.org/3/discover/${mediaType}?${params}`, {}, signal);
  return (data?.results || [])
    .filter((entry: any) => !entry.adult && (entry.poster_path || entry.backdrop_path))
    .map((entry: any) => normalizeTMDB({ ...entry, media_type: mediaType }))
    .filter((item: MediaItem | null): item is MediaItem => Boolean(item));
}

export async function fetchDiscoverHub(hubId: OriginStudioHubId, signal?: AbortSignal): Promise<MediaItem[]> {
  const cacheKey = `hub:${hubId}`;
  if (studioHubCache.has(cacheKey)) return studioHubCache.get(cacheKey)!;
  const sessionCached = readSessionApiCache<MediaItem[]>(cacheKey);
  if (sessionCached?.length) {
    studioHubCache.set(cacheKey, sessionCached);
    return sessionCached;
  }

  let items: MediaItem[] = [];
  if (hubId === 'ghibli') {
    items = await fetchAniListStudioMedia(21, signal);
  } else if (hubId === 'mappa') {
    items = await fetchAniListStudioMedia(569, signal);
  } else if (hubId === 'hbo') {
    items = await fetchTMDBDiscoverMedia('tv', { with_networks: '49' }, signal);
  } else if (hubId === 'netflix') {
    items = await fetchTMDBDiscoverMedia('tv', { with_networks: '213' }, signal);
  } else if (hubId === 'a24') {
    items = await fetchTMDBDiscoverMedia('movie', { with_companies: '41077' }, signal);
  } else if (hubId === 'kdrama') {
    const [tv, movies] = await Promise.all([
      fetchTMDBDiscoverMedia('tv', { with_original_language: 'ko' }, signal),
      fetchTMDBDiscoverMedia('movie', { with_original_language: 'ko' }, signal),
    ]);
    items = mergeApiFeedItems(tv.slice(0, 12), movies.slice(0, 6));
  } else if (hubId === 'turkish') {
    const [tv, movies] = await Promise.all([
      fetchTMDBDiscoverMedia('tv', { with_original_language: 'tr', 'vote_count.gte': '8' }, signal),
      fetchTMDBDiscoverMedia('movie', { with_original_language: 'tr', 'vote_count.gte': '8' }, signal),
    ]);
    items = mergeApiFeedItems(tv.slice(0, 12), movies.slice(0, 6));
  } else if (hubId === 'arabic') {
    const [movies, tv] = await Promise.all([
      fetchTMDBDiscoverMedia('movie', { with_original_language: 'ar', 'vote_count.gte': '5' }, signal),
      fetchTMDBDiscoverMedia('tv', { with_original_language: 'ar', 'vote_count.gte': '5' }, signal),
    ]);
    items = mergeApiFeedItems(movies.slice(0, 10), tv.slice(0, 8));
  }

  const finalItems = items.slice(0, 18);
  studioHubCache.set(cacheKey, finalItems);
  writeSessionApiCache(cacheKey, finalItems);
  return finalItems;
}

export async function fetchLanguageDiscover(
  langCode: string,
  kind: 'All' | MediaKind,
  signal?: AbortSignal
): Promise<MediaItem[]> {
  if (!langCode || langCode === 'All') return [];
  const cacheKey = `lang:${langCode}:${kind}`;
  if (studioHubCache.has(cacheKey)) return studioHubCache.get(cacheKey)!;
  const sessionCached = readSessionApiCache<MediaItem[]>(cacheKey);
  if (sessionCached?.length) {
    studioHubCache.set(cacheKey, sessionCached);
    return sessionCached;
  }

  const jobs: Promise<MediaItem[]>[] = [];
  if (kind === 'All' || kind === 'Film') {
    jobs.push(fetchTMDBDiscoverMedia('movie', { with_original_language: langCode, 'vote_count.gte': '5' }, signal));
  }
  if (kind === 'All' || kind === 'Series') {
    jobs.push(fetchTMDBDiscoverMedia('tv', { with_original_language: langCode, 'vote_count.gte': '5' }, signal));
  }
  const results = await Promise.allSettled(jobs);
  let combined: MediaItem[] = [];
  for (const res of results) {
    if (res.status === 'fulfilled') {
      combined = mergeApiFeedItems(combined, res.value);
    }
  }
  studioHubCache.set(cacheKey, combined);
  writeSessionApiCache(cacheKey, combined);
  return combined;
}

export interface DirectStreamOption {
  id: string;
  provider: 'vidrock' | 'vidvault' | 'zokoanime' | 'witanime';
  providerLabel: string;
  label: string;
  url: string;
  proxiedUrl: string;
  downloadProxyUrl?: string;
  mediaType: 'hls' | 'mp4';
  quality: string;
  qualities?: string[];
  audioTrack?: 'sub' | 'dub' | 'orig';
}

export interface DirectSubtitleTrack {
  label: string;
  lang: string;
  url: string;
  format: 'vtt' | 'srt' | 'ass';
}

export interface DirectSkipHint {
  intro?: [number, number];
  outro?: [number, number];
}

export interface DirectStreamsResponse {
  available: boolean;
  kind: MediaKind;
  title?: string;
  sources: DirectStreamOption[];
  subtitles: DirectSubtitleTrack[];
  skip?: DirectSkipHint;
  reason?: string;
}

const directStreamsCache = new Map<string, { expiresAt: number; data: DirectStreamsResponse }>();

export async function fetchDirectStreams(
  opts: {
    kind: MediaKind;
    tmdbId?: string;
    tmdbMediaType?: 'movie' | 'tv';
    tmdbSeason?: number;
    tmdbEpisodeOffset?: number;
    malId?: string;
    slug?: string;
    title?: string;
    titles?: string[];
    format?: string;
    season?: number;
    episode?: number;
    track?: 'sub' | 'dub';
    forceRefresh?: boolean;
  },
  signal?: AbortSignal
): Promise<DirectStreamsResponse> {
  const ep = Math.max(1, Number(opts.episode) || 1);
  const season = Math.max(1, Number(opts.season) || 1);
  const track = opts.track === 'dub' ? 'dub' : 'sub';
  const cacheKey = [
    opts.kind,
    opts.tmdbId || '',
    opts.malId || '',
    opts.slug || '',
    opts.title || '',
    opts.format || '',
    season,
    ep,
    track,
  ].join('::');

  if (!opts.forceRefresh) {
    const hit = directStreamsCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data;
  }

  const params = new URLSearchParams({
    kind: opts.kind,
    season: String(season),
    episode: String(ep),
    track,
  });
  if (opts.tmdbId) params.set('tmdbId', opts.tmdbId);
  if (opts.tmdbMediaType) params.set('tmdbMediaType', opts.tmdbMediaType);
  if (opts.tmdbSeason) params.set('tmdbSeason', String(opts.tmdbSeason));
  if (opts.tmdbEpisodeOffset) params.set('tmdbEpisodeOffset', String(opts.tmdbEpisodeOffset));
  if (opts.malId) params.set('malId', opts.malId);
  if (opts.slug) params.set('slug', opts.slug);
  if (opts.title) params.set('title', opts.title);
  if (opts.format) params.set('format', opts.format);
  if (opts.titles?.length) {
    params.set('titles', opts.titles.slice(0, 5).join('||'));
  }

  let data: DirectStreamsResponse;
  try {
    data = await apiJSON<DirectStreamsResponse>(
      `/api/streams/direct?${params.toString()}`,
      {},
      signal
    );
  } catch (err) {
    if (signal?.aborted) throw err;
    data = {
      available: false,
      kind: opts.kind,
      sources: [],
      subtitles: [],
      reason: 'Could not reach direct stream resolver.',
    };
  }

  if ((!data?.available || !Array.isArray(data?.sources) || data.sources.length === 0) && !signal?.aborted) {
    for (const relayOrigin of resolveClientWitRelayOrigins()) {
      if (signal?.aborted) break;
      const relayData = await fetchRelayJsonWithTimeout<DirectStreamsResponse>(
        `${relayOrigin}/api/streams/direct?${params.toString()}`,
        relayOrigin,
        signal
      ).catch(() => null);
      if (relayData?.available && Array.isArray(relayData?.sources) && relayData.sources.length > 0) {
        data = relayData;
        break;
      }
    }
  }

  const normalized: DirectStreamsResponse = {
    available: Boolean(data?.available && Array.isArray(data?.sources) && data.sources.length > 0),
    kind: opts.kind,
    title: data?.title || opts.title,
    sources: Array.isArray(data?.sources) ? data.sources : [],
    subtitles: Array.isArray(data?.subtitles) ? data.subtitles : [],
    ...(data?.skip ? { skip: data.skip } : {}),
    ...(data?.reason ? { reason: data.reason } : {}),
  };

  if (normalized.available) {
    directStreamsCache.set(cacheKey, {
      expiresAt: Date.now() + 3 * 60 * 1000,
      data: normalized,
    });
  }

  return normalized;
}





