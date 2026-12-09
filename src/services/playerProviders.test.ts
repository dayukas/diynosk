import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getFallbackSourceOrderForKind,
  getOrderedSourcesForKind,
  PLAYER_SOURCE_ORDER,
} from './playerProviders';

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
