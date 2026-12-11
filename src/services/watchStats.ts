import type {
  ContinueProgressEntry,
  LibraryTab,
  MediaItem,
  MediaKind,
} from '../types/media';
import {
  episodeWatchEntryKey,
  episodeWatchIdentity,
  type EpisodeWatchMap,
} from './storage';

export interface GenreBreakdownItem {
  genre: string;
  seconds: number;
  hours: number;
  percent: number;
  titleCount: number;
  color: string;
}

export interface FormatBreakdownItem {
  kind: MediaKind;
  label: string;
  seconds: number;
  hours: number;
  percent: number;
  titleCount: number;
  color: string;
}

export interface WatchStatsSummary {
  totalSeconds: number;
  totalHours: number;
  trackedSeconds: number;
  estimatedSeconds: number;
  titlesWatchedCount: number;
  episodesWatchedCount: number;
  totalLibraryTitles: number;
  genreByTime: GenreBreakdownItem[];
  genreByLibrary: GenreBreakdownItem[];
  formatBreakdown: FormatBreakdownItem[];
}

export const GENRE_CHART_COLORS = [
  '#e11d48', // Crimson primary
  '#f59e0b', // Amber
  '#06b6d4', // Cyan
  '#8b5cf6', // Violet
  '#10b981', // Emerald
  '#ec4899', // Rose pink
  '#64748b', // Slate (Other)
] as const;

const FORMAT_COLORS: Record<MediaKind, string> = {
  Anime: '#e11d48',
  Series: '#06b6d4',
  Film: '#f59e0b',
};

const FORMAT_LABELS: Record<MediaKind, string> = {
  Anime: 'Anime',
  Series: 'Series',
  Film: 'Films',
};

function defaultUnitDurationSeconds(kind: MediaKind, format?: string): number {
  const fmt = String(format || '').trim().toUpperCase();
  if (kind === 'Film') return 110 * 60;
  if (fmt === 'MOVIE' || fmt === 'FILM') return 95 * 60;
  if (kind === 'Anime') return 24 * 60;
  return 45 * 60;
}

