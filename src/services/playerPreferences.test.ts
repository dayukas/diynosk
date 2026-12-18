import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PLAYER_PREFS,
  normalizePlayerPrefs,
  shouldAutoSkipSegmentType,
} from './playerPreferences';

test('normalizePlayerPrefs fills defaults for missing or invalid payloads', () => {
  assert.deepEqual(normalizePlayerPrefs(null), DEFAULT_PLAYER_PREFS);
  assert.deepEqual(normalizePlayerPrefs('bad'), DEFAULT_PLAYER_PREFS);
  assert.deepEqual(
    normalizePlayerPrefs({ autoSkipIntro: true, autoNextEnabled: 'yes' }),
    {
      autoSkipIntro: true,
      autoSkipRecap: false,
      autoSkipOutro: false,
      autoNextEnabled: true,
    }
  );
});

test('shouldAutoSkipSegmentType maps skip segment types accurately', () => {
  const allOff = { ...DEFAULT_PLAYER_PREFS };
  assert.equal(shouldAutoSkipSegmentType('op', allOff), false);
  assert.equal(shouldAutoSkipSegmentType('mixed-op', allOff), false);
  assert.equal(shouldAutoSkipSegmentType('recap', allOff), false);
  assert.equal(shouldAutoSkipSegmentType('ed', allOff), false);
  assert.equal(shouldAutoSkipSegmentType('mixed-ed', allOff), false);

  const introOnly = { ...allOff, autoSkipIntro: true };
  assert.equal(shouldAutoSkipSegmentType('op', introOnly), true);
  assert.equal(shouldAutoSkipSegmentType('mixed-op', introOnly), true);
  assert.equal(shouldAutoSkipSegmentType('recap', introOnly), false);
  assert.equal(shouldAutoSkipSegmentType('ed', introOnly), false);

  const recapAndOutro = { ...allOff, autoSkipRecap: true, autoSkipOutro: true };
  assert.equal(shouldAutoSkipSegmentType('op', recapAndOutro), false);
  assert.equal(shouldAutoSkipSegmentType('recap', recapAndOutro), true);
  assert.equal(shouldAutoSkipSegmentType('ed', recapAndOutro), true);
  assert.equal(shouldAutoSkipSegmentType('mixed-ed', recapAndOutro), true);
});
