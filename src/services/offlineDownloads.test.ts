import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDirectOrProxyCandidates,
  computeStorageBreakdown,
  estimateDownloadBytes,
  formatEtaCompact,
  formatSpeedCompact,
  pickHlsVariantByHeight,
  summarizeOfflineDownloads,
  unwrapProxiedMediaUrl,
  type HlsVariantChoice,
  type OfflineVideoRecord,
} from './offlineDownloads';

const sampleVariants: HlsVariantChoice[] = [
  { url: 'https://cdn.example/1080.m3u8', bandwidth: 5_000_000, height: 1080, label: '1080p' },
  { url: 'https://cdn.example/720.m3u8', bandwidth: 2_500_000, height: 720, label: '720p' },
  { url: 'https://cdn.example/480.m3u8', bandwidth: 1_100_000, height: 480, label: '480p' },
  { url: 'https://cdn.example/360.m3u8', bandwidth: 600_000, height: 360, label: '360p' },
];

test('pickHlsVariantByHeight matches exact requested height and falls back safely', () => {
  assert.equal(pickHlsVariantByHeight(sampleVariants, 360)?.height, 360);
  assert.equal(pickHlsVariantByHeight(sampleVariants, 480)?.height, 480);
  assert.equal(pickHlsVariantByHeight(sampleVariants, 720)?.height, 720);
  assert.equal(pickHlsVariantByHeight(sampleVariants, 1080)?.height, 1080);
  assert.equal(pickHlsVariantByHeight(sampleVariants, 900)?.height, 720);
  assert.equal(pickHlsVariantByHeight(sampleVariants, 240)?.height, 360);
  assert.equal(pickHlsVariantByHeight(sampleVariants, 0)?.height, 1080);
  assert.equal(pickHlsVariantByHeight([], 720), null);
});

test('estimateDownloadBytes calculates approximate byte size from bitrate and duration', () => {
  assert.equal(estimateDownloadBytes(0, 1200), 0);
  assert.equal(estimateDownloadBytes(2_000_000, 0), 0);
  // 2 Mbps for 60s = 15 MB
  assert.equal(estimateDownloadBytes(2_000_000, 60), 15_000_000);
});

test('formatSpeedCompact and formatEtaCompact format transfer speed and remaining time cleanly', () => {
  assert.equal(formatSpeedCompact(0), '0 KB/s');
  assert.equal(formatSpeedCompact(512 * 1024), '512 KB/s');
  assert.equal(formatSpeedCompact(2.5 * 1024 * 1024), '2.5 MB/s');

  assert.equal(formatEtaCompact(0, 500_000), null);
  assert.equal(formatEtaCompact(100_000, 0), null);
  assert.equal(formatEtaCompact(100_000, 50_000), 'a few sec');
  assert.equal(formatEtaCompact(450_000, 10_000), '45s');
  assert.equal(formatEtaCompact(900_000, 10_000), '1m 30s');
  assert.equal(formatEtaCompact(7_200_000, 2_000), '1h');
});

function makeRecord(overrides: Partial<OfflineVideoRecord>): OfflineVideoRecord {
  return {
    id: overrides.id || 'test::1:1',
    watchIdentity: 'test',
    title: 'Sample',
    kind: 'Film',
    season: 1,
    episode: 1,
    episodeLabel: 'Full film',
    poster: '',
    year: '2026',
    genres: [],
    quality: '1080p',
    streamFormat: 'hls',
    sourceLabel: 'Direct',
    status: 'completed',
    bytesDownloaded: 0,
    totalBytes: 0,
    progressPercent: 100,
    durationSeconds: 1200,
    createdAt: 1,
    ...overrides,
  };
}

test('summarizeOfflineDownloads and computeStorageBreakdown aggregate tasks and storage accurately', () => {
  const records: OfflineVideoRecord[] = [
    makeRecord({ id: 'film1', kind: 'Film', status: 'completed', bytesDownloaded: 400 }),
    makeRecord({ id: 'ser1', kind: 'Series', status: 'completed', bytesDownloaded: 300 }),
    makeRecord({ id: 'ani1', kind: 'Anime', status: 'completed', bytesDownloaded: 200 }),
    makeRecord({
      id: 'act1',
      kind: 'Anime',
      status: 'downloading',
      bytesDownloaded: 100,
      progressPercent: 40,
      speedBytesPerSec: 1_500_000,
    }),
    makeRecord({
      id: 'psd1',
      kind: 'Series',
      status: 'paused',
      bytesDownloaded: 50,
      progressPercent: 25,
    }),
    makeRecord({ id: 'fail1', kind: 'Film', status: 'failed', bytesDownloaded: 0, progressPercent: 0 }),
  ];

  const summary = summarizeOfflineDownloads(records);
  assert.equal(summary.total, 6);
  assert.equal(summary.activeCount, 1);
  assert.equal(summary.pausedCount, 1);
  assert.equal(summary.completedCount, 3);
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.totalSpeedBps, 1_500_000);
  assert.equal(summary.completedBytes, 900);
  assert.equal(summary.partialBytes, 150);
  assert.equal(summary.totalStoredBytes, 1050);
  assert.deepEqual(summary.byKindBytes, { Film: 400, Series: 300, Anime: 200 });
  assert.deepEqual(summary.byKindCount, { Film: 1, Series: 1, Anime: 1 });

  const breakdown = computeStorageBreakdown(summary, {
    usageBytes: 1250,
    quotaBytes: 2500,
    downloadsBytes: 900,
    partialDownloadsBytes: 150,
    otherAppBytes: 200,
  });

  assert.equal(breakdown.usedPercent, 50);
  assert.equal(breakdown.freeBytes, 1250);
  assert.deepEqual(
    breakdown.segments.map((s) => ({ key: s.key, bytes: s.bytes })),
    [
      { key: 'film', bytes: 400 },
      { key: 'series', bytes: 300 },
      { key: 'anime', bytes: 200 },
      { key: 'partial', bytes: 150 },
      { key: 'other', bytes: 200 },
    ]
  );
});

test('unwrapProxiedMediaUrl and buildDirectOrProxyCandidates build resilient fallback order', () => {
  const raw = 'https://cdn.example.com/hls/master.m3u8';
  const proxied = `/api/media/proxy?url=${encodeURIComponent(raw)}&ref=vidrock`;

  assert.equal(unwrapProxiedMediaUrl(proxied), raw);
  assert.equal(unwrapProxiedMediaUrl(raw), null);
  assert.equal(unwrapProxiedMediaUrl('/api/media/proxy?url=http%3A%2F%2Finsecure.test%2Fv.m3u8'), null);

  assert.deepEqual(buildDirectOrProxyCandidates(proxied), [proxied, raw]);
  assert.deepEqual(buildDirectOrProxyCandidates(raw), [raw, `/api/media/proxy?url=${encodeURIComponent(raw)}`]);
  assert.deepEqual(buildDirectOrProxyCandidates('/offline-media/v1/abc/index.m3u8'), [
    '/offline-media/v1/abc/index.m3u8',
  ]);
});
