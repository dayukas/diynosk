import test from 'node:test';
import assert from 'node:assert/strict';
import type { ContinueProgressEntry, LibraryTab, MediaItem } from '../types/media';
import { episodeWatchIdentity, type EpisodeWatchMap } from './storage';
import { computeWatchStats, formatDurationHoursMinutes, formatHoursCompact } from './watchStats';

function emptyCollections(): Record<LibraryTab, Set<string>> {
  return {
    watching: new Set<string>(),
    later: new Set<string>(),
    favorites: new Set<string>(),
    history: new Set<string>(),
  };
}

function makeMedia(overrides: Partial<MediaItem>): MediaItem {
  return {
    id: '1',
    title: 'Sample Title',
    kind: 'Anime',
    source: 'AniList',
    year: '2024',
    rating: '8.5',
    overview: '',
    poster: '',
    backdrop: '',
    genres: ['Action', 'Fantasy'],
    ...overrides,
  };
}

function makeProgress(overrides: Partial<ContinueProgressEntry>): ContinueProgressEntry {
  return {
    title: 'Sample Title',
    kind: 'Anime',
    source: 'AniList',
    id: '1',
    apiId: '1',
    anilistId: '1',
    malId: '',
    format: 'TV',
    year: '2024',
    rating: '8.5',
    overview: '',
    poster: '',
    episodes: 12,
    genres: ['Action', 'Fantasy'],
    season: 1,
    episode: 1,
    provider: 'witanime',
    watchedSeconds: 0,
    durationSeconds: 0,
    updatedAt: Date.now(),
    ...overrides,
  };
}

test('computeWatchStats returns zero watch time when nothing has tracked playback or watched episodes', () => {
  const collections = emptyCollections();
  collections.later.add('Dune: Part Two');
  const titleLookup = new Map<string, MediaItem>([
    [
      'Dune: Part Two',
      makeMedia({
        id: '693134',
        apiId: '693134',
        title: 'Dune: Part Two',
        kind: 'Film',
        source: 'TMDB',
        genres: ['Sci-Fi', 'Adventure'],
      }),
    ],
  ]);

  const stats = computeWatchStats({
    collections,
    titleLookup,
    continueProgress: {},
    watchedMap: {},
  });

  assert.equal(stats.totalSeconds, 0);
  assert.equal(stats.totalHours, 0);
  assert.equal(stats.titlesWatchedCount, 0);
  assert.equal(stats.totalLibraryTitles, 1);
  assert.equal(stats.genreByTime.length, 0);
  assert.equal(stats.genreByLibrary.length, 2);
});

test('computeWatchStats deduplicates active continueProgress episode against watchedMap and totals hours accurately', () => {
  const collections = emptyCollections();
  const aot = makeMedia({
    id: '16498',
    anilistId: '16498',
    title: 'Attack on Titan',
    kind: 'Anime',
    source: 'AniList',
    genres: ['Action', 'Drama'],
  });
  const severance = makeMedia({
    id: '95396',
    apiId: '95396',
    title: 'Severance',
    kind: 'Series',
    source: 'TMDB',
    genres: ['Drama', 'Mystery'],
  });
  collections.watching.add(aot.title);
  collections.watching.add(severance.title);

  const titleLookup = new Map<string, MediaItem>([
    [aot.title, aot],
    [severance.title, severance],
  ]);

  // Attack on Titan: Ep 1 & Ep 2 marked watched (2 * 24m = 48m), Ep 3 active at 12m (720s) -> total 60m (3600s = 1.0 hr)
  // Severance: Ep 1 active at 30m (1800s), no watchedMap entries -> 30m (1800s = 0.5 hr)
  const continueProgress: Record<string, ContinueProgressEntry> = {
    [aot.title]: makeProgress({
      title: aot.title,
      id: '16498',
      anilistId: '16498',
      genres: ['Action', 'Drama'],
      season: 1,
      episode: 3,
      watchedSeconds: 720,
      durationSeconds: 1440,
    }),
    [severance.title]: makeProgress({
      title: severance.title,
      kind: 'Series',
      source: 'TMDB',
      id: '95396',
      apiId: '95396',
      anilistId: '',
      genres: ['Drama', 'Mystery'],
      season: 1,
      episode: 1,
      watchedSeconds: 1800,
      durationSeconds: 2700,
    }),
  };

  const aotIdentity = episodeWatchIdentity(aot);
  const watchedMap: EpisodeWatchMap = {
    [aotIdentity]: {
      '1:1': 1700000001,
      '1:2': 1700000002,
    },
  };

  const stats = computeWatchStats({
    collections,
    titleLookup,
    continueProgress,
    watchedMap,
  });

  // Total: 3600 + 1800 = 5400 seconds = 1.5 hours
  assert.equal(stats.totalSeconds, 5400);
  assert.equal(stats.totalHours, 1.5);
  assert.equal(stats.titlesWatchedCount, 2);
  assert.equal(stats.episodesWatchedCount, 4);

  // Genre shares sum to 100%
  const percentSum = stats.genreByTime.reduce((sum, g) => sum + g.percent, 0);
  assert.ok(Math.abs(percentSum - 100) < 0.01);
  // Drama appears in both titles (0.5h from AoT + 0.25h from Severance = 0.75h = 50%)
  assert.equal(stats.genreByTime[0].genre, 'Drama');
  assert.ok(Math.abs(stats.genreByTime[0].percent - 50) < 0.01);
  assert.equal(stats.formatBreakdown[0].kind, 'Anime');
  assert.equal(stats.formatBreakdown[1].kind, 'Series');
});

test('format helpers output clean human-readable hours and durations', () => {
  assert.equal(formatHoursCompact(0), '0.0 hrs');
  assert.equal(formatHoursCompact(1.5), '1.5 hrs');
  assert.equal(formatHoursCompact(124.4), '124 hrs');
  assert.equal(formatDurationHoursMinutes(5400), '1h 30m');
  assert.equal(formatDurationHoursMinutes(900), '15m');
});
