import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSearchQueries,
  buildWitAnimeMirrorPlan,
  pickBestWitAnimeCandidate,
  type WitAnimeCatalogEntry,
} from './witanimeProxy';

function entry(
  slug: string,
  title: string,
  format = 'TV'
): WitAnimeCatalogEntry {
  return {
    slug,
    title,
    poster: `https://images.witanime.site/posters/${slug}.jpg`,
    url: `https://witanime.site/anime/${slug}`,
    format,
    rating: '8.7',
  };
}

test('pickBestWitAnimeCandidate resolves English title via WitAnime search-rank fallback when Romaji shares no words', () => {
  const candidates = [
    { entry: entry('shingeki-no-kyojin', 'Shingeki no Kyojin', 'TV'), queryIndex: 0, rank: 0 },
    { entry: entry('shingeki-no-kyojin-ova', 'Shingeki no Kyojin OVA', 'OVA'), queryIndex: 0, rank: 1 },
    { entry: entry('shingeki-no-kyojin-season-2', 'Shingeki no Kyojin Season 2', 'TV'), queryIndex: 0, rank: 2 },
  ];
  assert.equal(
    pickBestWitAnimeCandidate(candidates, ['Attack on Titan'], 'TV'),
    'shingeki-no-kyojin'
  );
});

test('pickBestWitAnimeCandidate resolves Demon Slayer even without Romaji altTitles', () => {
  const candidates = [
    { entry: entry('kimetsu-no-yaiba', 'Kimetsu no Yaiba', 'TV'), queryIndex: 0, rank: 0 },
    { entry: entry('kimetsu-no-yaiba-hashira-geiko-hen', 'Kimetsu no Yaiba: Hashira Geiko-hen', 'TV'), queryIndex: 0, rank: 1 },
  ];
  assert.equal(
    pickBestWitAnimeCandidate(candidates, ['Demon Slayer'], 'TV'),
    'kimetsu-no-yaiba'
  );
});

test('pickBestWitAnimeCandidate respects Season 2 when requested from TMDB', () => {
  const candidates = [
    { entry: entry('jujutsu-kaisen', 'JUJUTSU KAISEN', 'TV'), queryIndex: 0, rank: 0 },
    { entry: entry('jujutsu-kaisen-season-2', 'JUJUTSU KAISEN Season 2', 'TV'), queryIndex: 0, rank: 1 },
  ];
  assert.equal(
    pickBestWitAnimeCandidate(candidates, ['Jujutsu Kaisen Season 2', 'Jujutsu Kaisen'], 'TV'),
    'jujutsu-kaisen-season-2'
  );
});

test('pickBestWitAnimeCandidate avoids selecting OVA/Movie when TV series is requested and avoids TV for MOVIE', () => {
  const candidates = [
    { entry: entry('some-anime-ova', 'Some Anime OVA', 'OVA'), queryIndex: 0, rank: 0 },
    { entry: entry('some-anime-movie', 'Some Anime Movie', 'MOVIE'), queryIndex: 0, rank: 1 },
  ];
  assert.equal(
    pickBestWitAnimeCandidate(candidates, ['Unrelated Title'], 'TV'),
    ''
  );

  const jjkCandidates = [
    { entry: entry('jujutsu-kaisen', 'JUJUTSU KAISEN', 'TV'), queryIndex: 0, rank: 0 },
    { entry: entry('jujutsu-kaisen-season-2', 'JUJUTSU KAISEN Season 2', 'TV'), queryIndex: 0, rank: 1 },
  ];
  assert.equal(
    pickBestWitAnimeCandidate(jjkCandidates, ['Jujutsu Kaisen 0'], 'MOVIE'),
    ''
  );
});

test('buildSearchQueries avoids short colon-prefix garbage like Re and adds season-stripped fallback', () => {
  const reQueries = buildSearchQueries(['Re:ZERO -Starting Life in Another World- Season 4']);
  assert.ok(!reQueries.includes('Re'), 'Must not split Re:ZERO into Re');
  assert.ok(reQueries.some((q) => q.includes('Re ZERO')), 'Should keep normalized full query');

  const s2Queries = buildSearchQueries(['Attack on Titan Season 2']);
  assert.equal(s2Queries[0], 'Attack on Titan Season 2');
  assert.ok(s2Queries.includes('Attack on Titan'), 'Should include season-stripped fallback query');
});

test('buildWitAnimeMirrorPlan preserves multi-quality servers and skips 4shared downloads', () => {
  const plan = buildWitAnimeMirrorPlan({
    fhd: [
      { token: 'a'.repeat(32), label: 'Google Drive', version: 'sub', lang: 'jp' },
      { token: 'b'.repeat(32), label: 'Mega', version: 'sub', lang: 'jp' },
    ],
    hd: [
      { token: 'c'.repeat(32), label: 'Google Drive', version: 'sub', lang: 'jp' },
      { token: 'd'.repeat(32), label: '4shared', version: 'sub', lang: 'jp' },
      { token: 'e'.repeat(32), label: 'OK.ru', version: 'sub', lang: 'jp' },
    ],
    sd: [
      { token: 'f'.repeat(32), label: 'Mail.ru', version: 'sub', lang: 'jp' },
    ],
  }, 'sub');

  assert.equal(plan.length, 5);
  assert.equal(plan[0].id, 'mega');
  assert.equal(plan[0].quality, 'FHD');
  assert.ok(plan.some((m) => m.id === 'google' && m.quality === 'FHD'));
  assert.ok(plan.some((m) => m.id === 'google_hd' && m.quality === 'HD'));
  assert.ok(plan.some((m) => m.id === 'ok' && m.quality === 'HD'));
  assert.ok(plan.some((m) => m.id === 'mail' && m.quality === 'SD'));
  assert.ok(!plan.some((m) => m.hostKey === '4shared'));
});

test('resolveWitAnimeSources hydrates persisted mirrors from disk after process/memory restart without upstream calls', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const {
    resetWitAnimeMemoryCachesForTests,
    resolveWitAnimeSources,
    setWitAnimeCacheFileForTests,
  } = await import('./witanimeProxy');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'witanime-store-test-'));
  const cacheFile = path.join(tmpDir, 'store.json');
  const futureExp = Date.now() + 1000 * 60 * 60 * 24;

  try {
    await fs.writeFile(
      cacheFile,
      JSON.stringify({
        version: 1,
        slugs: {
          'test anime::TV': { slug: 'test-anime-slug', expiresAt: futureExp },
        },
        details: {},
        catalogs: {},
        episodes: {
          'test-anime-slug::3': {
            watchUrl: 'https://witanime.site/watch/test-anime-slug/3',
            subtitleTracks: [{ label: 'WitAnime · العربية', url: 'https://cdn.witanime.site/sub.vtt', lang: 'ar' }],
            planByTrack: {
              sub: [
                { id: 'google', label: 'Google Drive', quality: 'FHD', version: 'sub', lang: 'jp' },
                { id: 'mega', label: 'Mega', quality: 'HD', version: 'sub', lang: 'jp' },
              ],
            },
            mirrorsByTrack: {
              sub: {
                google: {
                  source: {
                    id: 'google',
                    label: 'Google Drive',
                    url: 'https://drive.google.com/file/d/abc123/preview',
                    quality: 'FHD',
                    mediaType: 'iframe',
                    referrerPolicy: 'no-referrer',
                  },
                  savedAt: Date.now(),
                  expiresAt: futureExp,
                },
                mega: {
                  source: {
                    id: 'mega',
                    label: 'Mega',
                    url: 'https://mega.nz/embed/xyz789',
                    quality: 'HD',
                    mediaType: 'iframe',
                    referrerPolicy: 'no-referrer',
                  },
                  savedAt: Date.now(),
                  expiresAt: futureExp,
                },
              },
            },
            updatedAt: Date.now(),
          },
        },
      }),
      'utf8'
    );

    resetWitAnimeMemoryCachesForTests();
    setWitAnimeCacheFileForTests(cacheFile);

    const primary = await resolveWitAnimeSources({
      title: 'Test Anime',
      format: 'TV',
      episode: 3,
      track: 'sub',
    });
    assert.equal(primary.available, true);
    assert.equal(primary.slug, 'test-anime-slug');
    assert.equal(primary.sources[0]?.id, 'mega');
    assert.equal(primary.sources[0]?.url, 'https://mega.nz/embed/xyz789');
    assert.equal(primary.mirrors?.length, 2);

    const switched = await resolveWitAnimeSources({
      slug: 'test-anime-slug',
      episode: 3,
      prefer: 'google',
      track: 'sub',
    });
    assert.equal(switched.available, true);
    assert.equal(switched.sources[0]?.id, 'google');
    assert.equal(switched.sources[0]?.url, 'https://drive.google.com/file/d/abc123/preview');
  } finally {
    resetWitAnimeMemoryCachesForTests();
    setWitAnimeCacheFileForTests(null);
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('resolveWitAnimeSources distinguishes HTTP 403 edge blocks from 429 rate limits accurately', async () => {
  const {
    resetWitAnimeMemoryCachesForTests,
    resolveWitAnimeSources,
    setWitAnimeCacheFileForTests,
  } = await import('./witanimeProxy');

  const prevFetch = globalThis.fetch;
  resetWitAnimeMemoryCachesForTests();
  setWitAnimeCacheFileForTests('off');

  globalThis.fetch = (async () =>
    new Response('Forbidden by Cloudflare WAF', { status: 403 })) as typeof fetch;

  try {
    const blocked = await resolveWitAnimeSources({
      title: 'One Piece',
      format: 'TV',
      episode: 1,
    });
    assert.equal(blocked.available, false);
    assert.equal(blocked.blockedByAntiBot, true);
    assert.equal(blocked.statusCode, 403);
    assert.match(blocked.reason || '', /403/);
    assert.ok(!/temporarily busy/i.test(blocked.reason || ''));
  } finally {
    globalThis.fetch = prevFetch;
    resetWitAnimeMemoryCachesForTests();
    setWitAnimeCacheFileForTests(null);
  }
});

test('Anime4up fallback parsers extract search cards, Arabic episode pagination, and strip unembeddable mirrors', async () => {
  const {
    parseAnime4upEpisodesHtml,
    parseAnime4upSearchHtml,
    parseAnime4upServersFromEpisodeHtml,
  } = await import('./anime4upFallback');

  const searchHtml = `
    <div class="anime-card-container">
      <div class="anime-card-poster">
        <img src="https://animee4up.com/wp-content/uploads/2024/one-piece.jpg" alt="One Piece" />
      </div>
      <div class="anime-card-title"><h3><a href="https://animee4up.com/anime/one-piece-gfjgfh/">One Piece</a></h3></div>
      <div class="anime-card-type">TV</div>
    </div>
    <div class="anime-card-container">
      <div class="anime-card-title"><h3><a href="https://animee4up.com/anime/kimi-no-na-wa-film/">Kimi no Na wa.</a></h3></div>
      <div class="anime-card-type">Movie</div>
    </div>
  `;
  const entries = parseAnime4upSearchHtml(searchHtml);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].slug, 'a4u--one-piece-gfjgfh');
  assert.equal(entries[0].format, 'TV');
  assert.equal(entries[1].slug, 'a4u--kimi-no-na-wa-film');
  assert.equal(entries[1].format, 'MOVIE');

  const epHtml = `
    <a href="https://animee4up.com/episode/one-piece-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1/">الحلقة 1</a>
    <a href="https://animee4up.com/episode/فيلم-kimi-no-na-wa/">فيلم</a>
    <a href="https://animee4up.com/episode/one-piece-1/feed/">Feed</a>
    <a href="https://animee4up.com/anime/one-piece-gfjgfh/page/26/">26</a>
  `;
  const parsedEps = parseAnime4upEpisodesHtml(epHtml);
  assert.equal(parsedEps.maxPage, 26);
  assert.equal(parsedEps.episodes.length, 2);
  assert.equal(parsedEps.episodes[0].number, 1);
  assert.equal(parsedEps.episodes[1].isMovie, true);

  const serverHtml = `
    <script>const episodeId = 98765;</script>
    <ul id="episode-servers">
      <li data-watch="${'1'.repeat(32)}"><bdi class="watch-server-name">anime4up1</bdi><span class="quality">FHD</span></li>
      <li data-watch="${'2'.repeat(32)}"><bdi class="watch-server-name">anime4up2</bdi><span class="quality">HD</span></li>
      <li data-watch="${'3'.repeat(32)}"><bdi class="watch-server-name">4shared</bdi><span class="quality">HD</span></li>
      <li data-watch="${'4'.repeat(32)}"><bdi class="watch-server-name">MegaMax</bdi><span class="quality">FHD</span></li>
      <li data-watch="${'5'.repeat(32)}"><bdi class="watch-server-name">MegaMax 2</bdi><span class="quality">FHD</span></li>
      <li data-watch="${'6'.repeat(32)}"><bdi class="watch-server-name">Mp4upload</bdi><span class="quality">FHD</span></li>
      <li data-watch="${'7'.repeat(32)}"><bdi class="watch-server-name">Uqload</bdi><span class="quality">HD</span></li>
    </ul>
  `;
  const parsedServers = parseAnime4upServersFromEpisodeHtml(serverHtml);
  assert.equal(parsedServers.episodeId, '98765');
  assert.ok(!parsedServers.servers.some((s) => /anime4up|4shared/i.test(s.id)));
  assert.equal(parsedServers.servers[0].id, 'megamax');
  assert.equal(parsedServers.servers[1].id, 'megamax2');
  assert.equal(parsedServers.servers[0].hostKey, parsedServers.servers[1].hostKey);
  assert.equal(parsedServers.servers[2].id, 'mp4upload');
  assert.equal(parsedServers.servers[3].id, 'uqload');
});

