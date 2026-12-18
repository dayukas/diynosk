import test from 'node:test';
import assert from 'node:assert/strict';
import type { ContinueProgressEntry } from '../types/media';
import { deduplicateContinueEntries, findMatchingContinueTitles } from './storage';

function entry(overrides: Partial<ContinueProgressEntry>): ContinueProgressEntry {
  return {
    title: 'Sample Title',
    kind: 'Anime',
    source: 'AniList',
    id: 'sample-id',
    apiId: '',
    anilistId: '',
    malId: '',
    format: '',
    year: '',
    rating: '',
    overview: '',
    poster: '',
    backdrop: '',
    episodes: 0,
    season: 1,
    episode: 1,
    provider: '',
    watchedSeconds: 0,
    durationSeconds: 0,
    updatedAt: 1000,
    ...overrides,
  };
}

test('deduplicateContinueEntries collapses AniList and TMDB duplicates and backfills missing artwork', () => {
  const newer = entry({
    title: 'Frieren: Beyond Journey’s End',
    kind: 'Anime',
    season: 1,
    episode: 12,
    updatedAt: 5000,
    source: 'AniList',
    anilistId: '154587',
    apiId: '154587',
    poster: '',
    backdrop: '',
  });
  const older = entry({
    title: "Frieren: Beyond Journey's End",
    kind: 'Series',
    season: 1,
    episode: 4,
    updatedAt: 2000,
    source: 'TMDB',
    apiId: '209867',
    anilistId: '154587',
    poster: 'https://image.tmdb.org/t/p/w500/frieren.jpg',
    backdrop: 'https://image.tmdb.org/t/p/w780/frieren-bg.jpg',
    episodes: 28,
  });
  const distinctFilm = entry({
    title: 'Inception',
    kind: 'Film',
    season: 1,
    episode: 1,
    updatedAt: 3000,
    source: 'TMDB',
    apiId: '27205',
  });

  const result = deduplicateContinueEntries([older, distinctFilm, newer]);
  assert.equal(result.length, 2);
  assert.equal(result[0].episode, 12);
  assert.equal(result[0].poster, 'https://image.tmdb.org/t/p/w500/frieren.jpg');
  assert.equal(result[0].backdrop, 'https://image.tmdb.org/t/p/w780/frieren-bg.jpg');
  assert.equal(result[0].episodes, 28);
  assert.equal(result[1].title, 'Inception');
});

test('deduplicateContinueEntries keeps distinct film and episodic entries separate', () => {
  const film = entry({ title: 'Dune', kind: 'Film', source: 'TMDB', apiId: '438631', updatedAt: 4000 });
  const series = entry({ title: 'Dune', kind: 'Series', source: 'TMDB', apiId: '999999', updatedAt: 3000 });
  const result = deduplicateContinueEntries([film, series]);
  assert.equal(result.length, 2);
});

test('findMatchingContinueTitles returns all duplicate keys for clean removal', () => {
  const list = [
    entry({ title: 'Attack on Titan', kind: 'Anime', anilistId: '16498', updatedAt: 2000 }),
    entry({ title: 'Shingeki no Kyojin', kind: 'Anime', anilistId: '16498', updatedAt: 1000 }),
    entry({ title: 'Severance', kind: 'Series', source: 'TMDB', apiId: '95396', updatedAt: 1500 }),
  ];

  const matched = findMatchingContinueTitles(list, 'Attack on Titan').sort();
  assert.deepEqual(matched, ['Attack on Titan', 'Shingeki no Kyojin']);
  assert.deepEqual(findMatchingContinueTitles(list, 'Severance'), ['Severance']);
});
