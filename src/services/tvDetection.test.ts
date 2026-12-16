import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTvBrowser, type TvDetectionContext } from './tvDetection';

function makeContext(overrides: Partial<TvDetectionContext> = {}): TvDetectionContext {
  return {
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    innerWidth: 1920,
    innerHeight: 1080,
    screenWidth: 1920,
    screenHeight: 1080,
    devicePixelRatio: 1,
    maxTouchPoints: 0,
    hasFineMouse: true,
    hasNoPointer: false,
    pathname: '/',
    search: '',
    savedPref: 'auto',
    ...overrides,
  };
}

test('detects DIYNOSK Android TV WebView and Smart TV browsers even on scaled 960x540 viewports', () => {
  assert.equal(
    evaluateTvBrowser(
      makeContext({
        ua: 'Mozilla/5.0 (Linux; Android 11; Chromecast) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36 Android TV DIYNOSK-TV',
        innerWidth: 960,
        innerHeight: 540,
        maxTouchPoints: 0,
      })
    ),
    true
  );

  assert.equal(
    evaluateTvBrowser(
      makeContext({
        ua: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/94.0.4606.128 Safari/537.36',
        innerWidth: 960,
        innerHeight: 540,
      })
    ),
    true
  );
});

test('respects /tv route, saved preference, and keeps desktop/mobile browsers in standard view', () => {
  assert.equal(evaluateTvBrowser(makeContext({ pathname: '/tv' })), true);
  assert.equal(evaluateTvBrowser(makeContext({ pathname: '/tv', search: '?desktop=1' })), false);
  assert.equal(evaluateTvBrowser(makeContext({ savedPref: 'standard', ua: 'Android TV DIYNOSK-TV' })), false);
  assert.equal(evaluateTvBrowser(makeContext({ savedPref: 'tv' })), true);
  assert.equal(evaluateTvBrowser(makeContext()), false);
});
