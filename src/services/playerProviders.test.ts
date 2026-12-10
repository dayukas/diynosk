import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getFallbackSourceOrderForKind,
  getNextPlayableFallbackSource,
  getOrderedSourcesForKind,
  PLAYER_SOURCE_ORDER,
  shouldAutoFallbackWitAnimeBlock,
} from './playerProviders';
import type { CurrentPlayerTitle } from '../types/media';

test('Anime server list places WitAnime 1st, Vidy 2nd, VidRift 3rd, and orders best to worst', () => {
  const animeOrder = getOrderedSourcesForKind('Anime');
  assert.deepEqual(animeOrder, [
    'witanime',
    'vidy',
    'vidrift',
    'vidlink',
    'vidsrcsu',
    'vidnest',
    'vidcloud',
    'animepahe',
    'vidsrc',
  ]);
  assert.equal(animeOrder[0], 'witanime');
  assert.equal(animeOrder[1], 'vidy');
  assert.equal(animeOrder[2], 'vidrift');
});

test('Movies (Film) and Series server lists use best-to-worst order starting with Vidy then VidRift', () => {
  const expectedFilmSeries = [
    'vidy',
    'vidrift',
    'vidlink',
    'vidsrcsu',
    'vidfast',
    'vidnest',
    'vidrock',
    'vidsrc',
    'vidzee',
    'vidprime',
  ];
  assert.deepEqual(getOrderedSourcesForKind('Film'), expectedFilmSeries);
  assert.deepEqual(getOrderedSourcesForKind('Series'), expectedFilmSeries);
});

test('Fallback order and disabled filter preserve canonical best-to-worst ranking', () => {
  assert.deepEqual(
    getFallbackSourceOrderForKind('Anime', 'witanime').slice(0, 4),
    ['vidy', 'vidrift', 'vidlink', 'vidsrcsu']
  );
  assert.deepEqual(
    getOrderedSourcesForKind('Film', ['vidy', 'vidfast']).slice(0, 3),
    ['vidrift', 'vidlink', 'vidsrcsu']
  );
  assert.equal(PLAYER_SOURCE_ORDER[0], 'witanime');
  assert.equal(PLAYER_SOURCE_ORDER[1], 'vidy');
  assert.equal(PLAYER_SOURCE_ORDER[2], 'vidrift');
});

test('shouldAutoFallbackWitAnimeBlock only triggers for unrecoverable 403/401 edge blocks', () => {
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: false, statusCode: 403 }), true);
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: false, statusCode: 401 }), true);
  assert.equal(
    shouldAutoFallbackWitAnimeBlock({ available: false, reason: 'WitAnime watch page returned HTTP 403.' }),
    true
  );
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: false, statusCode: 429 }), false);
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: false, statusCode: 404 }), false);
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: true, statusCode: 200 }), false);
});

test('getNextPlayableFallbackSource picks Vidy then VidRift for Anime and honors disabled servers', () => {
  const sampleAnime: CurrentPlayerTitle = {
    title: 'One Piece',
    kind: 'Anime',
    source: 'AniList',
    apiId: '21',
    anilistId: '21',
    malId: '21',
    format: 'TV',
    overview: '',
    genres: [],
    year: '1999',
    rating: '8.7',
    poster: '',
    backdrop: '',
    season: 1,
    episode: 1,
    episodes: 1100,
    watchedSeconds: 0,
    durationSeconds: 0,
    resumePending: false,
    sourceProvider: 'witanime',
  };

  const first = getNextPlayableFallbackSource('Anime', 'witanime', [], sampleAnime, 'sub');
  assert.equal(first?.id, 'vidy');
  assert.ok(first?.info.url.includes('vidy.st/anime/21/1'));

  const withVidyDisabled = getNextPlayableFallbackSource('Anime', 'witanime', ['vidy'], sampleAnime, 'sub');
  assert.equal(withVidyDisabled?.id, 'vidrift');
  assert.ok(withVidyDisabled?.info.url.includes('vidrift.net/embed/anilist/21/1'));
});
