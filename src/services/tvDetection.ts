import type { TvModePreference } from './storage';

export interface TvDetectionContext {
  ua: string;
  innerWidth: number;
  innerHeight: number;
  screenWidth: number;
  screenHeight: number;
  devicePixelRatio: number;
  maxTouchPoints: number;
  hasFineMouse: boolean;
  hasNoPointer: boolean;
  pathname: string;
  search: string;
  savedPref: TvModePreference;
}

const TV_UA_RE =
  /(?:\b(?:DIYNOSK-TV|SmartTV|SMART-TV|Tizen|Web0S|webOS|NetCast|BRAVIA|Android TV|GoogleTV|Google TV|AFT[A-Z0-9]*|FireTV|Fire TV|CrKey|Roku|Xbox|PlayStation|PLAYSTATION|Nintendo|Viera|HbbTV|Hisense|VIDAA|TitanOS|Whale|Zeasn|Foxxum|PhilipsTV|Philips|NetTV|NetRange|SmartHub|MIBOX|MiBOX|SHIELD|TV Bro|BrowseHere|Odin|Zeus|VIZIO|AQUOS|AppleTV|Apple TV|Large Screen|TVSafari|Opera TV|DTV|SRAF|KAIOS)\b|Silk\/)/i;

export function evaluateTvBrowser(ctx: TvDetectionContext): boolean {
  const path = (ctx.pathname || '/').replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(ctx.search || '');
  const tvParam = (params.get('tv') || '').toLowerCase();

  // 1. Explicit URL flags always win
  if (tvParam === '0' || tvParam === 'false' || params.get('desktop') === '1') {
    return false;
  }
  if (path === '/tv' || tvParam === '1' || tvParam === 'true') {
    return true;
  }

  const isLandscape = ctx.innerWidth >= ctx.innerHeight;
  const minTvWidth = ctx.innerWidth >= 640;

  // 2. Respect explicit user choice saved on this browser
  if (ctx.savedPref === 'standard') {
    return false;
  }
  if (ctx.savedPref === 'tv') {
    return minTvWidth && isLandscape;
  }

  if (!minTvWidth || !isLandscape) return false;

  const ua = ctx.ua || '';
  const isExplicitTablet =
    /\b(iPad|Tablet|PlayBook|Kindle)\b/i.test(ua) ||
    (/Macintosh/i.test(ua) && ctx.maxTouchPoints > 1);
  if (isExplicitTablet) return false;

  // 3. Known Smart TV / Android TV / Fire TV / Console User-Agents
  // Checked before 1280px threshold because 1080p Smart TVs often render at 960x540 CSS px.
  if (TV_UA_RE.test(ua)) {
    const looksLikePhoneWithSilk =
      /\bMobile\b/i.test(ua) &&
      ctx.maxTouchPoints > 0 &&
      !/\b(DIYNOSK-TV|AFT|BRAVIA|Tizen|webOS|Web0S|SmartTV|SMART-TV|Android TV|GoogleTV|Xbox|PlayStation)\b/i.test(
        ua
      );
    if (!looksLikePhoneWithSilk) {
      return true;
    }
  }

  // 4. Generic Android without "Mobile" and without touch screen (typical Android TV / TV Box browsers)
  const physicalWidth = Math.max(
    ctx.screenWidth * Math.max(1, ctx.devicePixelRatio || 1),
    ctx.innerWidth * Math.max(1, ctx.devicePixelRatio || 1)
  );
  if (/\bAndroid\b/i.test(ua) && !/\bMobile\b/i.test(ua) && ctx.maxTouchPoints === 0 && physicalWidth >= 1200) {
    return true;
  }

  // 5. Fallback hardware check: large non-touch landscape display with no fine mouse cursor
  if (ctx.innerWidth >= 960 && ctx.maxTouchPoints === 0 && (!ctx.hasFineMouse || ctx.hasNoPointer)) {
    return true;
  }

  return false;
}

export function detectTvBrowser(savedPref: TvModePreference): boolean {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const hasFineMouse =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(any-hover: hover) and (any-pointer: fine)').matches
      : true;
  const hasNoPointer =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: none)').matches || window.matchMedia('(any-pointer: none)').matches
      : false;

  return evaluateTvBrowser({
    ua,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    screenWidth: window.screen?.width || window.innerWidth,
    screenHeight: window.screen?.height || window.innerHeight,
    devicePixelRatio: window.devicePixelRatio || 1,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    hasFineMouse,
    hasNoPointer,
    pathname: window.location.pathname,
    search: window.location.search,
    savedPref,
  });
}