test('WitAnime stays strictly on WitAnime HTTP 403 while standalone Arabic resolver serves independent Arabic mirrors', async () => {
  const {
    resetWitAnimeMemoryCachesForTests,
    resolveWitAnimeSources,
    setWitAnimeCacheFileForTests,
  } = await import('./witanimeProxy');
  const {
    handleArabicAnimeSourcesRequest,
    resetAnime4upMemoryCachesForTests,
    resolveArabicAnimeSources,
  } = await import('./anime4upFallback');

  const prevFetch = globalThis.fetch;
  resetWitAnimeMemoryCachesForTests();
  resetAnime4upMemoryCachesForTests();
  setWitAnimeCacheFileForTests('off');

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    if (url.startsWith('https://witanime.site')) {
      return new Response('Forbidden by Cloudflare WAF', { status: 403 });
    }
    if (url.startsWith('https://animee4up.com/?search_param=animes')) {
      return new Response(
        `<div class="anime-card-container">
          <div class="anime-card-title"><h3><a href="https://animee4up.com/anime/one-piece-gfjgfh/">One Piece</a></h3></div>
          <div class="anime-card-type">TV</div>
        </div>`,
        { status: 200 }
      );
    }
    if (url === 'https://animee4up.com/anime/one-piece-gfjgfh/') {
      return new Response(
        `<a href="https://animee4up.com/episode/one-piece-episode-1/">الحلقة 1</a>`,
        { status: 200 }
      );
    }
    if (url === 'https://animee4up.com/episode/one-piece-episode-1/') {
      return new Response(
        `<script>const episodeId = 555;</script>
        <ul id="episode-servers">
          <li data-watch="${'a'.repeat(32)}"><bdi class="watch-server-name">anime4up1</bdi><span class="quality">FHD</span></li>
          <li data-watch="${'b'.repeat(32)}"><bdi class="watch-server-name">MegaMax</bdi><span class="quality">FHD</span></li>
          <li data-watch="${'c'.repeat(32)}"><bdi class="watch-server-name">MegaMax 2</bdi><span class="quality">FHD</span></li>
          <li data-watch="${'d'.repeat(32)}"><bdi class="watch-server-name">Mp4upload</bdi><span class="quality">FHD</span></li>
          <li data-watch="${'e'.repeat(32)}"><bdi class="watch-server-name">Uqload</bdi><span class="quality">HD</span></li>
          <li data-watch="${'f'.repeat(32)}"><bdi class="watch-server-name">Vidmoly</bdi><span class="quality">HD</span></li>
        </ul>`,
        { status: 200 }
      );
    }
    if (url === 'https://animee4up.com/episode/one-piece-episode-1/?a4sl_media=1') {
      const bodyStr = String(init?.body || '');
      if (bodyStr.includes('b'.repeat(32))) {
        return Response.json({ play: 'https://megamax.me/iframe/TestEmbed123' });
      }
      if (bodyStr.includes('d'.repeat(32))) {
        return Response.json({ play: 'https://mp4upload.com/embed-test456.html' });
      }
      if (bodyStr.includes('e'.repeat(32))) {
        return Response.json({ play: 'https://uqload.is/e/test789' });
      }
      if (bodyStr.includes('f'.repeat(32))) {
        return Response.json({ play: 'https://vidmoly.net/embed-lazy999.html' });
      }
      return Response.json({ play: '' });
    }
    if (
      url === 'https://megamax.me/iframe/TestEmbed123' ||
      url === 'https://mp4upload.com/embed-test456.html' ||
      url === 'https://uqload.is/e/test789' ||
      url === 'https://uqload.is/embed-test789.html' ||
      url === 'https://vidmoly.net/embed-lazy999.html'
    ) {
      return new Response('<html><head><title>Player</title></head><body>ok</body></html>', { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    const witBlocked = await resolveWitAnimeSources({
      title: 'One Piece',
      format: 'TV',
      episode: 1,
    });
    assert.equal(witBlocked.available, false);
    assert.equal(witBlocked.blockedByAntiBot, true);
    assert.equal(witBlocked.statusCode, 403);
    assert.equal(witBlocked.sources.length, 0);

    const arabicPrimary = await resolveArabicAnimeSources({
      title: 'One Piece',
      format: 'TV',
      episode: 1,
    });
    assert.equal(arabicPrimary.available, true);
    assert.equal(arabicPrimary.slug, 'a4u--one-piece-gfjgfh');
    assert.equal(arabicPrimary.sources.length, 3);
    assert.equal(arabicPrimary.sources[0].id, 'megamax');
    assert.equal(arabicPrimary.sources[0].url, 'https://megamax.me/iframe/TestEmbed123');
    assert.equal(arabicPrimary.sources[1].id, 'mp4upload');
    assert.equal(arabicPrimary.sources[1].url, 'https://mp4upload.com/embed-test456.html');
    assert.equal(arabicPrimary.sources[2].id, 'uqload');
    assert.equal(arabicPrimary.sources[2].url, 'https://uqload.is/e/test789');
    assert.ok(arabicPrimary.mirrors?.some((m) => m.id === 'vidmoly' && !m.url));

    const arabicSwitched = await resolveArabicAnimeSources({
      slug: arabicPrimary.slug,
      title: 'One Piece',
      format: 'TV',
      episode: 1,
      prefer: 'vidmoly',
    });
    assert.equal(arabicSwitched.available, true);
    assert.equal(arabicSwitched.sources[0].id, 'vidmoly');
    assert.equal(arabicSwitched.sources[0].url, 'https://vidmoly.net/embed-lazy999.html');

    const httpResp = await handleArabicAnimeSourcesRequest(
      new URL('https://example.com/api/arabic/sources?title=One+Piece&format=TV&episode=1')
    );
    assert.equal(httpResp.status, 200);
    const json = await httpResp.json() as { available: boolean; sources: Array<{ id: string }> };
    assert.equal(json.available, true);
    assert.equal(json.sources[0]?.id, 'megamax');
  } finally {
    globalThis.fetch = prevFetch;
    resetWitAnimeMemoryCachesForTests();
    resetAnime4upMemoryCachesForTests();
    setWitAnimeCacheFileForTests(null);
  }
});

test('Anime4up episode parser upgrades .anime-first-ep shortcut URL when numbered episode card or aria-label follows, and never poisons WitAnime slugCache', async () => {
  const { parseAnime4upEpisodesHtml } = await import('./anime4upFallback');
  const {
    resetWitAnimeMemoryCachesForTests,
    resolveWitAnimeSources,
    setWitAnimeCacheFileForTests,
    setWitAnimeForceFetchForTests,
  } = await import('./witanimeProxy');

  const realA4uHtml = `
    <a href="https://animee4up.com/episode/black-clover-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-ij9wq/" class="anime-first-ep anime-trailer">
      <i class="fas fa-play"></i> مشاهدة وتحميل الآن
    </a>
    <a href="https://animee4up.com/episode/black-clover-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-ij9wq/">
      الحلقة 1
    </a>
    <a href="https://animee4up.com/episode/black-clover-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-ij9wq/" class="overlay" aria-label="Black Clover الحلقة 1"></a>
    <a class="episodes-load-more" href="https://animee4up.com/anime/black-clover-fgh/page/2/" data-current-page="1" data-max-pages="4"></a>
  `;
  const parsed = parseAnime4upEpisodesHtml(realA4uHtml);
  assert.equal(parsed.maxPage, 4);
  assert.equal(parsed.episodes.length, 1);
  assert.equal(parsed.episodes[0].number, 1);

  const { resetAnime4upMemoryCachesForTests, resolveArabicAnimeSources } = await import(
    './anime4upFallback'
  );

  const prevFetch = globalThis.fetch;
  resetWitAnimeMemoryCachesForTests();
  resetAnime4upMemoryCachesForTests();
  setWitAnimeCacheFileForTests('off');
  setWitAnimeForceFetchForTests(true);

  let witanimeUnblocked = false;
  const requestedWitUrls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    if (url.startsWith('https://witanime.site')) {
      requestedWitUrls.push(url);
      if (!witanimeUnblocked) {
        return new Response('Forbidden', { status: 403 });
      }
      if (url.includes('/browse') || url.includes('/search')) {
        return new Response(
          `<a data-preview="https://witanime.site/preview/anime/black-clover" href="https://witanime.site/anime/black-clover">
            <h3>Black Clover</h3><span class="rounded-md">TV</span>
          </a>`,
          { status: 200 }
        );
      }
      if (url === 'https://witanime.site/watch/black-clover/1') {
        return new Response(
          `<meta name="csrf-token" content="tok123"><script>sourcesUrl: '/watch/black-clover/1/sources'</script>`,
          { status: 200 }
        );
      }
      if (url === 'https://witanime.site/watch/black-clover/1/sources') {
        return Response.json({
          players: { fhd: [{ token: 'a'.repeat(32), label: 'Mega', version: 'sub', lang: 'jp' }] },
          subtitles: [],
        });
      }
      if (url.includes('/watch/stream-source/')) {
        return Response.json({ referrerPolicy: 'no-referrer' });
      }
      if (url.includes('/watch/stream-gate/')) {
        return new Response('', { status: 302, headers: { Location: 'https://mega.nz/embed/recovered' } });
      }
      return new Response('Not found', { status: 404 });
    }

    if (url.startsWith('https://animee4up.com/?search_param=animes')) {
      return new Response(
        `<div class="anime-card-container">
          <div class="anime-card-title"><h3><a href="https://animee4up.com/anime/black-clover-fgh/">Black Clover</a></h3></div>
          <div class="anime-card-type">TV</div>
        </div>`,
        { status: 200 }
      );
    }
    if (url === 'https://animee4up.com/anime/black-clover-fgh/') {
      return new Response(
        `<a href="https://animee4up.com/episode/black-clover-ep-ij9wq/" class="anime-first-ep anime-trailer">مشاهدة</a>
         <a href="https://animee4up.com/episode/black-clover-ep-170/">الحلقة 170</a>
         <a class="episodes-load-more" href="https://animee4up.com/anime/black-clover-fgh/page/2/" data-max-pages="4"></a>`,
        { status: 200 }
      );
    }
    if (url === 'https://animee4up.com/anime/black-clover-fgh/?ep_order=asc') {
      return new Response(realA4uHtml.replace(/black-clover-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-ij9wq/g, 'black-clover-ep-ij9wq'), {
        status: 200,
      });
    }
    if (url === 'https://animee4up.com/episode/black-clover-ep-ij9wq/') {
      return new Response(
        `<script>const episodeId = 777;</script>
         <ul id="episode-servers">
           <li data-watch="${'b'.repeat(32)}"><bdi class="watch-server-name">MegaMax</bdi><span class="quality">FHD</span></li>
         </ul>`,
        { status: 200 }
      );
    }
    if (url === 'https://animee4up.com/episode/black-clover-ep-ij9wq/?a4sl_media=1') {
      return Response.json({ play: 'https://megamax.me/iframe/BlackCloverEp1' });
    }
    if (url === 'https://megamax.me/iframe/BlackCloverEp1') {
      return new Response('<html><body>player</body></html>', { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    // 1. WitAnime AR stays strictly WitAnime (reports 403 block without mixing MegaMax / a4u--)
    const witBlocked = await resolveWitAnimeSources({
      title: 'Black Clover',
      format: 'TV',
      episode: 1,
    });
    assert.equal(witBlocked.available, false);
    assert.equal(witBlocked.statusCode, 403);
    assert.equal(witBlocked.slug, '');

    // 2. Arabic AR resolves real Anime4up MegaMax servers cleanly on its dedicated route
    const viaA4u = await resolveArabicAnimeSources({
      title: 'Black Clover',
      format: 'TV',
      episode: 1,
    });
    assert.equal(viaA4u.available, true);
    assert.equal(viaA4u.slug, 'a4u--black-clover-fgh');
    assert.equal(viaA4u.sources[0].label, 'MegaMax');
    assert.equal(viaA4u.sources[0].url, 'https://megamax.me/iframe/BlackCloverEp1');
    assert.ok(!requestedWitUrls.some((u) => u.includes('witanime.site/watch/a4u--')));

    // 3. WitAnime AR recovers cleanly to real WitAnime Mega once unblocked
    witanimeUnblocked = true;
    const recovered = await resolveWitAnimeSources({
      title: 'Black Clover',
      format: 'TV',
      episode: 1,
      refresh: true,
    });
    assert.equal(recovered.available, true);
    assert.equal(recovered.slug, 'black-clover');
    assert.equal(recovered.sources[0].label, 'Mega');
    assert.equal(recovered.sources[0].url, 'https://mega.nz/embed/recovered');
  } finally {
    globalThis.fetch = prevFetch;
    resetWitAnimeMemoryCachesForTests();
    resetAnime4upMemoryCachesForTests();
    setWitAnimeCacheFileForTests(null);
  }
});

test('WitAnime store hydration discards any legacy a4u-- or animee4up.com entries', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs/promises');
  const {
    hydrateWitAnimeStore,
    resetWitAnimeMemoryCachesForTests,
    resolveWitAnimeSources,
    setWitAnimeCacheFileForTests,
  } = await import('./witanimeProxy');

  const tmpFile = path.join(os.tmpdir(), `witanime-poison-test-${Date.now()}.json`);
  const futureExp = Date.now() + 60 * 60 * 1000;
  await fs.writeFile(
    tmpFile,
    JSON.stringify({
      version: 1,
      slugs: {
        'one piece::TV': { expiresAt: futureExp, slug: 'a4u--one-piece-poison' },
      },
      details: {},
      catalogs: {},
      episodes: {
        'a4u--one-piece-poison::1': {
          watchUrl: 'https://animee4up.com/episode/one-piece-1/',
          subtitleTracks: [],
          planByTrack: { sub: [{ id: 'megamax', label: 'MegaMax', quality: 'FHD', version: 'sub', lang: 'ar' }] },
          mirrorsByTrack: {
            sub: {
              megamax: {
                savedAt: Date.now(),
                expiresAt: futureExp,
                source: { id: 'megamax', label: 'MegaMax', url: 'https://megamax.me/iframe/poison', quality: 'FHD' },
              },
            },
          },
          updatedAt: Date.now(),
        },
      },
    }),
    'utf8'
  );

  resetWitAnimeMemoryCachesForTests();
  setWitAnimeCacheFileForTests(tmpFile);

  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('Forbidden', { status: 403 })) as typeof fetch;

  try {
    await hydrateWitAnimeStore();
    const res = await resolveWitAnimeSources({
      title: 'One Piece',
      format: 'TV',
      episode: 1,
    });
    assert.equal(res.available, false);
    assert.ok(!res.slug.startsWith('a4u--'));
    assert.equal(res.sources.length, 0);
  } finally {
    globalThis.fetch = prevFetch;
    resetWitAnimeMemoryCachesForTests();
    setWitAnimeCacheFileForTests(null);
    await fs.unlink(tmpFile).catch(() => {});
  }
});

test('WitAnime supports /search?q=, /movie/<slug>, and /watch/movie/<slug> for anime movies', async () => {
  const {
    fetchWitAnimeDetail,
    resetWitAnimeMemoryCachesForTests,
    resolveWitAnimeSources,
    setWitAnimeCacheFileForTests,
    setWitAnimeForceFetchForTests,
  } = await import('./witanimeProxy');

  const prevFetch = globalThis.fetch;
  resetWitAnimeMemoryCachesForTests();
  setWitAnimeCacheFileForTests('off');
  setWitAnimeForceFetchForTests(true);

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://witanime.site/search?q=Jujutsu%20Kaisen%200') {
      return new Response(
        `<a data-preview="https://witanime.site/preview/anime/jujutsu-kaisen" href="https://witanime.site/anime/jujutsu-kaisen">
          <h3>JUJUTSU KAISEN</h3><span class="rounded-md">TV</span>
        </a>
        <a data-preview="https://witanime.site/preview/movie/jujutsu-kaisen-0" href="https://witanime.site/movie/jujutsu-kaisen-0">
          <h3>JUJUTSU KAISEN 0</h3><span class="rounded-md">Movie</span>
        </a>`,
        { status: 200 }
      );
    }
    if (url === 'https://witanime.site/anime/jujutsu-kaisen-0') {
      return new Response('Not Found', { status: 404 });
    }
    if (url === 'https://witanime.site/movie/jujutsu-kaisen-0') {
      return new Response(
        `<h1>JUJUTSU KAISEN 0</h1>
         <a href="https://witanime.site/watch/movie/jujutsu-kaisen-0">Watch Movie</a>`,
        { status: 200 }
      );
    }
    if (url === 'https://witanime.site/watch/movie/jujutsu-kaisen-0') {
      return new Response(
        `<meta name="csrf-token" content="mvtok"><script>sourcesUrl: '/watch/movie/jujutsu-kaisen-0/sources'</script>`,
        { status: 200 }
      );
    }
    if (url === 'https://witanime.site/watch/movie/jujutsu-kaisen-0/sources') {
      return Response.json({
        players: { fhd: [{ token: 'f'.repeat(32), label: 'Mega', version: 'sub', lang: 'jp' }] },
        subtitles: [],
      });
    }
    if (url.includes('/watch/stream-source/')) {
      return Response.json({ referrerPolicy: 'no-referrer' });
    }
    if (url.includes('/watch/stream-gate/')) {
      return new Response('', { status: 302, headers: { Location: 'https://mega.nz/embed/jjk0movie' } });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    const detail = await fetchWitAnimeDetail('jujutsu-kaisen-0');
    assert.ok(detail);
    assert.equal(detail.format, 'MOVIE');
    assert.equal(detail.episodes[0]?.url, 'https://witanime.site/watch/movie/jujutsu-kaisen-0');

    const movieStream = await resolveWitAnimeSources({
      title: 'Jujutsu Kaisen 0',
      format: 'MOVIE',
      episode: 1,
    });
    assert.equal(movieStream.available, true);
    assert.equal(movieStream.slug, 'jujutsu-kaisen-0');
    assert.equal(movieStream.watchUrl, 'https://witanime.site/watch/movie/jujutsu-kaisen-0');
    assert.equal(movieStream.sources[0].url, 'https://mega.nz/embed/jjk0movie');
  } finally {
    globalThis.fetch = prevFetch;
    resetWitAnimeMemoryCachesForTests();
    setWitAnimeCacheFileForTests(null);
  }
});

test('mediaProxy blocks private IPs and rewrites extensionless fmt=hls playlists safely', async () => {
  const { handleMediaProxyRequest } = await import('./mediaProxy');

  const blocked = await handleMediaProxyRequest(
    new URL('http://localhost:3000/api/media/proxy?url=http%3A%2F%2F127.0.0.1%3A8080%2Fsecret')
  );
  assert.equal(blocked.status, 400);

  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nhttps://cdn.example.com/seg1.jpg', {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })) as typeof fetch;

  try {
    const proxied = await handleMediaProxyRequest(
      new URL(
        'http://localhost:3000/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fmaster&ref=vidrock&fmt=hls'
      )
    );
    assert.equal(proxied.status, 200);
    assert.match(proxied.headers.get('content-type') || '', /mpegurl/);
    const body = await proxied.text();
    assert.match(body, /\/api\/media\/proxy\?url=https%3A%2F%2Fcdn\.example\.com%2Fseg1\.jpg&ref=vidrock/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('witanimeCacheStore sanitizes embeds, strips direct mp4s, blocks contaminated sources, and honors prefer server on decode', async () => {
  const {
    buildWitEpisodeCacheDocId,
    buildWitSlugCacheDocId,
    decodeFirestoreWitDocument,
    isContaminatedWitStreamData,
    sanitizeWitCacheWritePayload,
    sanitizeWitSlugCachePayload,
  } = await import('./witanimeCacheStore');

  assert.equal(buildWitSlugCacheDocId('One Piece', 'TV'), 'slug_one-piece_tv');
  assert.equal(buildWitEpisodeCacheDocId('one-piece', 12, 'sub'), 'ep_one-piece__12__sub');
  assert.equal(buildWitEpisodeCacheDocId('a4u--one-piece', 1, 'sub'), '');
  assert.equal(buildWitEpisodeCacheDocId('risto--one-piece', 1, 'sub'), '');

  assert.equal(sanitizeWitSlugCachePayload('One Piece', 'risto--one-piece', 'TV'), null);
  assert.equal(sanitizeWitSlugCachePayload('One Piece', 'one-piece', 'TV')?.cacheId, 'slug_one-piece_tv');

  assert.equal(
    isContaminatedWitStreamData({
      slug: 'risto--one-piece',
      sources: [],
      mirrors: [],
    }),
    true
  );

  const sanitized = sanitizeWitCacheWritePayload(
    {
      available: true,
      slug: 'one-piece',
      episode: 1,
      watchUrl: 'https://witanime.site/watch/one-piece/1',
      sources: [
        { id: 'direct_exp', label: 'Direct MP4', url: 'https://cdn.example.com/ep1.mp4', mediaType: 'video' },
        { id: 'mega', label: 'Mega', url: 'https://mega.nz/embed/onepiece1', quality: 'FHD', mediaType: 'iframe' },
        { id: 'google', label: 'Google Drive', url: 'https://drive.google.com/file/d/op1/preview', quality: 'HD', mediaType: 'iframe' },
      ],
      mirrors: [
        { id: 'mega', label: 'Mega', quality: 'FHD', version: 'sub', lang: 'jp', url: 'https://mega.nz/embed/onepiece1' },
        { id: 'google', label: 'Google Drive', quality: 'HD', version: 'sub', lang: 'jp', url: 'https://drive.google.com/file/d/op1/preview' },
      ],
      downloads: [],
      subtitleTracks: [{ label: 'Arabic', url: 'https://subs.example.com/op1.vtt', lang: 'ar' }],
    },
    'sub'
  );

  assert.ok(sanitized);
  assert.equal(sanitized.cacheId, 'ep_one-piece__1__sub');
  assert.equal(sanitized.sources.length, 2);
  assert.ok(!sanitized.sources.some((s) => s.url.endsWith('.mp4')));

  const firestoreDoc = {
    fields: {
      entryType: { stringValue: 'episode' },
      slug: { stringValue: 'one-piece' },
      episode: { integerValue: '1' },
      watchUrl: { stringValue: 'https://witanime.site/watch/one-piece/1' },
      sources: {
        arrayValue: {
          values: sanitized.sources.map((s) => ({
            mapValue: {
              fields: {
                id: { stringValue: s.id },
                label: { stringValue: s.label },
                url: { stringValue: s.url },
                quality: { stringValue: s.quality || 'HD' },
                mediaType: { stringValue: 'iframe' },
                referrerPolicy: { stringValue: 'no-referrer' },
              },
            },
          })),
        },
      },
      mirrors: {
        arrayValue: {
          values: sanitized.mirrors.map((m) => ({
            mapValue: {
              fields: {
                id: { stringValue: m.id },
                label: { stringValue: m.label },
                quality: { stringValue: m.quality },
                version: { stringValue: m.version },
                lang: { stringValue: m.lang },
                ...(m.url ? { url: { stringValue: m.url } } : {}),
              },
            },
          })),
        },
      },
      subtitleTracks: { arrayValue: { values: [] } },
    },
  };

  const decodedDefault = decodeFirestoreWitDocument(firestoreDoc);
  assert.equal(decodedDefault?.result?.sources[0]?.id, 'mega');

  const decodedPreferGoogle = decodeFirestoreWitDocument(firestoreDoc, 'google');
  assert.equal(decodedPreferGoogle?.result?.sources.length, 1);
  assert.equal(decodedPreferGoogle?.result?.sources[0]?.id, 'google');
  assert.equal(decodedPreferGoogle?.result?.sources[0]?.url, 'https://drive.google.com/file/d/op1/preview');
});

test('witanimeEdgeHelper ignores .workers.dev relays, harvests slug from 403 relay failure, and serves Firestore episode cache', async () => {
  const { resolveEdgeWitSourcesWithRelayAndSharedCache, resolveRelayOrigins } = await import('./witanimeEdgeHelper');

  const relays = resolveRelayOrigins('https://diynosk.ds-yukas.workers.dev, https://diynosk.vercel.app/, http://insecure.example.com');
  assert.deepEqual(relays, ['https://diynosk.vercel.app']);

  const fetchedUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    fetchedUrls.push(u);

    if (u.includes('/documents/witanime_cache/slug_')) {
      return new Response('Not found', { status: 404 });
    }
    if (u.startsWith('https://diynosk.vercel.app/api/witanime/sources')) {
      // Relay could resolve slug from browse/search, then hit 403 on /watch/*
      return Response.json({
        available: false,
        slug: 'one-piece',
        episode: 1,
        watchUrl: 'https://witanime.site/watch/one-piece/1',
        sources: [],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
        statusCode: 403,
        blockedByAntiBot: true,
        reason: 'WitAnime blocked the edge server request (HTTP 403).',
      });
    }
    if (u.includes('/documents/witanime_cache/ep_one-piece__1__sub')) {
      return Response.json({
        fields: {
          entryType: { stringValue: 'episode' },
          slug: { stringValue: 'one-piece' },
          episode: { integerValue: '1' },
          watchUrl: { stringValue: 'https://witanime.site/watch/one-piece/1' },
          sources: {
            arrayValue: {
              values: [
                {
                  mapValue: {
                    fields: {
                      id: { stringValue: 'mega' },
                      label: { stringValue: 'Mega' },
                      url: { stringValue: 'https://mega.nz/embed/cachedHarvest1' },
                      quality: { stringValue: 'FHD' },
                      mediaType: { stringValue: 'iframe' },
                      referrerPolicy: { stringValue: 'no-referrer' },
                    },
                  },
                },
              ],
            },
          },
          mirrors: { arrayValue: { values: [] } },
          subtitleTracks: { arrayValue: { values: [] } },
        },
      });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  let localCalled = false;
  const resp = await resolveEdgeWitSourcesWithRelayAndSharedCache({
    url: new URL('https://diynosk.ds-yukas.workers.dev/api/witanime/sources?title=One+Piece&format=TV&episode=1'),
    relayEnv: 'https://diynosk.ds-yukas.workers.dev, https://diynosk.vercel.app',
    fetchFn: mockFetch,
    localHandler: async () => {
      localCalled = true;
      return Response.json({ available: false }, { status: 200 });
    },
  });

  assert.equal(resp.status, 200);
  const body = (await resp.json()) as { available: boolean; slug: string; sources: Array<{ url: string }> };
  assert.equal(body.available, true);
  assert.equal(body.slug, 'one-piece');
  assert.equal(body.sources[0]?.url, 'https://mega.nz/embed/cachedHarvest1');
  assert.equal(localCalled, false);
  assert.ok(fetchedUrls.some((u) => u.includes('ep_one-piece__1__sub')));
});

test('WitAnime homepage catalog falls back to witanime.org classic cards when witanime.site returns 403', async () => {
  const {
    fetchWitAnimeCatalog,
    resetWitAnimeMemoryCachesForTests,
    setWitAnimeCacheFileForTests,
  } = await import('./witanimeProxy');

  const prevFetch = globalThis.fetch;
  resetWitAnimeMemoryCachesForTests();
  setWitAnimeCacheFileForTests('off');

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://witanime.site/')) {
      return new Response('Forbidden', { status: 403 });
    }
    if (url === 'https://witanime.org/') {
      return new Response(
        `<div class="anime-card-container">
          <div class="anime-card-poster">
            <img src="assets/site-content/posters/test-op.jpg" alt="One Piece" />
          </div>
          <div class="anime-card-type"><a>TV</a></div>
          <div class="anime-card-title"><h3><a href="https://witanime.site/watch/one-piece/1122">One Piece</a></h3></div>
        </div>`,
        { status: 200 }
      );
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    const catalog = await fetchWitAnimeCatalog('', 1, { refresh: true });
    assert.equal(catalog.items.length, 1);
    assert.equal(catalog.items[0]?.slug, 'one-piece');
    assert.equal(catalog.items[0]?.title, 'One Piece');
    assert.equal(catalog.items[0]?.poster, 'https://witanime.org/assets/site-content/posters/test-op.jpg');
    assert.equal(catalog.items[0]?.latestEpisode, 1122);
  } finally {
    globalThis.fetch = prevFetch;
    resetWitAnimeMemoryCachesForTests();
    setWitAnimeCacheFileForTests(null);
  }
});

test('Arabic AR seamlessly falls back to standalone ristoanime.cc when animee4up.com returns empty or 403', async () => {
  const {
    parseRistoEpisodesHtml,
    parseRistoSearchHtml,
    parseRistoWatchServers,
    resetAnime4upMemoryCachesForTests,
    resolveArabicAnimeSources,
  } = await import('./anime4upFallback');

  const ristoSearchHtml = `
    <div class="MovieItem">
      <a href="https://ristoanime.cc/series/one-piece-ar/">
        <span class="categorySpan">TV</span>
        <h4>One Piece</h4>
      </a>
    </div>
  `;
  const rSearch = parseRistoSearchHtml(ristoSearchHtml);
  assert.equal(rSearch.length, 1);
  assert.equal(rSearch[0]?.slug, 'risto--one-piece-ar');

  const rEps = parseRistoEpisodesHtml(
    `<a href="https://ristoanime.cc/one-piece-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1/">الحلقة 1</a>`
  );
  assert.equal(rEps.episodes.length, 1);
  assert.equal(rEps.episodes[0]?.number, 1);

  const rServers = parseRistoWatchServers(
    `<li data-watch="https://mega.nz/embed/ristoMega1"></li><li data-watch="https://vidmoly.org/embed-risto2.html"></li>`
  );
  assert.equal(rServers.length, 2);
  assert.equal(rServers[0]?.id, 'mega');
  assert.equal(rServers[1]?.id, 'vidmoly');

  const prevFetch = globalThis.fetch;
  resetAnime4upMemoryCachesForTests();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://animee4up.com')) {
      return new Response('Forbidden', { status: 403 });
    }
    if (url.startsWith('https://ristoanime.cc/?s=')) {
      return new Response(ristoSearchHtml, { status: 200 });
    }
    if (url === 'https://ristoanime.cc/series/one-piece-ar/') {
      return new Response(
        `<a href="https://ristoanime.cc/one-piece-ep-1/">الحلقة 1</a>`,
        { status: 200 }
      );
    }
    if (url === 'https://ristoanime.cc/one-piece-ep-1/?watch=1') {
      return new Response(
        `<ul><li data-watch="https://mega.nz/embed/ristoEp1"></li><li data-watch="https://uqload.vc/embed-op1.html"></li></ul>`,
        { status: 200 }
      );
    }
    if (url === 'https://mega.nz/embed/ristoEp1' || url === 'https://uqload.vc/embed-op1.html') {
      return new Response('<html><body>player</body></html>', { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    const res = await resolveArabicAnimeSources({
      title: 'One Piece',
      format: 'TV',
      episode: 1,
    });
    assert.equal(res.available, true);
    assert.equal(res.slug, 'risto--one-piece-ar');
    assert.equal(res.sources[0]?.url, 'https://mega.nz/embed/ristoEp1');
    assert.equal(res.mirrors?.length, 2);

    const switched = await resolveArabicAnimeSources({
      slug: res.slug,
      title: 'One Piece',
      format: 'TV',
      episode: 1,
      prefer: 'uqload',
    });
    assert.equal(switched.available, true);
    assert.equal(switched.sources[0]?.url, 'https://uqload.vc/embed-op1.html');
  } finally {
    globalThis.fetch = prevFetch;
    resetAnime4upMemoryCachesForTests();
  }
});

test('witanimeEdgeHelper falls back to shared Firestore cache on HTTP 403 even when refresh=1, and doc IDs match 124-char rules limit', async () => {
  const { resolveEdgeWitSourcesWithRelayAndSharedCache } = await import('./witanimeEdgeHelper');
  const {
    buildWitEpisodeCacheDocId,
    buildWitSlugCacheDocId,
    isValidWitCacheDocId,
    sanitizeWitCacheWritePayload,
  } = await import('./witanimeCacheStore');

  const longEpId = buildWitEpisodeCacheDocId('a'.repeat(120), 4500, 'sub');
  assert.ok(longEpId.length <= 124);
  assert.equal(isValidWitCacheDocId(longEpId), true);

  const longSlugId = buildWitSlugCacheDocId('Very Long Anime Title '.repeat(8), 'MOVIE');
  assert.ok(longSlugId.length <= 124);
  assert.equal(isValidWitCacheDocId(longSlugId), true);

  assert.equal(
    sanitizeWitCacheWritePayload(
      {
        available: true,
        slug: 'risto--bad-slug',
        episode: 1,
        watchUrl: 'https://witanime.site/watch/risto--bad-slug/1',
        sources: [{ id: 'mega', label: 'Mega', url: 'https://mega.nz/embed/abc', mediaType: 'iframe' }],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
      },
      'sub'
    ),
    null
  );

  const mockFetch = (async (input: RequestInfo | URL) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (u.includes('/documents/witanime_cache/slug_one-piece_tv')) {
      return Response.json({
        fields: {
          entryType: { stringValue: 'slug' },
          slug: { stringValue: 'one-piece' },
        },
      });
    }
    if (u.includes('/documents/witanime_cache/ep_one-piece__1__sub')) {
      return Response.json({
        fields: {
          entryType: { stringValue: 'episode' },
          slug: { stringValue: 'one-piece' },
          episode: { integerValue: '1' },
          watchUrl: { stringValue: 'https://witanime.site/watch/one-piece/1' },
          sources: {
            arrayValue: {
              values: [
                {
                  mapValue: {
                    fields: {
                      id: { stringValue: 'mega' },
                      label: { stringValue: 'Mega' },
                      url: { stringValue: 'https://mega.nz/embed/refreshFallback1' },
                      quality: { stringValue: 'FHD' },
                      mediaType: { stringValue: 'iframe' },
                      referrerPolicy: { stringValue: 'no-referrer' },
                    },
                  },
                },
              ],
            },
          },
          mirrors: { arrayValue: { values: [] } },
          subtitleTracks: { arrayValue: { values: [] } },
        },
      });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  const resp = await resolveEdgeWitSourcesWithRelayAndSharedCache({
    url: new URL('https://diynosk.ds-yukas.workers.dev/api/witanime/sources?title=One+Piece&format=TV&episode=1&refresh=1'),
    fetchFn: mockFetch,
    localHandler: async () =>
      Response.json({
        available: false,
        slug: '',
        episode: 1,
        watchUrl: 'https://witanime.site',
        sources: [],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
        blockedByAntiBot: true,
        statusCode: 403,
      }),
  });

  assert.equal(resp.status, 200);
  const body = (await resp.json()) as { available: boolean; slug: string; sources: Array<{ url: string }> };
  assert.equal(body.available, true);
  assert.equal(body.slug, 'one-piece');
  assert.equal(body.sources[0]?.url, 'https://mega.nz/embed/refreshFallback1');
});

test('witanimeEdgeHelper grants cold-start timeouts for free Render relays and iterates multi-origin relays safely', async () => {
  const {
    resolveRelayOrigins,
    resolveRelayTimeoutMs,
    resolveEdgeWitSourcesWithRelayAndSharedCache,
  } = await import('./witanimeEdgeHelper');

  assert.equal(resolveRelayTimeoutMs('https://diynosk-witanime-relay.onrender.com'), 26000);
  assert.equal(resolveRelayTimeoutMs('https://user-space.hf.space'), 26000);
  assert.equal(resolveRelayTimeoutMs('https://diynosk.vercel.app'), 9000);

  assert.deepEqual(
    resolveRelayOrigins(
      'https://diynosk.ds-yukas.workers.dev, http://insecure.example.com, https://diynosk-witanime-relay.onrender.com, https://diynosk.vercel.app, https://diynosk.vercel.app/'
    ),
    ['https://diynosk-witanime-relay.onrender.com', 'https://diynosk.vercel.app']
  );

  const requestedUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requestedUrls.push(u);
    if (u.startsWith('https://diynosk.vercel.app/')) {
      return Response.json({
        available: false,
        slug: 'one-piece',
        episode: 2,
        watchUrl: 'https://witanime.site/watch/one-piece/2',
        sources: [],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
        blockedByAntiBot: true,
        statusCode: 403,
      });
    }
    if (u.startsWith('https://diynosk-witanime-relay.onrender.com/')) {
      return Response.json({
        available: true,
        slug: 'one-piece',
        episode: 2,
        watchUrl: 'https://witanime.site/watch/one-piece/2',
        sources: [{ id: 'mega', label: 'Mega', url: 'https://mega.nz/embed/renderEp2', quality: 'FHD', mediaType: 'iframe' }],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
      });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  const resp = await resolveEdgeWitSourcesWithRelayAndSharedCache({
    url: new URL('https://diynosk.ds-yukas.workers.dev/api/witanime/sources?title=One+Piece&format=TV&episode=2'),
    relayEnv: 'https://diynosk.vercel.app, https://diynosk-witanime-relay.onrender.com',
    fetchFn: mockFetch,
    localHandler: async () =>
      Response.json({
        available: false,
        slug: '',
        episode: 2,
        watchUrl: 'https://witanime.site',
        sources: [],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
        blockedByAntiBot: true,
        statusCode: 403,
      }),
  });

  assert.equal(resp.status, 200);
  const body = (await resp.json()) as { available: boolean; slug: string; sources: Array<{ url: string }> };
  assert.equal(body.available, true);
  assert.equal(body.slug, 'one-piece');
  assert.equal(body.sources[0]?.url, 'https://mega.nz/embed/renderEp2');
  assert.ok(requestedUrls.some((u) => u.startsWith('https://diynosk.vercel.app/')));
  assert.ok(requestedUrls.some((u) => u.startsWith('https://diynosk-witanime-relay.onrender.com/')));
  // Ensures slug harvested from failed first relay was forwarded to second relay
  const renderCall = requestedUrls.find((u) => u.startsWith('https://diynosk-witanime-relay.onrender.com/'));
  assert.ok(renderCall?.includes('slug=one-piece'));
});

test('Arabic AR unpacks MegaMax/Uqload into ad-free direct video streams and skips dead Mp4upload mirrors', async () => {
  const {
    resetAnime4upMemoryCachesForTests,
    resolveArabicAnimeSources,
    unpackPackerScripts,
  } = await import('./anime4upFallback');

  const samplePacked = `eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0.1="https://2.3/4/5.6";',7,7,'MDCore|wurl|mxdrop|click|dl|video|mp4'.split('|')))`;
  const unpacked = unpackPackerScripts(samplePacked);
  assert.equal(unpacked.length, 1);
  assert.equal(unpacked[0], 'MDCore.wurl="https://mxdrop.click/dl/video.mp4";');

  const prevFetch = globalThis.fetch;
  resetAnime4upMemoryCachesForTests();

  const megaMaxDataPage = JSON.stringify({
    version: 'inertia-v2',
    component: 'files/mirror/video',
    props: {
      streams: {
        data: [
          {
            label: '1080p',
            mirrors: [
              { driver: 'lulustream', link: 'https://luplaylu.com/e/cleanHls1080' },
              { driver: 'mixdrop', link: 'https://mxdrop.click/e/cleanMp41080' },
            ],
          },
        ],
      },
    },
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    if (url.startsWith('https://animee4up.com/?search_param=animes')) {
      return new Response(
        `<div class="anime-card-container">
          <div class="anime-card-title"><h3><a href="https://animee4up.com/anime/dandadan-ar/">Dandadan</a></h3></div>
          <div class="anime-card-type">TV</div>
        </div>`,
        { status: 200 }
      );
    }
    if (url === 'https://animee4up.com/anime/dandadan-ar/') {
      return new Response(`<a href="https://animee4up.com/episode/dandadan-ep-1/">الحلقة 1</a>`, { status: 200 });
    }
    if (url === 'https://animee4up.com/episode/dandadan-ep-1/') {
      return new Response(
        `<script>const episodeId = 909;</script>
        <ul id="episode-servers">
          <li data-watch="${'1'.repeat(32)}"><bdi class="watch-server-name">MegaMax</bdi><span class="quality">FHD</span></li>
          <li data-watch="${'2'.repeat(32)}"><bdi class="watch-server-name">Mp4upload</bdi><span class="quality">FHD</span></li>
          <li data-watch="${'3'.repeat(32)}"><bdi class="watch-server-name">Uqload</bdi><span class="quality">HD</span></li>
        </ul>`,
        { status: 200 }
      );
    }
    if (url === 'https://animee4up.com/episode/dandadan-ep-1/?a4sl_media=1') {
      const bodyStr = String(init?.body || '');
      if (bodyStr.includes('1'.repeat(32))) {
        return Response.json({ play: 'https://megamax.me/iframe/Dandadan1' });
      }
      if (bodyStr.includes('2'.repeat(32))) {
        return Response.json({ play: 'https://mp4upload.com/embed-dead999.html' });
      }
      if (bodyStr.includes('3'.repeat(32))) {
        return Response.json({ play: 'https://uqload.vc/e/ddd1' });
      }
      return Response.json({ play: '' });
    }
    if (url === 'https://megamax.me/iframe/Dandadan1') {
      return new Response(
        `<html><body><div id="app"></div><script data-page="app" type="application/json">${megaMaxDataPage}</script></body></html>`,
        { status: 200 }
      );
    }
    if (url === 'https://luplaylu.com/e/cleanHls1080') {
      return new Response(
        `<script>jwplayer("v").setup({sources:[{file:"https://cdn.luplaylu.com/hls/dandadan1.m3u8"}]});</script>`,
        { status: 200 }
      );
    }
    if (url === 'https://mxdrop.click/e/cleanMp41080') {
      return new Response(`<script>${samplePacked}</script>`, { status: 200 });
    }
    if (url === 'https://mp4upload.com/embed-dead999.html') {
      return new Response(`<html><head><title>Video removed</title></head></html>`, { status: 200 });
    }
    if (url === 'https://uqload.vc/e/ddd1') {
      return new Response(`<html><body><div id="desk"></div></body></html>`, { status: 200 });
    }
    if (url === 'https://uqload.vc/embed-ddd1.html') {
      return new Response(
        `<script>eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0:{sources:["https://1.2/3/4/5.6"]}',7,7,'clappr|strm2|uqload.vc|hls2|ddd1|master|m3u8'.split('|')))</script>`,
        { status: 200 }
      );
    }
    if (url === 'https://strm2.uqload.vc/hls2/ddd1/master.m3u8') {
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nindex.m3u8', {
        status: 200,
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
      });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    const res = await resolveArabicAnimeSources({
      title: 'Dandadan',
      format: 'TV',
      episode: 1,
    });
    assert.equal(res.available, true);
    assert.equal(res.sources[0]?.id, 'megamax_hls');
    assert.equal(res.sources[0]?.mediaType, 'video');
    assert.equal(
      res.sources[0]?.url,
      '/api/media/proxy?url=https%3A%2F%2Fcdn.luplaylu.com%2Fhls%2Fdandadan1.m3u8&ref=lulustream&fmt=hls'
    );
    assert.equal(res.sources[1]?.id, 'megamax_mp4');
    assert.equal(res.sources[1]?.mediaType, 'video');
    assert.equal(
      res.sources[1]?.url,
      '/api/media/proxy?url=https%3A%2F%2Fmxdrop.click%2Fdl%2Fvideo.mp4&ref=mixdrop&fmt=mp4'
    );
    assert.ok(!res.sources.some((s) => s.id === 'mp4upload'), 'Dead Mp4upload mirror must be skipped');
    assert.ok(res.mirrors?.some((m) => m.id === 'megamax' && m.label === 'MegaMax (Embed)'));

    const uqSwitched = await resolveArabicAnimeSources({
      slug: res.slug,
      title: 'Dandadan',
      format: 'TV',
      episode: 1,
      prefer: 'uqload',
    });
    assert.equal(uqSwitched.available, true);
    assert.equal(uqSwitched.sources[0]?.id, 'uqload');
    assert.equal(uqSwitched.sources[0]?.mediaType, 'video');
    assert.equal(uqSwitched.sources[0]?.url, 'https://strm2.uqload.vc/hls2/ddd1/master.m3u8');
  } finally {
    globalThis.fetch = prevFetch;
    resetAnime4upMemoryCachesForTests();
  }
});

test('Arabic Film & Series (MySeed) parses Arabic ordinals, decodes mirrors, skips dead 404 quality tiers, and serves verified MP4 streams', async () => {
  const {
    decodeMySeedMirrorUrl,
    parseMySeedEpisodesHtml,
    parseMySeedSearchHtml,
    parseMySeedSeasonsHtml,
    parseMySeedWatchHtml,
    pickBestMySeedCandidate,
    resetArabicFilmCachesForTests,
  } = await import('./arabicFilms');
  const { resolveArabicAnimeSources } = await import('./anime4upFallback');

  const sampleSearchHtml = `
    <a title="مسلسل Game of Thrones مترجم" href="https://myseed.sbs/selary/game-of-thrones-sub/">GoT</a>
    <a title="فيلم Fight Club 1999 مترجم" href="https://myseed.sbs/fight-club-1999/">Fight Club</a>
    <a title="فيلم Fight Club 1999 مدبلج" href="https://myseed.sbs/fight-club-dub/">Fight Club Dub</a>
  `;
  const entries = parseMySeedSearchHtml(sampleSearchHtml);
  assert.equal(entries.length, 3);
  const pickedFilm = pickBestMySeedCandidate(entries, ['Fight Club'], 'Film', '1999');
  assert.equal(pickedFilm?.url, 'https://myseed.sbs/fight-club-1999/');
  const pickedSeries = pickBestMySeedCandidate(entries, ['Game of Thrones'], 'Series');
  assert.equal(pickedSeries?.url, 'https://myseed.sbs/selary/game-of-thrones-sub/');

  const sampleSeasonsHtml = `
    <div class="seasons__switcher">
      <ul>
        <li><a href="https://myseed.sbs/selary/got-s1/">الموسم الأول</a></li>
        <li><a href="https://myseed.sbs/selary/got-s2/">الموسم الثاني</a></li>
      </ul>
    </div> </div>
    <div class="episodes__list">
      <a href="https://myseed.sbs/got-ep-1/" title="الحلقة 1">1</a>
      <a href="https://myseed.sbs/got-ep-2/" title="الحلقة 2">2</a>
    </div>
    <aside class="sidebar">
      <a href="https://myseed.sbs/sidebar-ep-99/" title="الحلقة 99">99</a>
    </aside>
  `;
  const seasons = parseMySeedSeasonsHtml(sampleSeasonsHtml);
  assert.deepEqual(seasons, [
    { season: 1, url: 'https://myseed.sbs/selary/got-s1/' },
    { season: 2, url: 'https://myseed.sbs/selary/got-s2/' },
  ]);
  const episodes = parseMySeedEpisodesHtml(sampleSeasonsHtml);
  assert.deepEqual(episodes, [
    { episode: 1, url: 'https://myseed.sbs/got-ep-1/' },
    { episode: 2, url: 'https://myseed.sbs/got-ep-2/' },
  ]);

  const vidmolyB64 = Buffer.from('https://vidmoly.net/embed-test99.html', 'utf8').toString('base64url');
  assert.equal(
    decodeMySeedMirrorUrl(`https://m.myseed.pics/vid/?id=${vidmolyB64}`),
    'https://vidmoly.net/embed-test99.html'
  );
  assert.equal(
    decodeMySeedMirrorUrl(`https://m.myseed.pics/vid/?id=${Buffer.from('https://myseed.sbs/internal', 'utf8').toString('base64')}`),
    ''
  );

  const parsedWatch = parseMySeedWatchHtml(`
    <div data-post="4242"></div>
    <script>var csrf__token = "tok99";</script>
    <button data-quality="1080"></button>
    <button data-quality="720"></button>
    <ul>
      <li data-link="https://myseed.sbs/vids.php?t=tok1080" data-server="0" data-qu="1080" data-direct-arabseed="1"></li>
      <li data-link="https://m.myseed.pics/vid/?id=${vidmolyB64}" data-server="2" data-qu="720"></li>
    </ul>
  `);
  assert.equal(parsedWatch.postId, '4242');
  assert.equal(parsedWatch.csrfToken, 'tok99');
  assert.deepEqual(parsedWatch.qualities, ['1080', '720']);
  assert.equal(parsedWatch.servers.length, 2);

  const prevFetch = globalThis.fetch;
  resetArabicFilmCachesForTests();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://myseed.sbs/find/')) {
      return new Response(sampleSearchHtml, { status: 200 });
    }
    if (url === 'https://myseed.sbs/fight-club-1999/watch/') {
      return new Response(
        `<div data-post="4242"></div>
         <script>var csrf__token = "tok99";</script>
         <button data-quality="1080"></button>
         <button data-quality="720"></button>
         <ul>
           <li data-link="/vids.php?t=q1080" data-server="0" data-qu="1080" data-direct-arabseed="1"></li>
           <li data-link="https://m.myseed.pics/vid/?id=${vidmolyB64}" data-server="2" data-qu="720"></li>
         </ul>`,
        { status: 200 }
      );
    }
    if (url === 'https://myseed.sbs/get__watch__server/') {
      const bodyStr = String(init?.body || '');
      if (bodyStr.includes('quality=720')) {
        return Response.json({ type: 'success', server: '/vids.php?t=q720' });
      }
      return Response.json({ type: 'success', server: '/vids.php?t=q1080' });
    }
    if (url === 'https://myseed.sbs/vids.php?t=q1080') {
      return new Response(`<iframe src="https://d.myseed.tv/player-gateway.php?id=1080"></iframe>`, { status: 200 });
    }
    if (url === 'https://myseed.sbs/vids.php?t=q720') {
      return new Response(`<iframe src="https://d.myseed.tv/player-gateway.php?id=720"></iframe>`, { status: 200 });
    }
    if (url === 'https://d.myseed.tv/player-gateway.php?id=1080') {
      return new Response(`<video><source src="https://cdn1.cdn.makeup/good/1080/video.mp4" /></video>`, { status: 200 });
    }
    if (url === 'https://d.myseed.tv/player-gateway.php?id=720') {
      return new Response(`<video><source src="https://cdn2.cdn.makeup/dead/720/video.mp4" /></video>`, { status: 200 });
    }
    if (url === 'https://cdn1.cdn.makeup/good/1080/video.mp4') {
      return new Response(new Uint8Array([0, 0]), { status: 206, headers: { 'Content-Type': 'video/mp4' } });
    }
    if (url === 'https://cdn2.cdn.makeup/dead/720/video.mp4') {
      return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/html' } });
    }
    if (url === 'https://vidmoly.net/embed-test99.html') {
      return new Response('<html><body>vidmoly embed</body></html>', { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const filmRes = await resolveArabicAnimeSources({
      title: 'Fight Club',
      kind: 'Film',
      year: '1999',
    });
    assert.equal(filmRes.available, true);
    assert.ok(filmRes.slug.startsWith('myseed--'));
    assert.equal(filmRes.sources.length, 1);
    assert.equal(filmRes.sources[0]?.id, 'myseed_1080');
    assert.equal(filmRes.sources[0]?.mediaType, 'video');
    assert.equal(
      filmRes.sources[0]?.url,
      '/api/media/proxy?url=https%3A%2F%2Fcdn1.cdn.makeup%2Fgood%2F1080%2Fvideo.mp4&ref=myseed&fmt=mp4'
    );
    assert.ok(!filmRes.mirrors?.some((m) => m.id === 'myseed_720'), 'Stale 404 720p tier must be filtered out');
    assert.ok(filmRes.mirrors?.some((m) => m.id === 'vidmoly' && m.url === 'https://vidmoly.net/embed-test99.html'));
  } finally {
    globalThis.fetch = prevFetch;
    resetArabicFilmCachesForTests();
  }
});

test('https://diynosk.ai.studio is supported as a trusted public origin and WitAnime relay host in helper, subtitles, and worker.ts', async () => {
  const {
    DEFAULT_WITANIME_RELAY_ORIGINS,
    isTrustedPublicOrigin,
    resolveRelayOrigins,
    TRUSTED_PUBLIC_ORIGINS,
  } = await import('./witanimeEdgeHelper');
  const { default: worker } = await import('../worker');

  assert.ok(TRUSTED_PUBLIC_ORIGINS.includes('https://diynosk.ds-yukas.workers.dev'));
  assert.ok(TRUSTED_PUBLIC_ORIGINS.includes('https://diynosk.ai.studio'));
  assert.equal(isTrustedPublicOrigin('https://diynosk.ai.studio/'), true);
  assert.equal(isTrustedPublicOrigin('https://diynosk.ds-yukas.workers.dev'), true);
  assert.equal(isTrustedPublicOrigin('https://evil.example.com'), false);

  assert.deepEqual(
    resolveRelayOrigins(DEFAULT_WITANIME_RELAY_ORIGINS, 'https://diynosk.ds-yukas.workers.dev'),
    ['https://diynosk.ai.studio', 'https://diynosk.vercel.app']
  );
  // Self-origin exclusion prevents relay loops if worker or node runs on https://diynosk.ai.studio
  assert.deepEqual(
    resolveRelayOrigins('https://diynosk.ai.studio, https://diynosk.vercel.app', 'https://diynosk.ai.studio'),
    ['https://diynosk.vercel.app']
  );

  const prevFetch = globalThis.fetch;
  const hitUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    hitUrls.push(u);
    if (u.startsWith('https://diynosk.ai.studio/api/witanime/sources')) {
      return Response.json({
        available: true,
        slug: 'one-piece',
        episode: 7,
        watchUrl: 'https://witanime.site/watch/one-piece/7',
        sources: [{ id: 'mega', label: 'Mega', url: 'https://mega.nz/embed/aistudio7', quality: 'FHD', mediaType: 'iframe' }],
        mirrors: [{ id: 'mega', label: 'Mega', quality: 'FHD', version: 'sub', lang: 'jp', url: 'https://mega.nz/embed/aistudio7' }],
        downloads: [],
        subtitleTracks: [{ label: 'WitAnime · العربية', url: 'https://cdn.witanime.site/ep7.vtt', lang: 'ar' }],
      });
    }
    if (u.startsWith('https://diynosk.ai.studio/api/subtitles/file')) {
      return new Response('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nمرحبا\n', {
        status: 200,
        headers: { 'Content-Type': 'text/vtt; charset=utf-8' },
      });
    }
    if (u.startsWith('https://cdn.witanime.site/') || u.startsWith('https://witanime.site/')) {
      return new Response('Forbidden', { status: 403 });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  const dummyEnv = {
    ASSETS: { fetch: async () => new Response('ok', { status: 200 }) },
  };

  try {
    // 1. Worker /api/health returns 200 with CORS headers
    const healthRes = await worker.fetch(new Request('https://diynosk.ds-yukas.workers.dev/api/health'), dummyEnv);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), '*');

    // 2. Worker /api/subtitles OPTIONS preflight succeeds cleanly
    const subOpts = await worker.fetch(
      new Request('https://diynosk.ds-yukas.workers.dev/api/subtitles', { method: 'OPTIONS' }),
      dummyEnv
    );
    assert.equal(subOpts.status, 204);
    assert.equal(subOpts.headers.get('access-control-allow-origin'), '*');

    // 3. Worker /api/subtitles forwards WitAnime subtitle lookup to default https://diynosk.ai.studio relay & sets CORS headers
    const subRes = await worker.fetch(
      new Request('https://diynosk.ds-yukas.workers.dev/api/subtitles?type=anime&title=One+Piece&witanimeSlug=one-piece&episode=7'),
      dummyEnv
    );
    assert.equal(subRes.status, 200);
    assert.equal(subRes.headers.get('access-control-allow-origin'), '*');
    const subJson = (await subRes.json()) as { tracks: Array<{ source: string; url: string }> };
    assert.ok(subJson.tracks.some((t) => t.source === 'WitAnime' && t.url.includes('/api/subtitles/file')));
    assert.ok(hitUrls.some((u) => u.startsWith('https://diynosk.ai.studio/api/witanime/sources')));

    // 4. Worker /api/subtitles/file falls back to WITANIME_RELAY_URL when cdn.witanime.site blocks Worker IP with 403
    const subFileRes = await worker.fetch(
      new Request(
        'https://diynosk.ds-yukas.workers.dev/api/subtitles/file?url=' +
          encodeURIComponent('https://cdn.witanime.site/ep7.vtt')
      ),
      dummyEnv
    );
    assert.equal(subFileRes.status, 200);
    assert.equal(subFileRes.headers.get('access-control-allow-origin'), '*');
    assert.match(await subFileRes.text(), /مرحبا/);
    assert.ok(hitUrls.some((u) => u.startsWith('https://diynosk.ai.studio/api/subtitles/file')));

    // 5. Worker /api/witanime/sources forwards cleanly to https://diynosk.ai.studio when WITANIME_RELAY_URL is configured or defaulted
    const srcRes = await worker.fetch(
      new Request('https://diynosk.ds-yukas.workers.dev/api/witanime/sources?title=One+Piece&format=TV&episode=7'),
      { ...dummyEnv, WITANIME_RELAY_URL: 'https://diynosk.ai.studio' }
    );
    assert.equal(srcRes.status, 200);
    assert.equal(srcRes.headers.get('access-control-allow-origin'), '*');
    const srcJson = (await srcRes.json()) as { available: boolean; sources: Array<{ url: string }> };
    assert.equal(srcJson.available, true);
    assert.equal(srcJson.sources[0]?.url, 'https://mega.nz/embed/aistudio7');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Arabic AR filters 403 administrative blocks (Sibnet Video), Sorry/not-found (Vidmoly), dead OK.ru/Uqload, and unwraps MegaMax /e/, Sendvid, and alive Vidmoly direct streams', async () => {
  const {
    extractSendvidMp4,
    extractVidmolyHls,
    parseRistoWatchServers,
    probeArabicMirrorHealth,
    resetAnime4upMemoryCachesForTests,
    resolveArabicAnimeSources,
  } = await import('./anime4upFallback');

  // 1. Sibnet ("Video") and legacy dead hosts are stripped immediately from Risto watch lists
  const parsedRisto = parseRistoWatchServers(`
    <ul>
      <li data-watch="https://video.sibnet.ru/shell.php?videoid=999"></li>
      <li data-watch="https://verystream.com/e/dead99"></li>
      <li data-watch="https://vidmoly.net/embed-dead404.html"></li>
      <li data-watch="https://sendvid.com/embed/alive777"></li>
    </ul>
  `);
  assert.equal(parsedRisto.length, 2);
  assert.ok(!parsedRisto.some((s) => s.url.includes('sibnet') || s.url.includes('verystream')));

  const prevFetch = globalThis.fetch;
  resetAnime4upMemoryCachesForTests();

  const megaMaxDirectPage = JSON.stringify({
    version: 'inertia-v2',
    component: 'files/mirror/video',
    props: {
      streams: {
        data: [
          {
            label: '720p',
            mirrors: [{ driver: 'lulustream', link: 'https://lulustream.com/e/gintama720' }],
          },
        ],
      },
    },
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    // Dead Sibnet 403 Varnish/admin block
    if (url.includes('video.sibnet.ru')) {
      return new Response('<h1>403 Forbidden</h1><p>Request forbidden by administrative rules.</p>', { status: 403 });
    }
    // Dead Vidmoly ("Sorry / This video not found!")
    if (url === 'https://vidmoly.net/embed-dead404.html') {
      return new Response('<html><body><h1>Sorry</h1><p>This video not found!</p></body></html>', { status: 404 });
    }
    // Alive Vidmoly
    if (url === 'https://vidmoly.net/embed-alivevm.html') {
      return new Response(
        `<script>sources:[{file:"https://cdn.vmbox.space/hls/test/master.m3u8"}]</script>`,
        { status: 200 }
      );
    }
    if (url === 'https://cdn.vmbox.space/hls/test/master.m3u8') {
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\nseg.m3u8', {
        status: 200,
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
      });
    }
    // Alive Sendvid
    if (url === 'https://sendvid.com/embed/alive777') {
      return new Response(`<script>var video_source = "https://videos2.sendvid.com/abc/alive777.mp4";</script>`, {
        status: 200,
      });
    }
    if (url === 'https://videos2.sendvid.com/abc/alive777.mp4') {
      return new Response(new Uint8Array([0, 0]), { status: 206, headers: { 'Content-Type': 'video/mp4' } });
    }
    // Dead OK.ru (HTTP 200 without data-options) vs alive OK.ru
    if (url === 'https://ok.ru/videoembed/dead111') {
      return new Response('<html><body>Автор данного видео не найден или заблокирован</body></html>', { status: 200 });
    }
    if (url === 'https://ok.ru/videoembed/alive222') {
      return new Response('<html><body><div data-options="{&quot;flashvars&quot;:{}}"></div></body></html>', {
        status: 200,
      });
    }
    // Cloudflare bot challenge on dood.so should be 'challenge', not 'dead'
    if (url === 'https://dood.so/e/cf123') {
      return new Response('<title>Just a moment...</title>', {
        status: 403,
        headers: { 'cf-mitigated': 'challenge' },
      });
    }
    // Dead Uqload CDN (.m3u8 returns 404)
    if (url === 'https://uqload.vc/embed-cdead.html') {
      return new Response(
        `<script>sources: ["https://strm5.uqload.vc/hls2/dead/master.m3u8"]</script>`,
        { status: 200 }
      );
    }
    if (url === 'https://strm5.uqload.vc/hls2/dead/master.m3u8') {
      return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/html' } });
    }

    // Full Anime4Up integration: dead ok.ru + dead vidmoly + dead uqload CDN -> falls through to MegaMax /e/ unwrapped to /iframe/
    if (url.startsWith('https://animee4up.com/?search_param=animes')) {
      return new Response(
        `<div class="anime-card-container">
          <div class="anime-card-title"><h3><a href="https://animee4up.com/anime/gintama/">Gintama</a></h3></div>
          <div class="anime-card-type">TV</div>
        </div>`,
        { status: 200 }
      );
    }
    if (url === 'https://animee4up.com/anime/gintama/') {
      return new Response(`<a href="https://animee4up.com/episode/gintama-ep-1/">الحلقة 1</a>`, { status: 200 });
    }
    if (url === 'https://animee4up.com/episode/gintama-ep-1/') {
      return new Response(
        `<script>const episodeId = 321;</script>
        <ul id="episode-servers">
          <li data-watch="${'1'.repeat(32)}"><bdi class="watch-server-name">MegaMax 2</bdi><span class="quality">MULTI</span></li>
          <li data-watch="${'2'.repeat(32)}"><bdi class="watch-server-name">Uqload</bdi><span class="quality">HD</span></li>
          <li data-watch="${'3'.repeat(32)}"><bdi class="watch-server-name">Vidmoly</bdi><span class="quality">HD</span></li>
          <li data-watch="${'4'.repeat(32)}"><bdi class="watch-server-name">OK.ru</bdi><span class="quality">FHD</span></li>
          <li data-watch="${'5'.repeat(32)}"><bdi class="watch-server-name">Sendvid</bdi><span class="quality">HD</span></li>
        </ul>`,
        { status: 200 }
      );
    }
    if (url === 'https://animee4up.com/episode/gintama-ep-1/?a4sl_media=1') {
      const b = String(init?.body || '');
      if (b.includes('1'.repeat(32))) return Response.json({ play: 'https://megamax.me/e/GintamaEp1' });
      if (b.includes('2'.repeat(32))) return Response.json({ play: 'https://uqload.vc/embed-cdead.html' });
      if (b.includes('3'.repeat(32))) return Response.json({ play: 'https://vidmoly.net/embed-dead404.html' });
      if (b.includes('4'.repeat(32))) return Response.json({ play: 'https://ok.ru/videoembed/dead111' });
      if (b.includes('5'.repeat(32))) return Response.json({ play: 'https://sendvid.com/embed/alive777' });
      return Response.json({ play: '' });
    }
    // /e/ would be encrypted, /iframe/ is unencrypted!
    if (url === 'https://megamax.me/iframe/GintamaEp1') {
      return new Response(`<script data-page="app" type="application/json">${megaMaxDirectPage}</script>`, {
        status: 200,
      });
    }
    if (url === 'https://lulustream.com/e/gintama720') {
      return new Response(`<script>file:"https://cdn.tnmr.org/hls2/gintama1.m3u8"</script>`, { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    assert.equal(await probeArabicMirrorHealth('https://ok.ru/videoembed/dead111'), 'dead');
    assert.equal(await probeArabicMirrorHealth('https://ok.ru/videoembed/alive222'), 'ok');
    assert.equal(await probeArabicMirrorHealth('https://dood.so/e/cf123'), 'challenge');

    const deadVm = await extractVidmolyHls('https://vidmoly.net/embed-dead404.html');
    assert.equal(deadVm.dead, true);

    const aliveVm = await extractVidmolyHls('https://vidmoly.net/embed-alivevm.html');
    assert.equal(aliveVm.dead, false);
    assert.equal(
      aliveVm.directUrl,
      '/api/media/proxy?url=https%3A%2F%2Fcdn.vmbox.space%2Fhls%2Ftest%2Fmaster.m3u8&ref=vidmoly&fmt=hls'
    );

    const aliveSv = await extractSendvidMp4('https://sendvid.com/embed/alive777');
    assert.equal(aliveSv.dead, false);
    assert.equal(
      aliveSv.directUrl,
      '/api/media/proxy?url=https%3A%2F%2Fvideos2.sendvid.com%2Fabc%2Falive777.mp4&ref=sendvid&fmt=mp4'
    );

    const res = await resolveArabicAnimeSources({
      title: 'Gintama',
      format: 'TV',
      episode: 1,
    });
    assert.equal(res.available, true);
    assert.equal(res.sources[0]?.id, 'megamax2_hls');
    assert.equal(res.sources[0]?.mediaType, 'video');
    assert.ok(res.sources.some((s) => s.id === 'sendvid' && s.mediaType === 'video'));
    // Dead Uqload CDN, Vidmoly 404, and OK.ru dead embeds must NOT appear in sources OR mirrors
    assert.ok(!res.sources.some((s) => ['uqload', 'vidmoly', 'ok'].includes(s.id || '')));
    assert.ok(!res.mirrors?.some((m) => ['uqload', 'vidmoly', 'ok'].includes(m.id)));
  } finally {
    globalThis.fetch = prevFetch;
    resetAnime4upMemoryCachesForTests();
  }
});

test('worker.ts relays /api/streams/direct, /api/arabic/sources, and blocked /api/media/proxy to https://diynosk.ai.studio, and buildSearchQueries strips The Movie suffix', async () => {
  const { buildSearchQueries } = await import('./witanimeProxy');
  assert.ok(buildSearchQueries(['Chainsaw Man The Movie']).includes('Chainsaw Man'));

  const { default: worker } = await import('../worker');
  const { resetAnime4upMemoryCachesForTests } = await import('./anime4upFallback');
  resetAnime4upMemoryCachesForTests();

  const prevFetch = globalThis.fetch;
  const hitUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    hitUrls.push(u);

    if (u.startsWith('https://diynosk.ai.studio/api/streams/direct')) {
      return Response.json({
        available: true,
        kind: 'Film',
        title: 'The Dark Knight',
        sources: [
          {
            id: 'vidrock:nova',
            provider: 'vidrock',
            providerLabel: 'VidRock',
            label: 'VidRock · nova (English)',
            url: 'https://cdn.example.com/dark-knight/master.m3u8',
            proxiedUrl: '/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fdark-knight%2Fmaster.m3u8&ref=vidrock&fmt=hls',
            mediaType: 'hls',
            quality: '1080p · Multi',
          },
        ],
        subtitles: [],
      });
    }

    if (u.startsWith('https://diynosk.ai.studio/api/arabic/sources')) {
      return Response.json({
        available: true,
        slug: 'a4u--koori-no-jouheki-2nd-season',
        episode: 11,
        watchUrl: 'https://animee4up.com/episode/koori-no-jouheki-11/',
        sources: [
          {
            id: 'megamax_hls',
            label: 'MegaMax Direct',
            url: '/api/media/proxy?url=https%3A%2F%2Fcdn.example.com%2Fep11.m3u8&ref=lulustream&fmt=hls',
            quality: 'FHD',
            mediaType: 'video',
            referrerPolicy: 'no-referrer',
          },
        ],
        mirrors: [],
        downloads: [],
        subtitleTracks: [],
      });
    }

    if (u.startsWith('https://diynosk.ai.studio/api/media/proxy')) {
      return new Response('#EXTM3U\n#EXTINF:6.0,\nhttps://cdn.example.com/seg1.ts\n', {
        status: 200,
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8' },
      });
    }

    if (u.startsWith('https://blocked-cdn.example.com/')) {
      return new Response('Forbidden', { status: 403 });
    }

    // Simulate Cloudflare Worker edge failures / empty upstream results for VidRock & Anime4Up
    return new Response('Forbidden', { status: 403 });
  }) as typeof fetch;

  const dummyEnv = {
    ASSETS: { fetch: async () => new Response('ok', { status: 200 }) },
    WITANIME_RELAY_URL: 'https://diynosk.ai.studio',
  };

  try {
    const directRes = await worker.fetch(
      new Request('https://diynosk.ds-yukas.workers.dev/api/streams/direct?kind=Film&tmdbId=155&title=The+Dark+Knight'),
      dummyEnv
    );
    assert.equal(directRes.status, 200);
    const directJson = (await directRes.json()) as { available: boolean; sources: Array<{ id: string }> };
    assert.equal(directJson.available, true);
    assert.equal(directJson.sources[0]?.id, 'vidrock:nova');
    assert.ok(hitUrls.some((u) => u.startsWith('https://diynosk.ai.studio/api/streams/direct')));

    const arabicRes = await worker.fetch(
      new Request('https://diynosk.ds-yukas.workers.dev/api/arabic/sources?title=The+Ramparts+of+Ice&kind=Anime&format=TV&episode=11'),
      dummyEnv
    );
    assert.equal(arabicRes.status, 200);
    const arabicJson = (await arabicRes.json()) as { available: boolean; slug: string };
    assert.equal(arabicJson.available, true);
    assert.equal(arabicJson.slug, 'a4u--koori-no-jouheki-2nd-season');
    assert.ok(hitUrls.some((u) => u.startsWith('https://diynosk.ai.studio/api/arabic/sources')));

    const proxyRes = await worker.fetch(
      new Request(
        'https://diynosk.ds-yukas.workers.dev/api/media/proxy?url=' +
          encodeURIComponent('https://blocked-cdn.example.com/master.m3u8') +
          '&fmt=hls'
      ),
      dummyEnv
    );
    assert.equal(proxyRes.status, 200);
    assert.match(await proxyRes.text(), /^#EXTM3U/);
    assert.ok(hitUrls.some((u) => u.startsWith('https://diynosk.ai.studio/api/media/proxy')));
  } finally {
    globalThis.fetch = prevFetch;
    resetAnime4upMemoryCachesForTests();
  }
});

test('Arabic Film & Series merges MySeed, Aflaam, and CimaClub, unwraps EarnVids HLS, and ranks 1080p > HD > 480p', async () => {
  const {
    parseAflaamEpisodesHtml,
    parseAflaamSearchHtml,
    parseAflaamWatchMp4Sources,
    parseCimaClubSearchHtml,
    parseCimaClubWatchScripts,
    pickBestAflaamCandidate,
    pickBestCimaClubCandidate,
    resetArabicFilmCachesForTests,
  } = await import('./arabicFilms');
  const {
    extractEarnVidsStreamWishHls,
    resetAnime4upMemoryCachesForTests,
    resolveArabicAnimeSources,
  } = await import('./anime4upFallback');

  // 1. Aflaam parsers & season selection
  const aflaamHtml = `
    <a href="https://aflaam.com/movie/101/inception-2010">7.8 WEB-DL Inception</a>
    <a href="https://aflaam.com/series/201/severance-season-1">الموسم الاول Severance</a>
    <a href="https://aflaam.com/series/202/severance-season-2">الموسم الثاني Severance 2</a>
  `;
  const aflaamEntries = parseAflaamSearchHtml(aflaamHtml);
  assert.equal(aflaamEntries.length, 3);
  assert.equal(pickBestAflaamCandidate(aflaamEntries, ['Inception'], 'Film', 1, '2010')?.url, 'https://aflaam.com/movie/101/inception-2010');
  assert.equal(pickBestAflaamCandidate(aflaamEntries, ['Severance'], 'Series', 2)?.url, 'https://aflaam.com/series/202/severance-season-2');

  const aflaamEps = parseAflaamEpisodesHtml(`
    <a href="https://aflaam.com/episode/5001/severance-s2-ep-10">الحلقة 10</a>
    <a href="https://aflaam.com/episode/5000/severance-s2-ep-9">الحلقة 9</a>
  `);
  assert.deepEqual(aflaamEps, [
    { episode: 9, url: 'https://aflaam.com/episode/5000/severance-s2-ep-9' },
    { episode: 10, url: 'https://aflaam.com/episode/5001/severance-s2-ep-10' },
  ]);

  const aflaamMp4s = parseAflaamWatchMp4Sources(`
    <video>
      <source src="https://af3.dl365s.com/film/1080.mp4" size="1080" />
      <source src="https://af3.dl365s.com/film/720.mp4" size="720" />
    </video>
  `);
  assert.deepEqual(aflaamMp4s, [
    { url: 'https://af3.dl365s.com/film/1080.mp4', qualityNum: '1080' },
    { url: 'https://af3.dl365s.com/film/720.mp4', qualityNum: '720' },
  ]);

  // 2. CimaClub parsers
  const cimaSearchHtml = `
    <a href="https://cimaaclub.net/film/inception-2010" title="فيلم Inception 2010 مترجم">Inception</a>
    <a href="https://cimaaclub.net/series/severance" title="مسلسل Severance مترجم">Severance</a>
    <a href="https://cimaaclub.net/series/severance-dub" title="مسلسل Severance مدبلج">Severance Dub</a>
  `;
  const cimaEntries = parseCimaClubSearchHtml(cimaSearchHtml);
  assert.equal(cimaEntries.length, 3);
  assert.equal(pickBestCimaClubCandidate(cimaEntries, ['Inception'], 'Film', 1, '2010')?.url, 'https://cimaaclub.net/film/inception-2010');
  assert.equal(pickBestCimaClubCandidate(cimaEntries, ['Severance'], 'Series', 2)?.url, 'https://cimaaclub.net/series/severance');

  const cimaWatchParsed = parseCimaClubWatchScripts(`
    <script>
      const watchResolveKey = "rKey99";
      const csrfToken = "csrf88";
      const servers = [{"name":"earnvids","resolve_token":"tok1","rank":1},{"name":"playmogo","resolve_token":"tok2","rank":2}];
    </script>
  `);
  assert.equal(cimaWatchParsed.watchResolveKey, 'rKey99');
  assert.equal(cimaWatchParsed.csrfToken, 'csrf88');
  assert.equal(cimaWatchParsed.servers.length, 2);

  // 3. Integrated resolution + EarnVids HLS unpacking + quality-first sorting
  const prevFetch = globalThis.fetch;
  resetArabicFilmCachesForTests();
  resetAnime4upMemoryCachesForTests();

  const packedEarnVids = `eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0 1={"2":"https://3.4/5/6.7"};',8,8,'var|links|hls4|cdn|fastvid|s|master|m3u8'.split('|')))`;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    // EarnVids direct test + merged test
    if (u === 'https://fastvid.net/e/abc123') {
      return new Response(`<script>${packedEarnVids}</script>`, { status: 200 });
    }
    if (u === 'https://cdn.fastvid/s/master.m3u8') {
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000\nindex.m3u8', {
        status: 200,
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
      });
    }

    // --- Scenario A: Inception (Film) present on MySeed (480p), Aflaam (1080p), and CimaClub (EarnVids + Playmogo) ---
    if (u.startsWith('https://myseed.sbs/find/')) {
      if (u.toLowerCase().includes('inception')) {
        return new Response(`<a title="فيلم Inception 2010 مترجم" href="https://myseed.sbs/inception-2010/">Inception</a>`, {
          status: 200,
        });
      }
      // Severance absent from MySeed to test Aflaam + CimaClub fallback
      return new Response('<div>No results</div>', { status: 200 });
    }
    if (u === 'https://myseed.sbs/inception-2010/watch/') {
      return new Response(
        `<div data-post="77"></div>
         <script>var csrf__token = "msCsrf";</script>
         <button data-quality="480"></button>
         <ul><li data-link="/vids.php?t=ms480" data-server="0" data-qu="480" data-direct-arabseed="1"></li></ul>`,
        { status: 200 }
      );
    }
    if (u === 'https://myseed.sbs/vids.php?t=ms480') {
      return new Response(`<iframe src="https://d.myseed.tv/gw?q=480"></iframe>`, { status: 200 });
    }
    if (u === 'https://d.myseed.tv/gw?q=480') {
      return new Response(`<video><source src="https://ms.cdn.makeup/inception480.mp4" /></video>`, { status: 200 });
    }
    if (u === 'https://ms.cdn.makeup/inception480.mp4') {
      return new Response(new Uint8Array([0, 0]), { status: 206, headers: { 'Content-Type': 'video/mp4' } });
    }

    // Aflaam endpoints
    if (u.startsWith('https://aflaam.com/search?q=')) {
      return new Response(aflaamHtml, { status: 200 });
    }
    if (u === 'https://aflaam.com/movie/101/inception-2010') {
      return new Response(`<a href="https://aflaam.com/watch/101/1/inception-watch">Watch</a>`, { status: 200 });
    }
    if (u === 'https://aflaam.com/watch/101/1/inception-watch') {
      return new Response(`<video><source src="https://af3.dl365s.com/film/1080.mp4" size="1080" /></video>`, {
        status: 200,
      });
    }
    if (u === 'https://af3.dl365s.com/film/1080.mp4') {
      return new Response(new Uint8Array([0, 0]), { status: 206, headers: { 'Content-Type': 'video/mp4' } });
    }
    if (u === 'https://aflaam.com/series/202/severance-season-2') {
      return new Response(`<a href="https://aflaam.com/episode/5001/severance-s2-ep-10">الحلقة 10</a>`, { status: 200 });
    }
    if (u === 'https://aflaam.com/episode/5001/severance-s2-ep-10') {
      return new Response(`<a href="https://aflaam.com/watch/5001/1/sev-s2-e10">Watch</a>`, { status: 200 });
    }
    if (u === 'https://aflaam.com/watch/5001/1/sev-s2-e10') {
      return new Response(`<video><source src="https://af3.dl365s.com/sev/720.mp4" size="720" /></video>`, {
        status: 200,
      });
    }
    if (u === 'https://af3.dl365s.com/sev/720.mp4') {
      return new Response(new Uint8Array([0, 0]), { status: 206, headers: { 'Content-Type': 'video/mp4' } });
    }

    // CimaClub endpoints
    if (u.startsWith('https://cimaaclub.net/search?s=')) {
      return new Response(cimaSearchHtml, { status: 200 });
    }
    if (u === 'https://cimaaclub.net/film/inception-2010') {
      return new Response(`<a href="https://cimaaclub.net/watch/film/inception-2010">Watch</a>`, { status: 200 });
    }
    if (u === 'https://cimaaclub.net/watch/film/inception-2010') {
      return new Response(
        `<script>
          const watchResolveKey = "ccKey";
          const csrfToken = "ccCsrf";
          const servers = [{"name":"earnvids","resolve_token":"tokEv","rank":1},{"name":"playmogo","resolve_token":"tokPm","rank":2}];
        </script>`,
        { status: 200, headers: { 'set-cookie': 'cc_sess=xyz; Path=/' } }
      );
    }
    if (u === 'https://cimaaclub.net/watch/resolve') {
      const b = String(init?.body || '');
      if (b.includes('tokEv')) return Response.json({ ok: true, url: 'https://cimaaclub.net/m/ev1' });
      if (b.includes('tokPm')) return Response.json({ ok: true, url: 'https://cimaaclub.net/m/pm1' });
      return Response.json({ ok: false });
    }
    if (u === 'https://cimaaclub.net/m/ev1') {
      return new Response('', { status: 302, headers: { Location: 'https://fastvid.net/e/abc123' } });
    }
    if (u === 'https://cimaaclub.net/m/pm1') {
      return new Response('', { status: 302, headers: { Location: 'https://playmogo.com/e/pm999' } });
    }
    if (u === 'https://playmogo.com/e/pm999') {
      return new Response('<html><body>dood player</body></html>', { status: 200 });
    }
    if (u === 'https://cimaaclub.net/series/severance') {
      return new Response(
        `<a href="https://cimaaclub.net/season/severance-s2">الموسم الثاني</a>`,
        { status: 200 }
      );
    }
    if (u === 'https://cimaaclub.net/season/severance-s2') {
      return new Response(
        `<a href="https://cimaaclub.net/episode/severance-s2-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-10">الحلقة 10</a>`,
        { status: 200 }
      );
    }
    if (u.startsWith('https://cimaaclub.net/episode/severance-s2-')) {
      return new Response(`<a href="https://cimaaclub.net/watch/series/sev-s2-e10">Watch</a>`, { status: 200 });
    }
    if (u === 'https://cimaaclub.net/watch/series/sev-s2-e10') {
      return new Response(
        `<script>
          const watchResolveKey = "ccKeyS";
          const csrfToken = "ccCsrfS";
          const servers = [{"name":"earnvids","resolve_token":"tokEv","rank":1}];
        </script>`,
        { status: 200 }
      );
    }

    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const ev = await extractEarnVidsStreamWishHls('https://fastvid.net/e/abc123');
    assert.equal(ev.dead, false);
    assert.equal(ev.mediaType, 'video');
    assert.equal(
      ev.directUrl,
      '/api/media/proxy?url=https%3A%2F%2Fcdn.fastvid%2Fs%2Fmaster.m3u8&fmt=hls'
    );

    const inceptionRes = await resolveArabicAnimeSources({
      title: 'Inception',
      kind: 'Film',
      year: '2010',
    });
    assert.equal(inceptionRes.available, true);
    assert.equal(inceptionRes.sources[0]?.label, 'Aflaam Direct · 1080p');
    assert.equal(inceptionRes.sources[1]?.label, 'CimaClub · EarnVids Direct');
    assert.equal(inceptionRes.sources[2]?.label, 'MySeed Direct · 480p');
    assert.ok(inceptionRes.mirrors?.some((m) => m.label === 'CimaClub · DoodStream'));

    const sevRes = await resolveArabicAnimeSources({
      title: 'Severance',
      kind: 'Series',
      season: 2,
      episode: 10,
    });
    assert.equal(sevRes.available, true);
    assert.ok(sevRes.slug.startsWith('aflaam--'));
    assert.equal(sevRes.sources[0]?.label, 'Aflaam Direct · 720p');
    assert.equal(sevRes.sources[1]?.label, 'CimaClub · EarnVids Direct');
  } finally {
    globalThis.fetch = prevFetch;
    resetArabicFilmCachesForTests();
    resetAnime4upMemoryCachesForTests();
  }
});

test('isForeignArabicSlug and sanitizeWitSlugCachePayload block all foreign Arabic prefixes and formatVttTimestamp handles rollover', async () => {
  const { isForeignArabicSlug, sanitizeWitSlugCachePayload } = await import('./witanimeCacheStore');
  const { formatVttTimestamp } = await import('./subtitleProxy');

  for (const slug of ['a4u--x', 'risto--x', 'myseed--x', 'aflaam--x', 'cimaclub--x']) {
    assert.equal(isForeignArabicSlug(slug), true, `Expected foreign Arabic slug rejected: ${slug}`);
    assert.equal(sanitizeWitSlugCachePayload('Some Title', slug, 'TV'), null);
  }
  assert.equal(isForeignArabicSlug('one-piece'), false);
  assert.equal(formatVttTimestamp(1.9999), '00:00:02.000');
  assert.equal(formatVttTimestamp(3599.9999), '01:00:00.000');
});

test('parseWitAnimeDownloads sanitizes HTTPS links across nested shapes and skips unsafe or 4shared entries', async () => {
  const { parseWitAnimeDownloads } = await import('./witanimeProxy');

  const downloads = parseWitAnimeDownloads({
    fhd: [
      { label: 'Mega', url: 'https://mega.nz/file/abc#123' },
      { label: '4shared', url: 'https://www.4shared.com/video/blocked' },
      { label: 'SelfLink', url: 'https://witanime.site/download/123' },
      { label: 'BadScheme', url: 'javascript:alert(1)' },
      { label: 'HttpOnly', url: 'http://example.com/file.mp4' },
    ],
    hd: [
      { name: 'Mp4upload', href: 'https://www.mp4upload.com/xyz.mp4' },
      { name: 'Duplicate Mega', url: 'https://mega.nz/file/abc#123' },
    ],
  });

  assert.equal(downloads.length, 2);
  assert.equal(downloads[0].label, 'Mega');
  assert.equal(downloads[0].quality, 'FHD');
  assert.equal(downloads[1].label, 'Mp4upload');
  assert.equal(downloads[1].quality, 'HD');
  assert.equal(downloads[1].mediaType, 'video');
});

test('extractMailRuStreams returns direct proxied MP4 qualities sorted highest first', async () => {
  const { extractMailRuStreams } = await import('./witanimeProxy');
  const prevFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u === 'https://my.mail.ru/+/video/meta/99887766') {
      return Response.json({
        videos: [
          { key: '360p', url: '//cdn30.my.mail.ru/v/99887766.mp4?sig=low' },
          { key: '1080p', url: '//cdn30.my.mail.ru/hv/99887766.mp4?sig=high' },
          { key: '720p', url: 'https://evil.example.com/steal.mp4' },
        ],
      });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    const streams = await extractMailRuStreams('https://my.mail.ru/video/embed/99887766');
    assert.equal(streams.length, 2);
    assert.equal(streams[0].quality, '1080p');
    assert.equal(streams[0].mediaType, 'video');
    assert.ok(streams[0].url.startsWith('/api/media/proxy?'));
    assert.ok(streams[0].url.includes('ref=mail'));
    assert.ok(streams[0].url.includes('fmt=mp4'));
    assert.equal(streams[1].quality, '360p');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('probeArabicMirrorHealth treats datacenter 403/522 and timeouts as challenge while keeping 404 and deleted pages dead', async () => {
  const { probeArabicMirrorHealth, resetAnime4upMemoryCachesForTests } = await import('./anime4upFallback');
  const prevFetch = globalThis.fetch;
  resetAnime4upMemoryCachesForTests();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u.includes('edge-403')) return new Response('Access denied', { status: 403 });
    if (u.includes('edge-522')) return new Response('Origin timeout', { status: 522 });
    if (u.includes('edge-throw')) throw new Error('network timeout');
    if (u.includes('real-404')) return new Response('Not found', { status: 404 });
    if (u.includes('real-deleted')) return new Response('<html>Video not found</html>', { status: 403 });
    return new Response('<html>player ok</html>', { status: 200 });
  }) as typeof fetch;

  try {
    assert.equal(await probeArabicMirrorHealth('https://host.example/edge-403'), 'challenge');
    assert.equal(await probeArabicMirrorHealth('https://host.example/edge-522'), 'challenge');
    assert.equal(await probeArabicMirrorHealth('https://host.example/edge-throw'), 'challenge');
    assert.equal(await probeArabicMirrorHealth('https://host.example/real-404'), 'dead');
    assert.equal(await probeArabicMirrorHealth('https://host.example/real-deleted'), 'dead');
  } finally {
    globalThis.fetch = prevFetch;
    resetAnime4upMemoryCachesForTests();
  }
});

test('Anime4up directWrappers preserve S1/S2 distinctly, parse episode 1 trailing slash, and reject blank listeamed JS challenges', async () => {
  const {
    extractAnime4upDirectStream,
    parseAnime4upEpisodesHtml,
    parseAnime4upServersFromEpisodeHtml,
    probeArabicMirrorHealth,
    resetAnime4upMemoryCachesForTests,
  } = await import('./anime4upFallback');

  const epHtml = `
    <a href="https://animee4up.com/episode/one-piece-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1/">الحلقة</a>
    <script>const episodeId = 7888;</script>
    <ul id="episode-servers">
      <li data-watch="${'1'.repeat(32)}"><bdi class="watch-server-name">anime4up1</bdi><span class="quality">متعدد الجودات</span></li>
      <li data-watch="${'2'.repeat(32)}"><bdi class="watch-server-name">anime4up2</bdi><span class="quality">FHD</span></li>
      <li data-watch="${'3'.repeat(32)}"><bdi class="watch-server-name">MegaMax</bdi><span class="quality">FHD</span></li>
    </ul>
  `;
  const parsedEps = parseAnime4upEpisodesHtml(epHtml);
  assert.equal(parsedEps.episodes[0]?.number, 1);

  const parsedSrv = parseAnime4upServersFromEpisodeHtml(epHtml);
  assert.equal(parsedSrv.directWrappers.length, 2);
  assert.equal(parsedSrv.directWrappers[0].id, 'a4u_s1');
  assert.equal(parsedSrv.directWrappers[0].label, 'Anime4up S1 Direct');
  assert.equal(parsedSrv.directWrappers[1].id, 'a4u_s2');
  assert.equal(parsedSrv.directWrappers[1].label, 'Anime4up S2 Direct');
  assert.equal(parsedSrv.servers.length, 1);
  assert.equal(parsedSrv.servers[0].id, 'megamax');

  const prevFetch = globalThis.fetch;
  resetAnime4upMemoryCachesForTests();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u.includes('listeamed.net')) {
      return new Response(
        `<html><head><title>Loading...</title></head><body><script type='text/javascript'>window.location.replace('https://listeamed.net/e/abc?ch=1&js=token');</script></body></html>`,
        { status: 200 }
      );
    }
    if (u.includes('wrapper.example')) {
      return new Response(
        `<script>let streamUrl = "https://cdn1.example/master.m3u8?token=ok"; const sub = {"file":"https://animee4up.com/vnx-subtitle/ep1.vtt"};</script>`,
        { status: 200 }
      );
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    assert.equal(await probeArabicMirrorHealth('https://listeamed.net/e/abc'), 'dead');
    const direct = await extractAnime4upDirectStream('https://wrapper.example/Anime4up-S1/mal/21/1/sub/');
    assert.ok(direct);
    assert.ok(direct.streamUrl.startsWith('/api/media/proxy?'));
    assert.ok(direct.streamUrl.includes('fmt=hls'));
    assert.equal(direct.subtitleTracks[0]?.url, 'https://animee4up.com/vnx-subtitle/ep1.vtt');
  } finally {
    globalThis.fetch = prevFetch;
    resetAnime4upMemoryCachesForTests();
  }
});


