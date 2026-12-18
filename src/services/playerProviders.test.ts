import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getFallbackSourceOrderForKind,
  getNextPlayableFallbackSource,
  getOrderedSourcesForKind,
  getPlayerSourceInfo,
  isAnimeCompatibleTitle,
  isAsyncAnimeServerForKind,
  isSourceVisibleForKind,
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

test('DEFAULT_SITE_CONFIG enables WitAnime as primary anime server and respects owner disable toggle', async () => {
  const { DEFAULT_SITE_CONFIG } = await import('./owner');
  assert.equal(DEFAULT_SITE_CONFIG.defaultAnimeServer, 'witanime');
  assert.ok(!DEFAULT_SITE_CONFIG.disabledServers.includes('witanime'));

  const visitorAnimeOrder = getOrderedSourcesForKind('Anime', DEFAULT_SITE_CONFIG.disabledServers);
  assert.equal(visitorAnimeOrder[0], 'witanime');
  assert.equal(visitorAnimeOrder[1], 'arabic');

  const ownerDisabledOrder = getOrderedSourcesForKind('Anime', ['witanime']);
  assert.ok(!ownerDisabledOrder.includes('witanime'));
  assert.equal(ownerDisabledOrder[0], 'arabic');
});

test('TMDB-sourced Japanese anime exposes and defaults WitAnime while keeping TMDB Series servers intact', () => {
  const tmdbAnime: CurrentPlayerTitle = {
    title: 'Jujutsu Kaisen',
    kind: 'Series',
    source: 'TMDB',
    apiId: '95479',
    anilistId: '',
    malId: '',
    format: '',
    overview: '',
    genres: ['Animation', 'Action & Adventure'],
    originLanguage: 'ja',
    year: '2020',
    rating: '8.6',
    poster: '',
    backdrop: '',
    season: 2,
    episode: 5,
    episodes: 23,
    watchedSeconds: 0,
    durationSeconds: 0,
    resumePending: false,
    sourceProvider: 'witanime',
  };

  assert.equal(isAnimeCompatibleTitle(tmdbAnime), true);
  assert.equal(isSourceVisibleForKind('witanime', tmdbAnime.kind, tmdbAnime), true);
  assert.equal(isAsyncAnimeServerForKind('witanime', tmdbAnime.kind, tmdbAnime), true);

  const ordered = getOrderedSourcesForKind(tmdbAnime.kind, [], tmdbAnime);
  assert.equal(ordered[0], 'witanime');
  assert.ok(ordered.includes('arabic'));
  assert.ok(ordered.includes('vidy'));
  assert.ok(ordered.includes('vidfast'));

  const witInfo = getPlayerSourceInfo('witanime', tmdbAnime, 'sub', {
    witanimeEmbedUrl: 'https://cdn.example.com/jjk-s2e5.mp4',
    witanimeMediaType: 'video',
  });
  assert.equal(witInfo.label, 'WitAnime');
  assert.equal(witInfo.url, 'https://cdn.example.com/jjk-s2e5.mp4');
  assert.equal(witInfo.mediaType, 'video');

  const tmdbSeriesInfo = getPlayerSourceInfo('vidcore', tmdbAnime);
  assert.equal(
    tmdbSeriesInfo.url,
    'https://vidcore.org/embed/tv/95479/2/5?theme=E11D48&autoplay=false'
  );

  const westernAnimation: CurrentPlayerTitle = {
    ...tmdbAnime,
    title: 'Toy Story',
    kind: 'Film',
    apiId: '862',
    genres: ['Animation', 'Family'],
    originLanguage: 'en',
    season: 1,
    episode: 1,
  };
  assert.equal(isAnimeCompatibleTitle(westernAnimation), false);
  assert.equal(isSourceVisibleForKind('witanime', westernAnimation.kind, westernAnimation), false);
  assert.equal(getOrderedSourcesForKind(westernAnimation.kind, [], westernAnimation)[0], 'arabic');
});

