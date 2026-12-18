import test from 'node:test';
import assert from 'node:assert/strict';
import {
  expandArabicSearchQueries,
  parseAflaamWatchMp4Sources,
  pickBestAflaamCandidate,
  pickBestCimaClubCandidate,
  pickBestMySeedCandidate,
  resetArabicFilmCachesForTests,
} from './arabicFilms.ts';
import { canonicalA4uHost } from './anime4upFallback.ts';
import { pickBestWitAnimeCandidate } from './witanimeProxy.ts';

test('expandArabicSearchQueries adds normalized, colon-head, and sequel digit variants', () => {
  const queries = expandArabicSearchQueries([
    'Dune: Part Two (2024)',
    'John Wick: Chapter III The Movie',
  ]);
  assert.ok(queries.some((q) => /dune 2/i.test(q)));
  assert.ok(queries.some((q) => q.toLowerCase() === 'dune'));
  assert.ok(queries.some((q) => /john wick 3/i.test(q)));
});

test('pickBest*Candidate matches Roman/word sequels and rejects wrong sequel numbers', () => {
  resetArabicFilmCachesForTests();

  const mySeedEntries = [
    {
      slug: 'myseed--one',
      title: 'فيلم Dune 2021 مترجم',
      url: 'https://myseed.sbs/dune-2021/',
      isSeries: false,
      year: '2021',
      isDubbed: false,
    },
    {
      slug: 'myseed--two',
      title: 'فيلم Dune Part 2 2024 مترجم',
      url: 'https://myseed.sbs/dune-part-2-2024/',
      isSeries: false,
      year: '2024',
      isDubbed: false,
    },
  ];
  assert.equal(pickBestMySeedCandidate(mySeedEntries, ['Dune: Part Two'], 'Film', '2024')?.slug, 'myseed--two');

  const aflaamEntries = [
    {
      slug: 'aflaam--jw2',
      title: 'John Wick 2 2017',
      url: 'https://aflaam.com/movie/2/john-wick-2',
      isSeries: false,
      seasonHint: 0,
      year: '2017',
    },
    {
      slug: 'aflaam--jw4',
      title: 'John Wick 4 2023',
      url: 'https://aflaam.com/movie/4/john-wick-4',
      isSeries: false,
      seasonHint: 0,
      year: '2023',
    },
  ];
  assert.equal(pickBestAflaamCandidate(aflaamEntries, ['John Wick: Chapter IV'], 'Film', 1, '2023')?.slug, 'aflaam--jw4');

  const cimaEntries = [
    {
      slug: 'cimaclub--jw1',
      title: 'John Wick 2014',
      url: 'https://cimaaclub.net/film/john-wick-2014',
      itemType: 'film' as const,
      seasonHint: 0,
      episodeHint: 0,
      year: '2014',
      isDubbed: false,
    },
    {
      slug: 'cimaclub--jw2',
      title: 'John Wick 2 2017',
      url: 'https://cimaaclub.net/film/john-wick-2-2017',
      itemType: 'film' as const,
      seasonHint: 0,
      episodeHint: 0,
      year: '2017',
      isDubbed: false,
    },
  ];
  // Requesting John Wick 4 should NOT falsely match John Wick 2
  assert.equal(pickBestCimaClubCandidate(cimaEntries, ['John Wick 4'], 'Film', 1, ''), null);
  assert.equal(pickBestCimaClubCandidate(cimaEntries, ['John Wick II'], 'Film', 1, '2017')?.slug, 'cimaclub--jw2');
});

