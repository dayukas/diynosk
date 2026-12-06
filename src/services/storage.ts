import type { ContinueProgressEntry, LibraryTab, MediaItem } from '../types/media';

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

export interface DiynoskBackupPayload {
  version: 1;
  exportedAt: string;
  lists: Record<LibraryTab, string[]>;
  continueProgress: Record<string, ContinueProgressEntry>;
  watchedEpisodes: EpisodeWatchMap;
  titleCache: Record<string, MediaItem>;
}

export function buildBackupPayload(params: {
  watching: Set<string>;
  later: Set<string>;
  favorites: Set<string>;
  history: Set<string>;
  continueProgress: Record<string, ContinueProgressEntry>;
  watchedEpisodes: EpisodeWatchMap;
  titleCache: Record<string, MediaItem>;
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
  };
}

export function parseBackupPayload(rawText: string): DiynoskBackupPayload | null {
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

    const listsObj = parsed.lists && typeof parsed.lists === 'object' ? parsed.lists : {};
    const sanitizeList = (arr: unknown): string[] =>
      Array.isArray(arr)
        ? arr
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0 && !DEMO_TITLES.has(x))
        : [];

    const continueProgress: Record<string, ContinueProgressEntry> = {};
    if (parsed.continueProgress && typeof parsed.continueProgress === 'object' && !Array.isArray(parsed.continueProgress)) {
      for (const [k, v] of Object.entries(parsed.continueProgress)) {
        if (k && v && typeof v === 'object' && !Array.isArray(v)) {
          continueProgress[k] = v as ContinueProgressEntry;
        }
      }
    }

    const watchedEpisodes: EpisodeWatchMap = {};
    if (parsed.watchedEpisodes && typeof parsed.watchedEpisodes === 'object' && !Array.isArray(parsed.watchedEpisodes)) {
      for (const [k, v] of Object.entries(parsed.watchedEpisodes)) {
        if (k && v && typeof v === 'object' && !Array.isArray(v)) {
          watchedEpisodes[k] = v as Record<string, number>;
        }
      }
    }

    const titleCache: Record<string, MediaItem> = {};
    if (parsed.titleCache && typeof parsed.titleCache === 'object' && !Array.isArray(parsed.titleCache)) {
      for (const [k, v] of Object.entries(parsed.titleCache)) {
        if (k && v && typeof v === 'object' && !Array.isArray(v) && typeof (v as MediaItem).title === 'string') {
          titleCache[k] = v as MediaItem;
        }
      }
    }

    const watching = sanitizeList(listsObj.watching);
    const later = sanitizeList(listsObj.later);
    const favorites = sanitizeList(listsObj.favorites);
    const history = sanitizeList(listsObj.history);

    if (
      !watching.length &&
      !later.length &&
      !favorites.length &&
      !history.length &&
      !Object.keys(continueProgress).length &&
      !Object.keys(watchedEpisodes).length &&
      !Object.keys(titleCache).length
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

export type ArabicSubtitleSize = 'sm' | 'md' | 'lg';
export type ArabicSubtitleStyle = 'boxed' | 'clean';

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
      parsed?.size === 'sm' || parsed?.size === 'lg' ? parsed.size : 'md';
    const style: ArabicSubtitleStyle =
      parsed?.style === 'clean' ? 'clean' : 'boxed';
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

