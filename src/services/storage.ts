import type {
  ContinueProgressEntry,
  CustomUserList,
  LibraryTab,
  MediaItem,
  PersonalRatingsMap,
  PersonalReaction,
} from '../types/media';

const DEMO_TITLES = new Set([
  'The Last Signal',
  'Blue Hour',
  'The Quiet Earth',
  'Paper Moons',
  'Saltwater',
  'Afterimage',
  'Wild Current',
  'Neon Garden',
]);

const EPISODE_WATCH_KEY = 'diynosk-watched-episodes-v1';

export function loadList(key: LibraryTab): Set<string> {
  try {
    const raw = localStorage.getItem('diynosk-' + key);
    const set = new Set<string>(raw === null ? [] : JSON.parse(raw));
    let changed = false;
    for (const title of [...set]) {
      if (DEMO_TITLES.has(title)) {
        set.delete(title);
        changed = true;
      }
    }
    if (changed) saveList(key, set);
    return set;
  } catch {
    return new Set<string>();
  }
}

export function saveList(key: LibraryTab, set: Set<string>): void {
  try {
    localStorage.setItem('diynosk-' + key, JSON.stringify([...set]));
  } catch {
    // ignore storage quota errors
  }
}

export function loadTitleCache(): Record<string, MediaItem> {
  try {
    return JSON.parse(localStorage.getItem('diynosk-title-cache') || '{}');
  } catch {
    return {};
  }
}

export function saveTitleCache(cache: Record<string, MediaItem>): void {
  try {
    localStorage.setItem('diynosk-title-cache', JSON.stringify(cache));
  } catch {
    // ignore storage quota errors
  }
}

export function loadContinueProgress(): Record<string, ContinueProgressEntry> {
  try {
    return JSON.parse(localStorage.getItem('diynosk-continue-progress') || '{}');
  } catch {
    return {};
  }
}

export function saveContinueProgress(progress: Record<string, ContinueProgressEntry>): void {
  try {
    localStorage.setItem('diynosk-continue-progress', JSON.stringify(progress));
  } catch {
    // ignore storage quota errors
  }
}

export type EpisodeWatchMap = Record<string, Record<string, number>>;

