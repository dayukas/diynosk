import test from 'node:test';
import assert from 'node:assert/strict';
import { findActiveSkipSegment, type SkipSegment } from './skipSegments';
import { buildOfflineDownloadId, parseHlsPlaylistText } from './offlineDownloads';

test('findActiveSkipSegment prefers AniSkip intervals and falls back cleanly for TV/Anime without data', () => {
  const realSegments: SkipSegment[] = [
    { id: 'op1', type: 'op', label: 'Skip Intro', startTime: 62, endTime: 152, source: 'aniskip' },
    { id: 'ed1', type: 'ed', label: 'Skip Outro', startTime: 1290, endTime: 1380, source: 'aniskip' },
  ];

  assert.equal(findActiveSkipSegment(realSegments, 30, 1440, { isFilmMode: false, hasNextEpisode: true }), null);
  assert.equal(findActiveSkipSegment(realSegments, 80, 1440, { isFilmMode: false, hasNextEpisode: true })?.label, 'Skip Intro');
  assert.equal(findActiveSkipSegment(realSegments, 1300, 1440, { isFilmMode: false, hasNextEpisode: true })?.label, 'Skip Outro');

  // Smart fallback when no AniSkip data is available on non-film episode
  const smartIntro = findActiveSkipSegment([], 18, 1440, { isFilmMode: false, hasNextEpisode: true });
  assert.equal(smartIntro?.source, 'smart');
  assert.equal(smartIntro?.type, 'op');

  const smartOutro = findActiveSkipSegment([], 1370, 1440, { isFilmMode: false, hasNextEpisode: true });
  assert.equal(smartOutro?.source, 'smart');
  assert.equal(smartOutro?.type, 'ed');

  // No smart fallback on movies
  assert.equal(findActiveSkipSegment([], 20, 6000, { isFilmMode: true, hasNextEpisode: false }), null);
});

test('parseHlsPlaylistText extracts sorted master variants and resolved media segments', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480',
    '480p/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1920x1080',
    '1080p/index.m3u8',
  ].join('\n');

  const parsedMaster = parseHlsPlaylistText(master, 'https://cdn.example.com/anime/ep1/master.m3u8');
  assert.equal(parsedMaster.isMaster, true);
  assert.equal(parsedMaster.variants.length, 2);
  assert.equal(parsedMaster.variants[0].label, '1080p');
  assert.equal(parsedMaster.variants[0].url, 'https://cdn.example.com/anime/ep1/1080p/index.m3u8');

  const media = [
    '#EXTM3U',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXTINF:6.0,',
    'seg001.m4s',
    '#EXTINF:6.0,',
    'seg002.m4s',
  ].join('\n');

  const parsedMedia = parseHlsPlaylistText(media, 'https://cdn.example.com/anime/ep1/1080p/index.m3u8');
  assert.equal(parsedMedia.isMaster, false);
  assert.equal(parsedMedia.initSegmentUrl, 'https://cdn.example.com/anime/ep1/1080p/init.mp4');
  assert.equal(parsedMedia.segments.length, 2);
  assert.equal(parsedMedia.segments[1].url, 'https://cdn.example.com/anime/ep1/1080p/seg002.m4s');
  assert.equal(buildOfflineDownloadId('Anime:AniList:16498', 1, 5), 'Anime:AniList:16498::1:5');
});
