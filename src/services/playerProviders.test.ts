import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getFallbackSourceOrderForKind,
  getNextPlayableFallbackSource,
  getOrderedSourcesForKind,
  getPlayerSourceInfo,
  PLAYER_SOURCE_ORDER,
  shouldAutoFallbackWitAnimeBlock,
} from './playerProviders';
import type { CurrentPlayerTitle } from '../types/media';

test('Anime server list places WitAnime 1st, Arabic 2nd, Vidy 3rd, VidRift 4th, and orders best to worst', () => {
  const animeOrder = getOrderedSourcesForKind('Anime');
  assert.deepEqual(animeOrder, [
    'witanime',
    'arabic',
    'vidy',
    'vidrift',
    'vidlink',
    'vidsrcsu',
    'vidcore',
    'cinesrc',
    'vidnest',
    'vidcloud',
    'animepahe',
    'vidsrc',
  ]);
  assert.equal(animeOrder[0], 'witanime');
  assert.equal(animeOrder[1], 'arabic');
  assert.equal(animeOrder[2], 'vidy');
  assert.equal(animeOrder[3], 'vidrift');
});

test('Movies (Film) and Series server lists use best-to-worst order including Arabic, VidCore, CineSrc, and 2Embed', () => {
  const expectedFilmSeries = [
    'arabic',
    'vidy',
    'vidrift',
    'vidlink',
    'vidsrcsu',
    'vidcore',
    'cinesrc',
    'vidfast',
    'vidnest',
    'vidrock',
    'twoembed',
    'vidsrc',
    'vidzee',
    'vidprime',
  ];
  assert.deepEqual(getOrderedSourcesForKind('Film'), expectedFilmSeries);
  assert.deepEqual(getOrderedSourcesForKind('Series'), expectedFilmSeries);

  const sampleFilm: CurrentPlayerTitle = {
    title: 'Fight Club',
    kind: 'Film',
    source: 'TMDB',
    apiId: '550',
    anilistId: '',
    malId: '',
    format: 'MOVIE',
    overview: '',
    genres: [],
    year: '1999',
    rating: '8.4',
    poster: '',
    backdrop: '',
    season: 1,
    episode: 1,
    episodes: 1,
    watchedSeconds: 0,
    durationSeconds: 0,
    resumePending: false,
    sourceProvider: 'arabic',
  };
  assert.equal(
    getPlayerSourceInfo('vidcore', sampleFilm).url,
    'https://vidcore.org/embed/movie/550?theme=E11D48&autoplay=false'
  );
  assert.equal(
    getPlayerSourceInfo('cinesrc', sampleFilm).url,
    'https://cinesrc.st/embed/movie/550'
  );
  assert.equal(
    getPlayerSourceInfo('twoembed', sampleFilm).url,
    'https://www.2embed.cc/embed/550'
  );

  const sampleSeries: CurrentPlayerTitle = {
    ...sampleFilm,
    title: 'Game of Thrones',
    kind: 'Series',
    apiId: '1399',
    season: 2,
    episode: 5,
  };
  assert.equal(
    getPlayerSourceInfo('cinesrc', sampleSeries).url,
    'https://cinesrc.st/embed/tv/1399?s=2&e=5'
  );
  assert.equal(
    getPlayerSourceInfo('twoembed', sampleSeries).url,
    'https://www.2embed.cc/embedtv/1399&s=2&e=5'
  );
  assert.equal(
    getPlayerSourceInfo('arabic', sampleSeries, 'sub', {
      arabicEmbedUrl: '/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fvideo.mp4&ref=myseed&fmt=mp4',
      arabicMediaType: 'video',
    }).mediaType,
    'video'
  );
});

test('Fallback order and disabled filter preserve canonical best-to-worst ranking', () => {
  assert.deepEqual(
    getFallbackSourceOrderForKind('Anime', 'witanime').slice(0, 4),
    ['arabic', 'vidy', 'vidrift', 'vidlink']
  );
  assert.deepEqual(
    getOrderedSourcesForKind('Film', ['arabic', 'vidy', 'vidfast']).slice(0, 4),
    ['vidrift', 'vidlink', 'vidsrcsu', 'vidcore']
  );
  assert.equal(PLAYER_SOURCE_ORDER[0], 'witanime');
  assert.equal(PLAYER_SOURCE_ORDER[1], 'arabic');
  assert.equal(PLAYER_SOURCE_ORDER[2], 'vidy');
  assert.equal(PLAYER_SOURCE_ORDER[3], 'vidrift');
});

test('shouldAutoFallbackWitAnimeBlock triggers on 403/401 immediately and on blocked 429 after retry', () => {
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: false, statusCode: 403 }), true);
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: false, statusCode: 401 }), true);
  assert.equal(
    shouldAutoFallbackWitAnimeBlock({ available: false, reason: 'WitAnime watch page returned HTTP 403.' }),
    true
  );
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: false, statusCode: 429 }), false);
  assert.equal(
    shouldAutoFallbackWitAnimeBlock({ available: false, statusCode: 429, blockedByAntiBot: true }, { retried: true }),
    true
  );
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: false, statusCode: 404 }), false);
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: false, statusCode: 404 }, { retried: true }), false);
  assert.equal(shouldAutoFallbackWitAnimeBlock({ available: true, statusCode: 200 }), false);
});

test('getNextPlayableFallbackSource selects async Arabic server after WitAnime instead of skipping to Vidy', () => {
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
  assert.equal(first?.id, 'arabic');

  const withArabicReady = getNextPlayableFallbackSource('Anime', 'witanime', [], sampleAnime, 'sub', {
    arabicEmbedUrl: 'https://megamax.me/iframe/TestDemo',
  });
  assert.equal(withArabicReady?.id, 'arabic');
  assert.equal(withArabicReady?.info.url, 'https://megamax.me/iframe/TestDemo');

  const withArabicDisabled = getNextPlayableFallbackSource('Anime', 'witanime', ['arabic'], sampleAnime, 'sub');
  assert.equal(withArabicDisabled?.id, 'vidy');
  assert.ok(withArabicDisabled?.info.url.includes('vidy.st/anime/21/1'));

  const withArabicAndVidyDisabled = getNextPlayableFallbackSource(
    'Anime',
    'witanime',
    ['arabic', 'vidy'],
    sampleAnime,
    'sub'
  );
  assert.equal(withArabicAndVidyDisabled?.id, 'vidrift');
  assert.ok(withArabicAndVidyDisabled?.info.url.includes('vidrift.net/embed/anilist/21/1'));
});

test('DEFAULT_SITE_CONFIG hides WitAnime by default and restores it first when owner removes it from disabledServers', async () => {
  const { DEFAULT_SITE_CONFIG } = await import('./owner');
  assert.equal(DEFAULT_SITE_CONFIG.defaultAnimeServer, 'arabic');
  assert.ok(DEFAULT_SITE_CONFIG.disabledServers.includes('witanime'));

  const visitorAnimeOrder = getOrderedSourcesForKind('Anime', DEFAULT_SITE_CONFIG.disabledServers);
  assert.ok(!visitorAnimeOrder.includes('witanime'));
  assert.equal(visitorAnimeOrder[0], 'arabic');

  const ownerRestoredOrder = getOrderedSourcesForKind(
    'Anime',
    DEFAULT_SITE_CONFIG.disabledServers.filter((id) => id !== 'witanime')
  );
  assert.equal(ownerRestoredOrder[0], 'witanime');
  assert.equal(ownerRestoredOrder[1], 'arabic');
});