test('pickBest*Candidate hard-rejects wrong-year remakes, trailers, and mismatched series seasons', () => {
  assert.equal(
    pickBestMySeedCandidate(
      [
        {
          slug: 'myseed--old',
          title: 'فيلم Dune 1984 مترجم',
          url: 'https://myseed.sbs/dune-1984/',
          isSeries: false,
          year: '1984',
          isDubbed: false,
        },
        {
          slug: 'myseed--trailer',
          title: 'اعلان فيلم Dune 2021',
          url: 'https://myseed.sbs/dune-trailer/',
          isSeries: false,
          year: '2021',
          isDubbed: false,
        },
      ],
      ['Dune'],
      'Film',
      '2021'
    ),
    null
  );

  assert.equal(
    pickBestAflaamCandidate(
      [
        {
          slug: 'aflaam--s1',
          title: 'Severance Season 1 2022',
          url: 'https://aflaam.com/series/1/severance-season-1',
          isSeries: true,
          seasonHint: 1,
          year: '2022',
        },
      ],
      ['Severance'],
      'Series',
      2,
      '2022'
    ),
    null
  );

  assert.equal(
    pickBestCimaClubCandidate(
      [
        {
          slug: 'cimaclub--s1',
          title: 'The Last of Us الموسم الاول',
          url: 'https://cimaaclub.net/season/the-last-of-us-s1',
          itemType: 'season',
          seasonHint: 1,
          episodeHint: 0,
          year: '2023',
          isDubbed: false,
        },
      ],
      ['The Last of Us'],
      'Series',
      2,
      '2023'
    ),
    null
  );
});

test('pickBestWitAnimeCandidate blocks unrelated fallbacks, MOVIE/TV mix-ups, and wrong seasons', () => {
  const movieOnly = [
    {
      entry: {
        slug: 'chainsaw-man-movie',
        title: 'Chainsaw Man Movie',
        poster: '',
        rating: '',
        format: 'MOVIE',
        status: '',
        url: 'https://witanime.you/anime/chainsaw-man-movie/',
      },
      queryIndex: 0,
      rank: 0,
    },
  ];
  assert.equal(pickBestWitAnimeCandidate(movieOnly, ['Chainsaw Man'], 'TV'), '');

  const unrelatedRank2 = [
    {
      entry: {
        slug: 'completely-different-show',
        title: 'Completely Different Show',
        poster: '',
        rating: '',
        format: 'TV',
        status: '',
        url: 'https://witanime.you/anime/completely-different-show/',
      },
      queryIndex: 0,
      rank: 1,
    },
  ];
  assert.equal(pickBestWitAnimeCandidate(unrelatedRank2, ['Obscure Missing Anime'], 'TV'), '');

  const seasonTwoOnly = [
    {
      entry: {
        slug: 'frieren-2nd-season',
        title: 'Sousou no Frieren 2nd Season',
        poster: '',
        rating: '',
        format: 'TV',
        status: '',
        url: 'https://witanime.you/anime/frieren-2nd-season/',
      },
      queryIndex: 0,
      rank: 0,
    },
  ];
  assert.equal(pickBestWitAnimeCandidate(seasonTwoOnly, ['Sousou no Frieren'], 'TV'), '');
});

test('parseAflaamWatchMp4Sources handles protocol-relative URLs and infers quality from filenames', () => {
  const html = `
    <video>
      <source src="//cdn.aflaam.example/movies/sample_1080p.mp4?token=abc" type="video/mp4">
      <source src="https://cdn.aflaam.example/movies/sample_480p.mp4?token=def" size="480">
    </video>
  `;
  const parsed = parseAflaamWatchMp4Sources(html);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].url, 'https://cdn.aflaam.example/movies/sample_1080p.mp4?token=abc');
  assert.equal(parsed[0].qualityNum, '1080');
  assert.equal(parsed[1].qualityNum, '480');

  const rawFallback = `<script>var src = "https://cdn.aflaam.example/raw/movie-720p.mp4?sig=1";</script>`;
  const fallbackParsed = parseAflaamWatchMp4Sources(rawFallback);
  assert.equal(fallbackParsed.length, 1);
  assert.equal(fallbackParsed[0].qualityNum, '720');
});

test('canonicalA4uHost prioritizes direct-extractable hosts (LuluStream, StreamWish, MixDrop) above iframe-only hosts', () => {
  const lulu = canonicalA4uHost('LuluStream');
  const wish = canonicalA4uHost('VidHide');
  const mix = canonicalA4uHost('MixDrop');
  const dood = canonicalA4uHost('DoodStream');

  assert.equal(lulu.key, 'lulustream');
  assert.equal(wish.key, 'streamwish');
  assert.equal(mix.key, 'mixdrop');
  assert.ok(lulu.priority > dood.priority);
  assert.ok(wish.priority > dood.priority);
  assert.ok(mix.priority > dood.priority);
});