export function loadEpisodeWatchState(): EpisodeWatchMap {
  try {
    const value = JSON.parse(localStorage.getItem(EPISODE_WATCH_KEY) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function saveEpisodeWatchState(state: EpisodeWatchMap): void {
  try {
    localStorage.setItem(EPISODE_WATCH_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export function episodeWatchIdentity(item: {
  kind?: string;
  source?: string;
  anilistId?: string | number;
  apiId?: string | number;
  id?: string | number;
  title?: string;
}): string {
  const kind = String(item?.kind || '');
  const anime = kind === 'Anime';
  const provider = anime ? 'AniList' : String(item?.source || 'TMDB');
  const id = String((anime ? item?.anilistId || item?.id : item?.apiId || item?.id) || '').trim();
  const title = String(item?.title || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${kind}:${provider}:${id || title || 'unknown'}`;
}

export function episodeWatchEntryKey(season: number, episode: number): string {
  return `${Math.max(1, Math.floor(Number(season) || 1))}:${Math.max(1, Math.floor(Number(episode) || 1))}`;
}

export function formatPlaybackTime(seconds: number): string {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function normalizeContinueTitle(raw: string): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function continueBucket(entry: Pick<ContinueProgressEntry, 'kind' | 'format'>): 'movie' | 'episodic' {
  const fmt = String(entry.format || '').toUpperCase();
  if (entry.kind === 'Film' || fmt === 'MOVIE') return 'movie';
  return 'episodic';
}

function getContinueMatchKeys(entry: ContinueProgressEntry): string[] {
  const keys: string[] = [];
  const bucket = continueBucket(entry);
  const normTitle = normalizeContinueTitle(entry.title);
  if (normTitle) keys.push(`title:${bucket}:${normTitle}`);
  const anilist = String(entry.anilistId || '').trim();
  if (/^\d+$/.test(anilist)) keys.push(`anilist:${anilist}`);
  const apiId = String(entry.apiId || '').trim();
  if (/^\d+$/.test(apiId) && entry.source) keys.push(`api:${entry.source}:${bucket}:${apiId}`);
  const witSlug = String(entry.witanimeSlug || '').trim().toLowerCase();
  if (witSlug && !/^(?:a4u|risto|myseed|aflaam|cimaclub)--/.test(witSlug)) {
    keys.push(`wit:${witSlug}`);
  }
  return keys;
}

function mergeContinueMetadata(
  winner: ContinueProgressEntry,
  other: ContinueProgressEntry
): ContinueProgressEntry {
  return {
    ...winner,
    apiId: winner.apiId || other.apiId || '',
    anilistId: winner.anilistId || other.anilistId || '',
    malId: winner.malId || other.malId || '',
    witanimeSlug: winner.witanimeSlug || other.witanimeSlug || '',
    witanimeUrl: winner.witanimeUrl || other.witanimeUrl || '',
    format: winner.format || other.format || '',
    year: winner.year || other.year || '',
    rating: winner.rating || other.rating || '',
    overview: winner.overview || other.overview || '',
    poster: winner.poster || other.poster || '',
    backdrop: winner.backdrop || other.backdrop || '',
    episodes: Math.max(Number(winner.episodes) || 0, Number(other.episodes) || 0),
    genres: winner.genres?.length ? winner.genres : other.genres || [],
    originLanguage: winner.originLanguage || other.originLanguage || '',
    // If both are from the same provider/episode and winner lost duration metadata, keep it
    durationSeconds:
      Number(winner.durationSeconds) > 0
        ? Number(winner.durationSeconds)
        : Number(winner.season) === Number(other.season) &&
            Number(winner.episode) === Number(other.episode)
          ? Number(other.durationSeconds) || 0
          : 0,
  };
}

export function deduplicateContinueEntries(entries: ContinueProgressEntry[]): ContinueProgressEntry[] {
  const sorted = [...entries]
    .filter((e) => Boolean(e?.title))
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));

  const out: ContinueProgressEntry[] = [];
  const keyToIndex = new Map<string, number>();

  for (const entry of sorted) {
    const keys = getContinueMatchKeys(entry);
    let existingIdx = -1;
    for (const k of keys) {
      const idx = keyToIndex.get(k);
      if (idx !== undefined) {
        existingIdx = idx;
        break;
      }
    }
    if (existingIdx >= 0) {
      out[existingIdx] = mergeContinueMetadata(out[existingIdx], entry);
      for (const k of keys) {
        if (!keyToIndex.has(k)) keyToIndex.set(k, existingIdx);
      }
    } else {
      const nextIdx = out.length;
      out.push(entry);
      for (const k of keys) {
        keyToIndex.set(k, nextIdx);
      }
    }
  }

  return out;
}

export function findMatchingContinueTitles(
  entries: ContinueProgressEntry[],
  targetTitle: string
): string[] {
  const target = entries.find((e) => e.title === targetTitle);
  if (!target) return [targetTitle];
  const targetKeys = new Set(getContinueMatchKeys(target));
  const matches = new Set<string>([targetTitle]);
  for (const entry of entries) {
    const keys = getContinueMatchKeys(entry);
    if (keys.some((k) => targetKeys.has(k))) {
      matches.add(entry.title);
    }
  }
  return [...matches];
}

export interface DiynoskBackupPayload {
  version: 1;
  exportedAt: string;
  lists: Record<LibraryTab, string[]>;
  continueProgress: Record<string, ContinueProgressEntry>;
  watchedEpisodes: EpisodeWatchMap;
  titleCache: Record<string, MediaItem>;
  ratings?: PersonalRatingsMap;
  customLists?: CustomUserList[];
}

export function buildBackupPayload(params: {
  watching: Set<string>;
  later: Set<string>;
  favorites: Set<string>;
  history: Set<string>;
  continueProgress: Record<string, ContinueProgressEntry>;
  watchedEpisodes: EpisodeWatchMap;
  titleCache: Record<string, MediaItem>;
  ratings?: PersonalRatingsMap;
  customLists?: CustomUserList[];
}): DiynoskBackupPayload {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    lists: {
      watching: [...params.watching],
      later: [...params.later],
      favorites: [...params.favorites],
      history: [...params.history],
    },
    continueProgress: params.continueProgress,
    watchedEpisodes: params.watchedEpisodes,
    titleCache: params.titleCache,
    ratings: params.ratings,
    customLists: params.customLists,
  };
}

export function sanitizePersonalRatings(raw: unknown): PersonalRatingsMap {
  const out: PersonalRatingsMap = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim().slice(0, 300);
    if (!key || DEMO_TITLES.has(key)) continue;
    if (v === 'love' || v === 'like' || v === 'dislike') {
      out[key] = v as PersonalReaction;
      if (Object.keys(out).length >= 500) break;
    }
  }
  return out;
}

export function sanitizeCustomLists(raw: unknown): CustomUserList[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomUserList[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Partial<CustomUserList>;
    const id = String(rec.id || '').trim().slice(0, 64);
    const name = String(rec.name || '').trim().slice(0, 80);
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);
    const seenItems = new Set<string>();
    const items: string[] = [];
    if (Array.isArray(rec.items)) {
      for (const rawItem of rec.items) {
        const title = String(rawItem || '').trim().slice(0, 300);
        if (!title || DEMO_TITLES.has(title) || seenItems.has(title)) continue;
        seenItems.add(title);
        items.push(title);
        if (items.length >= 250) break;
      }
    }
    const createdAt = Number(rec.createdAt) || Date.now();
    const updatedAt = Number(rec.updatedAt) || createdAt;
    out.push({ id, name, items, createdAt, updatedAt });
    if (out.length >= 30) break;
  }
  return out;
}

export function parseBackupPayload(rawText: string): DiynoskBackupPayload | null {
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

    const listsObj = parsed.lists && typeof parsed.lists === 'object' ? parsed.lists : {};
    const sanitizeList = (arr: unknown): string[] => {
      if (!Array.isArray(arr)) return [];
      const seen = new Set<string>();
      const out: string[] = [];
      for (const rawItem of arr) {
        if (typeof rawItem !== 'string') continue;
        const clean = rawItem.trim().slice(0, 300);
        if (!clean || DEMO_TITLES.has(clean) || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= 500) break;
      }
      return out;
    };

    const continueProgress: Record<string, ContinueProgressEntry> = {};
    if (parsed.continueProgress && typeof parsed.continueProgress === 'object' && !Array.isArray(parsed.continueProgress)) {
      const entries = Object.entries(parsed.continueProgress)
        .filter(([k, v]) => k && !DEMO_TITLES.has(k) && v && typeof v === 'object' && !Array.isArray(v))
        .sort((a, b) => Number((b[1] as ContinueProgressEntry)?.updatedAt || 0) - Number((a[1] as ContinueProgressEntry)?.updatedAt || 0))
        .slice(0, 200);
      for (const [k, v] of entries) {
        const key = String(k).trim().slice(0, 300);
        const rec = v as Partial<ContinueProgressEntry>;
        const kind = rec.kind === 'Film' || rec.kind === 'Series' || rec.kind === 'Anime' ? rec.kind : 'Film';
        if (!key) continue;
        continueProgress[key] = {
          title: String(rec.title || key).trim().slice(0, 300),
          kind,
          source:
            rec.source === 'TMDB' ||
            rec.source === 'AniList' ||
            rec.source === 'Jikan' ||
            rec.source === 'WitAnime'
              ? rec.source
              : '',
          id: String(rec.id || '').slice(0, 64),
          apiId: String(rec.apiId || '').slice(0, 64),
          anilistId: String(rec.anilistId || '').slice(0, 64),
          malId: String(rec.malId || '').slice(0, 64),
          witanimeSlug: typeof rec.witanimeSlug === 'string' ? rec.witanimeSlug.slice(0, 128) : undefined,
          witanimeUrl: typeof rec.witanimeUrl === 'string' ? rec.witanimeUrl.slice(0, 500) : undefined,
          format: String(rec.format || '').slice(0, 32),
          year: String(rec.year || '').slice(0, 16),
          rating: String(rec.rating || '').slice(0, 16),
          overview: String(rec.overview || '').slice(0, 1000),
          poster: String(rec.poster || '').slice(0, 500),
          backdrop: rec.backdrop ? String(rec.backdrop).slice(0, 500) : undefined,
          episodes: Math.max(0, Number(rec.episodes) || 0),
          genres: Array.isArray(rec.genres)
            ? rec.genres.filter((g): g is string => typeof g === 'string').slice(0, 10)
            : [],
          originLanguage: typeof rec.originLanguage === 'string' ? rec.originLanguage.slice(0, 16) : undefined,
          season: Math.max(1, Number(rec.season) || 1),
          episode: Math.max(1, Number(rec.episode) || 1),
          provider: typeof rec.provider === 'string' ? (rec.provider.slice(0, 32) as ContinueProgressEntry['provider']) : '',
          watchedSeconds: Math.max(0, Number(rec.watchedSeconds) || 0),
          durationSeconds: Math.max(0, Number(rec.durationSeconds) || 0),
          updatedAt: Number(rec.updatedAt) || Date.now(),
        };
      }
    }

    const watchedEpisodes: EpisodeWatchMap = {};
    if (parsed.watchedEpisodes && typeof parsed.watchedEpisodes === 'object' && !Array.isArray(parsed.watchedEpisodes)) {
      for (const [k, v] of Object.entries(parsed.watchedEpisodes)) {
        const key = String(k || '').trim().slice(0, 300);
        if (!key || !v || typeof v !== 'object' || Array.isArray(v)) continue;
        const cleanMap: Record<string, number> = {};
        for (const [epKey, ts] of Object.entries(v)) {
          if (/^\d+:\d+$/.test(epKey) && Number.isFinite(Number(ts))) {
            cleanMap[epKey] = Number(ts);
          }
          if (Object.keys(cleanMap).length >= 2500) break;
        }
        if (Object.keys(cleanMap).length > 0) {
          watchedEpisodes[key] = cleanMap;
          if (Object.keys(watchedEpisodes).length >= 300) break;
        }
      }
    }

    const titleCache: Record<string, MediaItem> = {};
    if (parsed.titleCache && typeof parsed.titleCache === 'object' && !Array.isArray(parsed.titleCache)) {
      for (const [k, v] of Object.entries(parsed.titleCache)) {
        const key = String(k || '').trim().slice(0, 300);
        if (!key || DEMO_TITLES.has(key) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
        const rec = v as Partial<MediaItem>;
        if (typeof rec.title !== 'string' || !rec.title.trim()) continue;
        titleCache[key] = rec as MediaItem;
        if (Object.keys(titleCache).length >= 500) break;
      }
    }

    const watching = sanitizeList(listsObj.watching);
    const later = sanitizeList(listsObj.later);
    const favorites = sanitizeList(listsObj.favorites);
    const history = sanitizeList(listsObj.history);
    const ratings = sanitizePersonalRatings(parsed.ratings);
    const customLists = sanitizeCustomLists(parsed.customLists);

    if (
      !watching.length &&
      !later.length &&
      !favorites.length &&
      !history.length &&
      !Object.keys(continueProgress).length &&
      !Object.keys(watchedEpisodes).length &&
      !Object.keys(titleCache).length &&
      !Object.keys(ratings).length &&
      !customLists.length
    ) {
      return null;
    }

    return {
      version: 1,
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
      lists: { watching, later, favorites, history },
      continueProgress,
      watchedEpisodes,
      titleCache,
      ratings,
      customLists,
    };
  } catch {
    return null;
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to legacy textarea copy
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

const RECENT_SEARCHES_KEY = 'diynosk-recent-searches-v1';
const MAX_RECENT_SEARCHES = 6;

export function loadRecentSearches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      .map((x) => x.trim())
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

export function saveRecentSearch(query: string): string[] {
  const clean = String(query || '').trim();
  if (!clean) return loadRecentSearches();
  const prev = loadRecentSearches();
  const next = [clean, ...prev.filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(
    0,
    MAX_RECENT_SEARCHES
  );
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function removeRecentSearch(query: string): string[] {
  const target = String(query || '').trim().toLowerCase();
  const next = loadRecentSearches().filter((item) => item.toLowerCase() !== target);
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function clearRecentSearches(): string[] {
  try {
    localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch {
    // ignore storage quota errors
  }
  return [];
}

export type ArabicSubtitleSize = 'sm' | 'md' | 'lg' | 'xl';
export type ArabicSubtitleStyle = 'boxed' | 'clean' | 'outline';

export interface ArabicSubtitlePrefs {
  enabled: boolean;
  size: ArabicSubtitleSize;
  style: ArabicSubtitleStyle;
}

const AR_SUB_PREFS_KEY = 'diynosk-ar-sub-prefs-v1';

export function loadArabicSubtitlePrefs(): ArabicSubtitlePrefs {
  try {
    const raw = localStorage.getItem(AR_SUB_PREFS_KEY);
    if (!raw) return { enabled: false, size: 'md', style: 'boxed' };
    const parsed = JSON.parse(raw);
    const size: ArabicSubtitleSize =
      parsed?.size === 'sm' || parsed?.size === 'lg' || parsed?.size === 'xl' ? parsed.size : 'md';
    const style: ArabicSubtitleStyle =
      parsed?.style === 'clean' || parsed?.style === 'outline' ? parsed.style : 'boxed';
    return {
      enabled: Boolean(parsed?.enabled),
      size,
      style,
    };
  } catch {
    return { enabled: false, size: 'md', style: 'boxed' };
  }
}

export function saveArabicSubtitlePrefs(prefs: ArabicSubtitlePrefs): void {
  try {
    localStorage.setItem(AR_SUB_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

const AR_SUB_OFFSETS_KEY = 'diynosk-sub-offsets-v1';
const AR_SUB_TEMPO_KEY = 'diynosk-sub-tempos-v1';

export function loadSavedSubtitleOffset(trackKey: string): number {
  if (!trackKey) return 0;
  try {
    const raw = localStorage.getItem(AR_SUB_OFFSETS_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    const val = Number(map?.[trackKey]);
    return Number.isFinite(val) ? Math.max(-600, Math.min(600, val)) : 0;
  } catch {
    return 0;
  }
}

export function saveSubtitleOffset(trackKey: string, offsetSec: number): void {
  if (!trackKey) return;
  try {
    const raw = localStorage.getItem(AR_SUB_OFFSETS_KEY);
    const prev = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    const next: Record<string, number> = { ...(prev || {}) };
    if (Math.abs(offsetSec) < 0.05) {
      delete next[trackKey];
    } else {
      next[trackKey] = Number(offsetSec.toFixed(1));
    }
    const keys = Object.keys(next);
    if (keys.length > 40) {
      for (const oldKey of keys.slice(0, keys.length - 40)) {
        delete next[oldKey];
      }
    }
    localStorage.setItem(AR_SUB_OFFSETS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function loadSavedSubtitleTempo(trackKey: string): number {
  if (!trackKey) return 1;
  try {
    const raw = localStorage.getItem(AR_SUB_TEMPO_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    const val = Number(map?.[trackKey]);
    return Number.isFinite(val) && val >= 0.9 && val <= 1.1 ? Number(val.toFixed(4)) : 1;
  } catch {
    return 1;
  }
}

export function saveSubtitleTempo(trackKey: string, tempo: number): void {
  if (!trackKey) return;
  try {
    const raw = localStorage.getItem(AR_SUB_TEMPO_KEY);
    const prev = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    const next: Record<string, number> = { ...(prev || {}) };
    if (Math.abs(tempo - 1) < 0.0005) {
      delete next[trackKey];
    } else {
      next[trackKey] = Number(tempo.toFixed(4));
    }
    const keys = Object.keys(next);
    if (keys.length > 40) {
      for (const oldKey of keys.slice(0, keys.length - 40)) {
        delete next[oldKey];
      }
    }
    localStorage.setItem(AR_SUB_TEMPO_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

const DISMISSED_EP_ALERTS_KEY = 'diynosk-dismissed-ep-alerts-v1';

export function loadDismissedEpisodeAlerts(): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISSED_EP_ALERTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
    );
  } catch {
    return new Set<string>();
  }
}

export function dismissEpisodeAlertKey(alertKey: string): Set<string> {
  const prev = loadDismissedEpisodeAlerts();
  prev.add(alertKey);
  const bounded = [...prev].slice(-80);
  try {
    localStorage.setItem(DISMISSED_EP_ALERTS_KEY, JSON.stringify(bounded));
  } catch {
    // ignore storage quota errors
  }
  return new Set(bounded);
}

export function dismissAllEpisodeAlertKeys(alertKeys: string[]): Set<string> {
  const prev = loadDismissedEpisodeAlerts();
  for (const key of alertKeys) {
    if (key) prev.add(key);
  }
  const bounded = [...prev].slice(-80);
  try {
    localStorage.setItem(DISMISSED_EP_ALERTS_KEY, JSON.stringify(bounded));
  } catch {
    // ignore storage quota errors
  }
  return new Set(bounded);
}

export type TvModePreference = 'auto' | 'tv' | 'standard';
const TV_MODE_PREF_KEY = 'diynosk-tv-mode-pref-v1';

export function loadTvModePreference(): TvModePreference {
  try {
    const val = localStorage.getItem(TV_MODE_PREF_KEY);
    if (val === 'tv' || val === 'standard') return val;
    return 'auto';
  } catch {
    return 'auto';
  }
}

export function saveTvModePreference(pref: TvModePreference): void {
  try {
    if (pref === 'auto') localStorage.removeItem(TV_MODE_PREF_KEY);
    else localStorage.setItem(TV_MODE_PREF_KEY, pref);
  } catch {
    // ignore storage quota errors
  }
}

const PERSONAL_RATINGS_KEY = 'diynosk-personal-ratings-v1';
const CUSTOM_LISTS_KEY = 'diynosk-custom-lists-v1';

export function loadPersonalRatings(): PersonalRatingsMap {
  try {
    const raw = localStorage.getItem(PERSONAL_RATINGS_KEY);
    return sanitizePersonalRatings(raw ? JSON.parse(raw) : {});
  } catch {
    return {};
  }
}

export function savePersonalRatings(ratings: PersonalRatingsMap): void {
  try {
    localStorage.setItem(PERSONAL_RATINGS_KEY, JSON.stringify(sanitizePersonalRatings(ratings)));
  } catch {
    // ignore storage quota errors
  }
}

export function loadCustomLists(): CustomUserList[] {
  try {
    const raw = localStorage.getItem(CUSTOM_LISTS_KEY);
    return sanitizeCustomLists(raw ? JSON.parse(raw) : []);
  } catch {
    return [];
  }
}

export function saveCustomLists(lists: CustomUserList[]): void {
  try {
    localStorage.setItem(CUSTOM_LISTS_KEY, JSON.stringify(sanitizeCustomLists(lists)));
  } catch {
    // ignore storage quota errors
  }
}

