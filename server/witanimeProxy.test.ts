import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSearchQueries, pickBestWitAnimeCandidate, type WitAnimeCatalogEntry } from './witanimeProxy';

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

test('pickBestWitAnimeCandidate avoids selecting OVA/Movie when TV series is requested', () => {
  const candidates = [
    { entry: entry('some-anime-ova', 'Some Anime OVA', 'OVA'), queryIndex: 0, rank: 0 },
    { entry: entry('some-anime-movie', 'Some Anime Movie', 'MOVIE'), queryIndex: 0, rank: 1 },
  ];
  assert.equal(
    pickBestWitAnimeCandidate(candidates, ['Unrelated Title'], 'TV'),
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
