import type { SkipSegmentType } from './skipSegments';

export interface PlayerPreferences {
  autoSkipIntro: boolean;
  autoSkipRecap: boolean;
  autoSkipOutro: boolean;
  autoNextEnabled: boolean;
}

export const DEFAULT_PLAYER_PREFS: Readonly<PlayerPreferences> = {
  autoSkipIntro: false,
  autoSkipRecap: false,
  autoSkipOutro: false,
  autoNextEnabled: true,
};

export const PLAYER_PREFS_STORAGE_KEY = 'diynosk-player-prefs-v1';

export function normalizePlayerPrefs(raw: unknown): PlayerPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PLAYER_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    autoSkipIntro: typeof obj.autoSkipIntro === 'boolean' ? obj.autoSkipIntro : DEFAULT_PLAYER_PREFS.autoSkipIntro,
    autoSkipRecap: typeof obj.autoSkipRecap === 'boolean' ? obj.autoSkipRecap : DEFAULT_PLAYER_PREFS.autoSkipRecap,
    autoSkipOutro: typeof obj.autoSkipOutro === 'boolean' ? obj.autoSkipOutro : DEFAULT_PLAYER_PREFS.autoSkipOutro,
    autoNextEnabled: typeof obj.autoNextEnabled === 'boolean' ? obj.autoNextEnabled : DEFAULT_PLAYER_PREFS.autoNextEnabled,
  };
}

export function loadPlayerPrefs(): PlayerPreferences {
  try {
    const raw = localStorage.getItem(PLAYER_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PLAYER_PREFS };
    return normalizePlayerPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PLAYER_PREFS };
  }
}

export function savePlayerPrefs(prefs: PlayerPreferences): void {
  try {
    localStorage.setItem(PLAYER_PREFS_STORAGE_KEY, JSON.stringify(normalizePlayerPrefs(prefs)));
  } catch {
    // ignore storage errors
  }
}

export function shouldAutoSkipSegmentType(
  type: SkipSegmentType,
  prefs: PlayerPreferences
): boolean {
  if (type === 'recap') return prefs.autoSkipRecap;
  if (type === 'ed' || type === 'mixed-ed') return prefs.autoSkipOutro;
  if (type === 'op' || type === 'mixed-op') return prefs.autoSkipIntro;
  return false;
}