test('resolveClientWitRelayOrigins supports https://diynosk.ai.studio via VITE_WITANIME_RELAY_URL and default fallback', async () => {
  const { DEFAULT_CLIENT_WITANIME_RELAY_URL, resolveClientWitRelayOrigins } = await import('./catalogApi');
  assert.equal(DEFAULT_CLIENT_WITANIME_RELAY_URL, 'https://diynosk.ai.studio');

  // Empty VITE_WITANIME_RELAY_URL falls back to https://diynosk.ai.studio for Workers visitors
  assert.deepEqual(
    resolveClientWitRelayOrigins('', 'https://diynosk.ds-yukas.workers.dev'),
    ['https://diynosk.ai.studio']
  );

  // Explicit VITE_WITANIME_RELAY_URL preserves comma-separated order and ignores .workers.dev
  assert.deepEqual(
    resolveClientWitRelayOrigins(
      'https://diynosk.ds-yukas.workers.dev, https://diynosk.ai.studio, https://diynosk.vercel.app',
      'https://diynosk.ds-yukas.workers.dev'
    ),
    ['https://diynosk.ai.studio', 'https://diynosk.vercel.app']
  );

  // Skips currentOrigin to prevent redundant self-relay calls when loaded directly on https://diynosk.ai.studio
  assert.deepEqual(
    resolveClientWitRelayOrigins('https://diynosk.ai.studio', 'https://diynosk.ai.studio'),
    []
  );
});