function normalizeGenres(raw?: string[]): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const g of raw) {
    const clean = String(g || '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function parseIdentityFallbackKind(identity: string): MediaKind {
  const prefix = identity.split(':')[0];
  if (prefix === 'Anime' || prefix === 'Series' || prefix === 'Film') {
    return prefix;
  }
  return 'Series';
}

function buildGenreBreakdown(
  counts: Map<string, { value: number; titleCount: number }>,
  totalValue: number
): GenreBreakdownItem[] {
  if (totalValue <= 0 || counts.size === 0) return [];

  const sorted = [...counts.entries()]
    .filter(([, entry]) => entry.value > 0)
    .sort((a, b) => b[1].value - a[1].value || b[1].titleCount - a[1].titleCount);

  if (sorted.length === 0) return [];

  const maxSlices = 6;
  const top = sorted.slice(0, maxSlices);
  const rest = sorted.slice(maxSlices);

  const items: GenreBreakdownItem[] = top.map(([genre, entry], idx) => ({
    genre,
    seconds: entry.value,
    hours: entry.value / 3600,
    percent: (entry.value / totalValue) * 100,
    titleCount: entry.titleCount,
    color: GENRE_CHART_COLORS[idx % (GENRE_CHART_COLORS.length - 1)],
  }));

  if (rest.length > 0) {
    const otherValue = rest.reduce((sum, [, entry]) => sum + entry.value, 0);
    const otherTitles = rest.reduce((sum, [, entry]) => sum + entry.titleCount, 0);
    if (otherValue > 0) {
      items.push({
        genre: 'Other',
        seconds: otherValue,
        hours: otherValue / 3600,
        percent: (otherValue / totalValue) * 100,
        titleCount: otherTitles,
        color: GENRE_CHART_COLORS[GENRE_CHART_COLORS.length - 1],
      });
    }
  }

  return items;
}

export function formatHoursCompact(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return '0.0 hrs';
  if (hours < 10) return `${hours.toFixed(1)} hrs`;
  if (hours < 100) return `${hours.toFixed(1)} hrs`;
  return `${Math.round(hours)} hrs`;
}

export function formatDurationHoursMinutes(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  if (safe === 0) return '0m';
  const totalMinutes = Math.floor(safe / 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${Math.max(1, m)}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export function computeWatchStats(params: {
  collections: Record<LibraryTab, Set<string>>;
  titleLookup: Map<string, MediaItem>;
  continueProgress: Record<string, ContinueProgressEntry>;
  watchedMap: EpisodeWatchMap;
}): WatchStatsSummary {
  const { collections, titleLookup, continueProgress, watchedMap } = params;

  // Map episodeWatchIdentity -> canonical title & metadata
  const identityToRecord = new Map<
    string,
    {
      title: string;
      kind: MediaKind;
      format: string;
      genres: string[];
    }
  >();

  const registerRecord = (
    title: string,
    kind: MediaKind,
    format: string,
    genres: string[],
    identityCandidates: string[]
  ) => {
    for (const id of identityCandidates) {
      if (!id) continue;
      const existing = identityToRecord.get(id);
      if (!existing) {
        identityToRecord.set(id, { title, kind, format, genres });
      } else if (existing.genres.length === 0 && genres.length > 0) {
        identityToRecord.set(id, {
          title: existing.title,
          kind: existing.kind,
          format: existing.format || format,
          genres,
        });
      }
    }
  };

  for (const [title, item] of titleLookup.entries()) {
    const id = episodeWatchIdentity(item);
    registerRecord(
      title,
      item.kind,
      item.format || '',
      normalizeGenres(item.genres),
      [id]
    );
  }

  for (const [title, entry] of Object.entries(continueProgress)) {
    const lookup = titleLookup.get(title);
    const kind = entry.kind || lookup?.kind || 'Film';
    const format = entry.format || lookup?.format || '';
    const genres = normalizeGenres(
      entry.genres && entry.genres.length > 0 ? entry.genres : lookup?.genres
    );
    const ids = [episodeWatchIdentity(entry)];
    if (lookup) ids.push(episodeWatchIdentity(lookup));
    registerRecord(title, kind, format, genres, ids);
  }

  // Group watchedMap entries by canonical title or fallback identity key
  const watchedEpisodesByEntity = new Map<
    string,
    {
      title: string;
      kind: MediaKind;
      format: string;
      genres: string[];
      episodes: Set<string>;
    }
  >();

  for (const [identity, epRecord] of Object.entries(watchedMap)) {
    if (!epRecord || typeof epRecord !== 'object') continue;
    const keys = Object.keys(epRecord).filter((k) => Boolean(epRecord[k]));
    if (keys.length === 0) continue;

    const matched = identityToRecord.get(identity);
    const entityKey = matched ? `title:${matched.title}` : `id:${identity}`;
    const existing = watchedEpisodesByEntity.get(entityKey);
    if (existing) {
      for (const k of keys) existing.episodes.add(k);
    } else {
      watchedEpisodesByEntity.set(entityKey, {
        title: matched ? matched.title : identity,
        kind: matched ? matched.kind : parseIdentityFallbackKind(identity),
        format: matched ? matched.format : '',
        genres: matched ? matched.genres : [],
        episodes: new Set(keys),
      });
    }
  }

  // Combine continueProgress & watchedEpisodesByEntity per entity without double-counting
  const entityKeys = new Set<string>();
  for (const title of Object.keys(continueProgress)) {
    entityKeys.add(`title:${title}`);
  }
  for (const key of watchedEpisodesByEntity.keys()) {
    entityKeys.add(key);
  }

  let totalSeconds = 0;
  let trackedSeconds = 0;
  let estimatedSeconds = 0;
  let titlesWatchedCount = 0;
  let episodesWatchedCount = 0;

  const genreTimeCounts = new Map<string, { value: number; titleCount: number }>();
  const formatAccum = new Map<
    MediaKind,
    { seconds: number; titleCount: number }
  >([
    ['Anime', { seconds: 0, titleCount: 0 }],
    ['Series', { seconds: 0, titleCount: 0 }],
    ['Film', { seconds: 0, titleCount: 0 }],
  ]);

  for (const entityKey of entityKeys) {
    const isTitleKey = entityKey.startsWith('title:');
    const title = isTitleKey ? entityKey.slice(6) : '';
    const progress = title ? continueProgress[title] : undefined;
    const lookup = title ? titleLookup.get(title) : undefined;
    const watchedGroup = watchedEpisodesByEntity.get(entityKey);

    const kind: MediaKind =
      progress?.kind ||
      lookup?.kind ||
      watchedGroup?.kind ||
      'Film';
    const format = progress?.format || lookup?.format || watchedGroup?.format || '';
    const genres = normalizeGenres(
      progress?.genres && progress.genres.length > 0
        ? progress.genres
        : lookup?.genres && lookup.genres.length > 0
          ? lookup.genres
          : watchedGroup?.genres
    );

    const measuredDuration =
      progress && Number(progress.durationSeconds) >= 600
        ? Math.min(Number(progress.durationSeconds), 4 * 3600)
        : 0;
    const unitDuration = measuredDuration || defaultUnitDurationSeconds(kind, format);

    const activeTracked = progress
      ? Math.max(0, Math.min(Number(progress.watchedSeconds || 0), 6 * 3600))
      : 0;
    const activeEpKey = progress
      ? episodeWatchEntryKey(progress.season, progress.episode)
      : null;

    const watchedEps = watchedGroup?.episodes;
    let entityTracked = 0;
    let entityEstimated = 0;
    let entityEpisodes = 0;

    if (watchedEps && watchedEps.size > 0) {
      entityEpisodes += watchedEps.size;
      for (const epKey of watchedEps) {
        if (activeEpKey && epKey === activeEpKey && activeTracked > 0) {
          const completedVal = Math.max(activeTracked, unitDuration);
          entityTracked += activeTracked;
          entityEstimated += Math.max(0, completedVal - activeTracked);
        } else {
          entityEstimated += unitDuration;
        }
      }
      if (activeEpKey && !watchedEps.has(activeEpKey) && activeTracked > 0) {
        entityTracked += activeTracked;
        entityEpisodes += 1;
      }
    } else if (activeTracked > 0) {
      entityTracked += activeTracked;
      entityEpisodes += 1;
    }

    const entityTotal = entityTracked + entityEstimated;
    if (entityTotal <= 0) continue;

    totalSeconds += entityTotal;
    trackedSeconds += entityTracked;
    estimatedSeconds += entityEstimated;
    titlesWatchedCount += 1;
    episodesWatchedCount += entityEpisodes;

    const fmtEntry = formatAccum.get(kind);
    if (fmtEntry) {
      fmtEntry.seconds += entityTotal;
      fmtEntry.titleCount += 1;
    }

    const effectiveGenres = genres.length > 0 ? genres : ['Uncategorized'];
    // Distribute hours evenly across a title's genres so donut percentages and hours sum to 100% of total watched time
    const sharePerGenre = entityTotal / effectiveGenres.length;
    for (const genre of effectiveGenres) {
      const prev = genreTimeCounts.get(genre);
      if (prev) {
        prev.value += sharePerGenre;
        prev.titleCount += 1;
      } else {
        genreTimeCounts.set(genre, { value: sharePerGenre, titleCount: 1 });
      }
    }
  }

  // Library-wide genre breakdown (all saved / history / progress titles by weighted count)
  const libraryTitles = new Set<string>();
  for (const tab of ['watching', 'later', 'favorites', 'history'] as LibraryTab[]) {
    for (const t of collections[tab]) libraryTitles.add(t);
  }
  for (const t of Object.keys(continueProgress)) {
    libraryTitles.add(t);
  }

  const genreLibraryCounts = new Map<string, { value: number; titleCount: number }>();
  let totalLibraryCategorized = 0;

  for (const title of libraryTitles) {
    const progress = continueProgress[title];
    const lookup = titleLookup.get(title);
    const genres = normalizeGenres(
      lookup?.genres && lookup.genres.length > 0 ? lookup.genres : progress?.genres
    );
    if (genres.length === 0) continue;
    totalLibraryCategorized += 1;
    const weight = 1 / genres.length;
    for (const genre of genres) {
      const prev = genreLibraryCounts.get(genre);
      if (prev) {
        prev.value += weight;
        prev.titleCount += 1;
      } else {
        genreLibraryCounts.set(genre, { value: weight, titleCount: 1 });
      }
    }
  }

  const formatBreakdown: FormatBreakdownItem[] = (['Anime', 'Series', 'Film'] as MediaKind[])
    .map((kind) => {
      const acc = formatAccum.get(kind)!;
      return {
        kind,
        label: FORMAT_LABELS[kind],
        seconds: acc.seconds,
        hours: acc.seconds / 3600,
        percent: totalSeconds > 0 ? (acc.seconds / totalSeconds) * 100 : 0,
        titleCount: acc.titleCount,
        color: FORMAT_COLORS[kind],
      };
    })
    .filter((entry) => entry.seconds > 0)
    .sort((a, b) => b.seconds - a.seconds);

  return {
    totalSeconds,
    totalHours: totalSeconds / 3600,
    trackedSeconds,
    estimatedSeconds,
    titlesWatchedCount,
    episodesWatchedCount,
    totalLibraryTitles: libraryTitles.size,
    genreByTime: buildGenreBreakdown(genreTimeCounts, totalSeconds),
    genreByLibrary: buildGenreBreakdown(genreLibraryCounts, totalLibraryCategorized),
    formatBreakdown,
  };
}
