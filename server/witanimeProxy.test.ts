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