test('fetchCategoryNewUploads and formatRecentUploadAge surface newest uploads across Films, Series, and Anime', async () => {
  const { fetchCategoryNewUploads, formatRecentUploadAge } = await import('./catalogApi');

  const now = 1_800_000_000_000;
  assert.equal(formatRecentUploadAge(now - 10 * 60 * 1000, now), 'Just uploaded');
  assert.equal(formatRecentUploadAge(now - 3 * 3600 * 1000, now), '3h ago');
  assert.equal(formatRecentUploadAge(now - 30 * 3600 * 1000, now), 'Yesterday');
  assert.equal(formatRecentUploadAge(now - 4 * 86400 * 1000, now), '4d ago');

  const prevFetch = globalThis.fetch;
  const nowSec = Math.floor(Date.now() / 1000);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/movie/now_playing')) {
      return Response.json({
        results: [
          { id: 101, title: 'Older Movie', release_date: '2024-05-01', poster_path: '/old.jpg', popularity: 90, vote_average: 7.4 },
          { id: 102, title: 'Brand New Movie', release_date: new Date().toISOString().slice(0, 10), poster_path: '/new.jpg', popularity: 60, vote_average: 8.1 },
        ],
      });
    }
    if (url.includes('/tv/airing_today')) {
      return Response.json({
        results: [
          { id: 201, name: 'Today Show', first_air_date: '2026-01-01', poster_path: '/today.jpg', vote_average: 8.5 },
        ],
      });
    }
    if (url.includes('/tv/on_the_air')) {
      return Response.json({
        results: [
          { id: 202, name: 'Weekly Show', first_air_date: '2025-10-01', poster_path: '/week.jpg', vote_average: 7.9 },
        ],
      });
    }
    if (url === 'https://graphql.anilist.co') {
      return Response.json({
        data: {
          Page: {
            airingSchedules: [
              {
                id: 1,
                episode: 12,
                airingAt: nowSec - 900,
                media: {
                  id: 301,
                  type: 'ANIME',
                  format: 'TV',
                  isAdult: false,
                  episodes: 24,
                  averageScore: 84,
                  genres: ['Action'],
                  startDate: { year: 2026 },
                  title: { english: 'Fresh Anime' },
                  coverImage: { large: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx301.jpg' },
                },
              },
              {
                id: 2,
                episode: 99,
                airingAt: nowSec - 1200,
                media: {
                  id: 302,
                  type: 'ANIME',
                  format: 'OVA',
                  isAdult: true,
                  genres: ['Hentai'],
                  title: { english: 'Adult Entry' },
                  coverImage: { large: '' },
                },
              },
            ],
          },
        },
      });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    const films = await fetchCategoryNewUploads('Film');
    assert.equal(films[0]?.title, 'Brand New Movie');
    assert.equal(films[0]?.statusCue, 'Just uploaded');

    const series = await fetchCategoryNewUploads('Series');
    assert.equal(series[0]?.title, 'Today Show');
    assert.equal(series[0]?.statusCue, 'Uploaded today');
    assert.equal(series[1]?.statusCue, 'New episodes');

    const anime = await fetchCategoryNewUploads('Anime');
    assert.equal(anime.length, 1);
    assert.equal(anime[0]?.title, 'Fresh Anime');
    assert.equal(anime[0]?.statusCue, 'Ep 12 · Just uploaded');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('fetchArabicAnimeSources and fetchDirectStreams fall back cleanly to https://diynosk.ai.studio relay when edge returns unavailable', async () => {
  const { fetchArabicAnimeSources, fetchDirectStreams } = await import('./catalogApi');
  const prevFetch = globalThis.fetch;
  const requested: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requested.push(u);

    if (u.startsWith('https://diynosk.ai.studio/api/arabic/sources')) {
      return Response.json({
        available: true,
        slug: 'a4u--koori-no-jouheki-2nd-season',
        episode: 11,
        watchUrl: 'https://animee4up.com/episode/koori-no-jouheki-11/',
        sources: [{ id: 'megamax_hls', label: 'MegaMax Direct', url: '/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fep11.m3u8', quality: 'FHD', mediaType: 'video' }],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
      });
    }
    if (u.startsWith('/api/arabic/sources')) {
      return Response.json({
        available: false,
        slug: '',
        episode: 11,
        watchUrl: 'https://animee4up.com',
        sources: [],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
        reason: 'Arabic hardsub mirrors are not available yet for episode 11.',
      });
    }
    if (u.startsWith('https://diynosk.ai.studio/api/streams/direct')) {
      return Response.json({
        available: true,
        kind: 'Film',
        title: 'The Dark Knight',
        sources: [{ id: 'vidrock:nova', provider: 'vidrock', providerLabel: 'VidRock', label: 'VidRock · nova', url: 'https://cdn.example.com/dk.m3u8', proxiedUrl: '/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fdk.m3u8', mediaType: 'hls', quality: '1080p' }],
        subtitles: [],
      });
    }
    if (u.startsWith('/api/streams/direct')) {
      return Response.json({
        available: false,
        kind: 'Film',
        sources: [],
        subtitles: [],
        reason: 'No direct downloadable stream is currently available for this episode.',
      });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    const arRes = await fetchArabicAnimeSources({
      title: 'The Ramparts of Ice',
      kind: 'Anime',
      format: 'TV',
      episode: 11,
      refresh: true,
    });
    assert.equal(arRes.available, true);
    assert.equal(arRes.slug, 'a4u--koori-no-jouheki-2nd-season');
    assert.ok(requested.some((u) => u.startsWith('https://diynosk.ai.studio/api/arabic/sources')));

    const directRes = await fetchDirectStreams({
      kind: 'Film',
      tmdbId: '155',
      title: 'The Dark Knight',
      forceRefresh: true,
    });
    assert.equal(directRes.available, true);
    assert.equal(directRes.sources[0]?.id, 'vidrock:nova');
    assert.ok(requested.some((u) => u.startsWith('https://diynosk.ai.studio/api/streams/direct')));
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('sanitizeSiteConfig restores WitAnime default on pre-cutoff legacy docs while preserving post-cutoff owner overrides', async () => {
  const { sanitizeSiteConfig, WITANIME_DEFAULT_ENABLED_CUTOFF_MS } = await import('./owner');

  const legacyDisabled = sanitizeSiteConfig({
    defaultAnimeServer: 'arabic',
    disabledServers: ['witanime'],
    updatedAtMs: WITANIME_DEFAULT_ENABLED_CUTOFF_MS - 60_000,
  });
  assert.ok(!legacyDisabled.disabledServers.includes('witanime'));
  assert.equal(legacyDisabled.defaultAnimeServer, 'witanime');

  const missingTimestamp = sanitizeSiteConfig({
    disabledServers: [],
  });
  assert.ok(!missingTimestamp.disabledServers.includes('witanime'));
  assert.equal(missingTimestamp.defaultAnimeServer, 'witanime');

  const postCutoffOwnerDisable = sanitizeSiteConfig({
    defaultAnimeServer: 'witanime',
    disabledServers: ['witanime'],
    updatedAtMs: WITANIME_DEFAULT_ENABLED_CUTOFF_MS + 10_000,
  });
  assert.ok(postCutoffOwnerDisable.disabledServers.includes('witanime'));
  assert.equal(postCutoffOwnerDisable.defaultAnimeServer, 'arabic');
});

test('searchCatalog includes WitAnime by default, collapses TMDB+AniList anime duplicates, preserves live-action remakes, and respects includeWitAnime=false', async () => {
  const { searchCatalog, isTmdbAnimeDuplicate } = await import('./catalogApi');
  const prevFetch = globalThis.fetch;
  let witCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://api.themoviedb.org/3/search/multi')) {
      return Response.json({
        results: [
          {
            id: 83095,
            media_type: 'tv',
            name: 'The Quintessential Quintuplets',
            first_air_date: '2019-01-10',
            genre_ids: [16, 35],
            original_language: 'ja',
            poster_path: '/qq19.jpg',
            vote_average: 8.4,
          },
          {
            id: 810693,
            media_type: 'movie',
            title: 'The Quintessential Quintuplets Movie',
            release_date: '2022-05-20',
            genre_ids: [16, 35],
            original_language: 'ja',
            poster_path: '/qq22.jpg',
            vote_average: 8.3,
          },
          {
            id: 1322481,
            media_type: 'movie',
            title: 'The Quintessential Quintuplets *',
            release_date: '2024-09-20',
            genre_ids: [16, 35],
            original_language: 'ja',
            poster_path: '/qq24.jpg',
            vote_average: 7.7,
          },
          {
            id: 1400000,
            media_type: 'movie',
            title: 'The Quintessential Quintuplets 5th Anniversary Concert',
            release_date: '2025-01-01',
            genre_ids: [10402],
            original_language: 'ja',
            poster_path: '/qq25.jpg',
          },
        ],
      });
    }
    if (url === 'https://graphql.anilist.co') {
      return Response.json({
        data: {
          Page: {
            media: [
              {
                id: 103572,
                idMal: 38101,
                format: 'TV',
                isAdult: false,
                startDate: { year: 2019 },
                averageScore: 75,
                genres: ['Comedy', 'Romance'],
                episodes: 12,
                title: {
                  english: 'The Quintessential Quintuplets',
                  romaji: 'Go-toubun no Hanayome',
                },
                coverImage: { large: 'https://s4.anilist.co/qq19.jpg' },
              },
              {
                id: 109261,
                idMal: 39783,
                format: 'TV',
                isAdult: false,
                startDate: { year: 2021 },
                averageScore: 79,
                genres: ['Comedy'],
                episodes: 12,
                title: {
                  english: 'The Quintessential Quintuplets 2',
                  romaji: 'Go-toubun no Hanayome ∬',
                },
                coverImage: { large: 'https://s4.anilist.co/qq21.jpg' },
              },
              {
                id: 131520,
                idMal: 48548,
                format: 'MOVIE',
                isAdult: false,
                startDate: { year: 2022 },
                averageScore: 78,
                genres: ['Comedy'],
                episodes: 1,
                title: {
                  english: 'The Quintessential Quintuplets Movie',
                  romaji: 'Eiga Go-toubun no Hanayome',
                },
                coverImage: { large: 'https://s4.anilist.co/qq22.jpg' },
              },
              {
                id: 163327,
                idMal: 54915,
                format: 'SPECIAL',
                isAdult: false,
                startDate: { year: 2023 },
                averageScore: 79,
                genres: ['Drama'],
                episodes: 2,
                title: {
                  english: 'The Quintessential Quintuplets Specials',
                  romaji: 'Go-toubun no Hanayome∽',
                },
                coverImage: { large: 'https://s4.anilist.co/qq23.jpg' },
              },
              {
                id: 177191,
                idMal: 58755,
                format: 'SPECIAL',
                isAdult: false,
                startDate: { year: 2024 },
                averageScore: 76,
                genres: ['Comedy'],
                episodes: 2,
                title: {
                  english: 'The Quintessential Quintuplets Specials 2',
                  romaji: 'Go-toubun no Hanayome＊',
                },
                coverImage: { large: 'https://s4.anilist.co/qq24.jpg' },
              },
            ],
          },
        },
      });
    }
    if (url.startsWith('/api/witanime/catalog')) {
      witCalls++;
      return Response.json({
        items: [
          { slug: 'go-toubun-no-hanayome', title: 'Go-toubun no Hanayome', poster: '', url: 'https://witanime.org/anime/go-toubun-no-hanayome/', format: 'TV', rating: '8.1' },
          { slug: 'go-toubun-no-hanayome-specials', title: 'Go-toubun no Hanayome~ Specials', poster: '', url: 'https://witanime.org/anime/go-toubun-no-hanayome-specials/', format: 'Special', rating: '8.4' },
          { slug: '5-toubun-no-hanayome-special', title: '5-toubun no Hanayome Special', poster: '', url: 'https://witanime.org/anime/5-toubun-no-hanayome-special/', format: 'Special', rating: '8.4' },
        ],
        source: 'WitAnime',
        page: 1,
        query: 'The Quintessential Quintuplets',
      });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    // 1) Opt-out search: WitAnime omitted, TMDB+AniList duplicates collapsed into 6 clean cards
    const witOptOutSearch = await searchCatalog('The Quintessential Quintuplets', 'All', undefined, {
      includeWitAnime: false,
    });
    assert.equal(witCalls, 0);
    assert.ok(!witOptOutSearch.providerSummary.includes('WitAnime'));
    assert.equal(witOptOutSearch.items.length, 6);
    assert.deepEqual(
      witOptOutSearch.items.map((i) => `${i.kind}:${i.title}`),
      [
        'Anime:The Quintessential Quintuplets',
        'Anime:The Quintessential Quintuplets Movie',
        'Anime:The Quintessential Quintuplets Specials 2',
        'Film:The Quintessential Quintuplets 5th Anniversary Concert',
        'Anime:The Quintessential Quintuplets 2',
        'Anime:The Quintessential Quintuplets Specials',
      ]
    );

    // 2) Default search (WitAnime enabled): Romaji WitAnime hits attach slugs to AniList cards instead of duplicating
    const defaultSearch = await searchCatalog('The Quintessential Quintuplets', 'All');
    assert.equal(witCalls, 1);
    assert.equal(defaultSearch.items.length, 6);
    assert.equal(defaultSearch.items[0]?.witanimeSlug, 'go-toubun-no-hanayome');

    // 3) Live-action TMDB remakes (non-Animation) are never treated as Anime duplicates
    assert.equal(
      isTmdbAnimeDuplicate(
        {
          id: 111110,
          title: 'One Piece',
          kind: 'Series',
          source: 'TMDB',
          year: '2023',
          rating: '8.2',
          overview: '',
          poster: '',
          backdrop: '',
          genres: ['Action', 'Adventure', 'Sci-Fi'],
          originLanguage: 'en',
        },
        {
          id: 21,
          anilistId: 21,
          title: 'One Piece',
          altTitles: ['One Piece'],
          kind: 'Anime',
          source: 'AniList',
          year: '1999',
          rating: '8.7',
          overview: '',
          poster: '',
          backdrop: '',
          genres: ['Action'],
          originLanguage: 'ja',
        }
      ),
      false
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('isForeignArabicSlug, sanitizeSiteConfig film fallback, and parseBackupPayload preserve data integrity', async () => {
  const { isForeignArabicSlug } = await import('./playerProviders');
  const { sanitizeSiteConfig } = await import('./owner');
  const { parseBackupPayload } = await import('./storage');

  for (const prefix of ['a4u--', 'risto--', 'myseed--', 'aflaam--', 'cimaclub--']) {
    assert.equal(isForeignArabicSlug(`${prefix}demo`), true);
  }
  assert.equal(isForeignArabicSlug('jujutsu-kaisen'), false);

  const sanitized = sanitizeSiteConfig({
    defaultFilmServer: 'arabic',
    defaultAnimeServer: 'witanime',
    disabledServers: ['arabic'],
    updatedAtMs: Date.now(),
  });
  assert.notEqual(sanitized.defaultFilmServer, 'arabic');

  const backup = parseBackupPayload(
    JSON.stringify({
      version: 1,
      continueProgress: {
        'tmdb:95479': {
          title: 'Jujutsu Kaisen',
          kind: 'Series',
          source: 'TMDB',
          apiId: '95479',
          originLanguage: 'ja',
          season: 1,
          episode: 2,
          watchedSeconds: 120,
          durationSeconds: 1440,
          updatedAt: Date.now(),
        },
      },
    })
  );
  assert.equal(backup?.continueProgress?.['tmdb:95479']?.originLanguage, 'ja');
});
