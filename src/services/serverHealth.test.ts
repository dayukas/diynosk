import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLatency,
  clearServerHealth,
  formatLatencyLabel,
  formatServerSpeedBadge,
  getServerHealth,
  isServerMarkedDead,
  mirrorHealthKey,
  pickBestHealthyMirror,
  recordServerFailure,
  recordServerSuccess,
  resetServerHealthForTests,
  serverHealthKey,
} from './serverHealth';

test('classifies latency thresholds and formats readable speed badges', () => {
  resetServerHealthForTests();
  assert.equal(classifyLatency(450), 'fast');
  assert.equal(classifyLatency(1200), 'fast');
  assert.equal(classifyLatency(2200), 'ok');
  assert.equal(classifyLatency(4100), 'slow');

  assert.equal(formatLatencyLabel(780), '780ms');
  assert.equal(formatLatencyLabel(2450), '2.5s');

  const fastRec = recordServerSuccess(serverHealthKey('arabic'), 620, 1000);
  const fastBadge = formatServerSpeedBadge(fastRec);
  assert.equal(fastBadge?.label, 'Fast · 620ms');
  assert.equal(fastBadge?.dotClass, 'bg-emerald-400');

  const slowRec = recordServerSuccess(serverHealthKey('vidlink'), 4200, 1000);
  const slowBadge = formatServerSpeedBadge(slowRec);
  assert.equal(slowBadge?.label, 'Slow · 4.2s');
  assert.equal(slowBadge?.dotClass, 'bg-amber-400');
});

test('marks failing mirrors dead with escalating cooldown and expires after cooldown', () => {
  resetServerHealthForTests();
  const key = mirrorHealthKey('arabic', 'm1');
  const t0 = 1_000_000;

  const first = recordServerFailure(key, { now: t0 });
  assert.equal(first.status, 'dead');
  assert.equal(first.failCount, 1);
  assert.equal(isServerMarkedDead(key, t0 + 1000), true);
  assert.equal(formatServerSpeedBadge(getServerHealth(key, t0 + 1000))?.label, 'Dead');

  // First cooldown is 5 minutes
  assert.equal(isServerMarkedDead(key, t0 + 5 * 60 * 1000 + 1), false);

  // Repeat failure escalates to 10 minutes
  const second = recordServerFailure(key, { now: t0 + 2000 });
  assert.equal(second.failCount, 2);
  assert.equal(isServerMarkedDead(key, t0 + 2000 + 6 * 60 * 1000), true);
  assert.equal(isServerMarkedDead(key, t0 + 2000 + 10 * 60 * 1000 + 1), false);

  // Manual retry clears stale dead state immediately
  clearServerHealth(key);
  assert.equal(getServerHealth(key, t0 + 3000), null);
});

test('pickBestHealthyMirror skips dead mirrors and prefers fast/ready mirrors', () => {
  resetServerHealthForTests();
  const now = 5_000_000;
  const mirrors = [
    { id: 'm1', label: 'Primary', url: 'https://a.example/v.m3u8' },
    { id: 'm2', label: 'Backup Slow', url: 'https://b.example/v.m3u8' },
    { id: 'm3', label: 'Backup Fast', url: '' },
  ];

  recordServerFailure(mirrorHealthKey('witanime', 'm1'), { now });
  recordServerSuccess(mirrorHealthKey('witanime', 'm2'), 3900, now);
  recordServerSuccess(mirrorHealthKey('witanime', 'm3'), 500, now);

  const best = pickBestHealthyMirror(mirrors, 'witanime', [], now);
  assert.equal(best?.id, 'm3');

  // Excluding m3 falls back to healthy m2, skipping dead m1
  const next = pickBestHealthyMirror(mirrors, 'witanime', ['m3'], now);
  assert.equal(next?.id, 'm2');

  // When every mirror is dead, returns null so caller can fail over to next server
  recordServerFailure(mirrorHealthKey('witanime', 'm2'), { now });
  recordServerFailure(mirrorHealthKey('witanime', 'm3'), { now });
  assert.equal(pickBestHealthyMirror(mirrors, 'witanime', [], now), null);
});
