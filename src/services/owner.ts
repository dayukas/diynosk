import type { PlayerSourceId, SiteConfigSettings, VisitorDeviceType } from '../types/media';
import { detectTvBrowser } from './tvDetection';
import { loadTvModePreference } from './storage';

export const OWNER_EMAILS: readonly string[] = [
  'fykemy7685@gmail.com',
  'yukasyanas@gmail.com',
];

export const WAIFU_HELPER_EMAILS: readonly string[] = [
  'mohssineazerty174@gmail.com',
];

const SITE_CONFIG_CACHE_KEY = 'diynosk-site-config-cache-v4';
const SITE_CONFIG_CACHE_TTL_MS = 5 * 60 * 1000;
export const WITANIME_DEFAULT_ENABLED_CUTOFF_MS = Date.UTC(2026, 11, 17, 20, 15, 0);
export const WITANIME_DEFAULT_HIDDEN_CUTOFF_MS = WITANIME_DEFAULT_ENABLED_CUTOFF_MS;

export const ALL_PLAYER_SERVERS: ReadonlyArray<{
  id: PlayerSourceId;
  label: string;
  scope: 'all' | 'film_series' | 'anime';
}> = [
  { id: 'witanime', label: 'WitAnime', scope: 'anime' },
  { id: 'arabic', label: 'Arabic', scope: 'all' },
  { id: 'vidy', label: 'Vidy', scope: 'all' },
  { id: 'vidrift', label: 'VidRift', scope: 'all' },
  { id: 'direct', label: 'Direct HD', scope: 'all' },
  { id: 'vidlink', label: 'VidLink', scope: 'all' },
  { id: 'vidsrcsu', label: 'VidSrc.su', scope: 'all' },
  { id: 'vidcore', label: 'VidCore', scope: 'all' },
  { id: 'cinesrc', label: 'CineSrc', scope: 'all' },
  { id: 'vidfast', label: 'VidFast', scope: 'film_series' },
  { id: 'vidnest', label: 'VidNest', scope: 'all' },
  { id: 'vidcloud', label: 'VidCloud', scope: 'anime' },
  { id: 'animepahe', label: 'AnimePahe', scope: 'anime' },
  { id: 'vidrock', label: 'VidRock', scope: 'film_series' },
  { id: 'twoembed', label: '2Embed', scope: 'film_series' },
  { id: 'vidsrc', label: 'VidSrc', scope: 'all' },
  { id: 'vidzee', label: 'VidZee', scope: 'film_series' },
  { id: 'vidprime', label: 'VidPrime', scope: 'film_series' },
  { id: 'animeembed', label: 'AnimeEmbed', scope: 'anime' },
  { id: 'megavid', label: 'MegaVid', scope: 'anime' },
];

const VALID_SERVER_IDS = new Set<string>(ALL_PLAYER_SERVERS.map((s) => s.id));

export const DEFAULT_SITE_CONFIG: SiteConfigSettings = {
  configId: 'settings',
  announcementEnabled: false,
  announcementText: '',
  announcementTone: 'highlight',
  maintenanceNotice: '',
  defaultFilmServer: 'vidy',
  defaultAnimeServer: 'witanime',
  disabledServers: [],
  allowExplicitAnime: true,
  enableEpisodeAlerts: true,
  enableTvMode: true,
  updatedBy: '',
  updatedAtMs: 0,
};

export function isOwnerEmail(email?: string | null): boolean {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return false;
  return OWNER_EMAILS.includes(normalized);
}

export function isWaifuHelperEmail(email?: string | null): boolean {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return false;
  return WAIFU_HELPER_EMAILS.includes(normalized);
}

export function isOwnerUser(
  user?: { email?: string | null; emailVerified?: boolean | null } | null
): boolean {
  if (!user || user.emailVerified !== true) return false;
  return isOwnerEmail(user.email);
}

export function isWaifuHelperUser(
  user?: { email?: string | null; emailVerified?: boolean | null } | null
): boolean {
  if (!user || user.emailVerified !== true) return false;
  return isWaifuHelperEmail(user.email);
}

export function hasDashboardAccess(
  user?: { email?: string | null; emailVerified?: boolean | null } | null
): boolean {
  return isOwnerUser(user) || isWaifuHelperUser(user);
}

export interface DashboardBrandingMeta {
  isWaifuHelper: boolean;
  navLabel: string;
  badgeLabel: string;
  studioTitle: string;
  routePath: '/owner' | '/waifu-hub';
  documentTitle: string;
}

export function getDashboardMeta(
  user?: { email?: string | null; emailVerified?: boolean | null } | null
): DashboardBrandingMeta {
  if (isWaifuHelperUser(user) && !isOwnerUser(user)) {
    return {
      isWaifuHelper: true,
      navLabel: 'Waifu Hub',
      badgeLabel: 'Waifu Hub',
      studioTitle: 'DIYNOSK Waifu Hub',
      routePath: '/waifu-hub',
      documentTitle: 'Waifu Hub · DIYNOSK',
    };
  }
  return {
    isWaifuHelper: false,
    navLabel: 'Owner',
    badgeLabel: 'Owner Only',
    studioTitle: 'DIYNOSK Owner Studio',
    routePath: '/owner',
    documentTitle: 'Owner Studio · DIYNOSK',
  };
}

export function sanitizeSiteConfig(raw?: Partial<SiteConfigSettings> | null): SiteConfigSettings {
  const tone = raw?.announcementTone;
  const announcementTone: SiteConfigSettings['announcementTone'] =
    tone === 'info' || tone === 'alert' || tone === 'highlight' ? tone : 'highlight';

  const defaultFilmServer = VALID_SERVER_IDS.has(String(raw?.defaultFilmServer || ''))
    ? (raw!.defaultFilmServer as PlayerSourceId)
    : DEFAULT_SITE_CONFIG.defaultFilmServer;

  const defaultAnimeServer = VALID_SERVER_IDS.has(String(raw?.defaultAnimeServer || ''))
    ? (raw!.defaultAnimeServer as PlayerSourceId)
    : DEFAULT_SITE_CONFIG.defaultAnimeServer;

  const updatedAtMs = Number(raw?.updatedAtMs) || 0;
  const disabledServers: PlayerSourceId[] = [];
  const seen = new Set<string>();
  const migrateLegacyWitAnimeDefault = updatedAtMs < WITANIME_DEFAULT_ENABLED_CUTOFF_MS;
  for (const s of Array.isArray(raw?.disabledServers) ? raw!.disabledServers : []) {
    const id = String(s || '');
    if (migrateLegacyWitAnimeDefault && id === 'witanime') continue;
    if (VALID_SERVER_IDS.has(id) && !seen.has(id) && disabledServers.length < 30) {
      seen.add(id);
      disabledServers.push(id as PlayerSourceId);
    }
  }

  const migratedDefaultAnimeServer: PlayerSourceId =
    migrateLegacyWitAnimeDefault && defaultAnimeServer === 'arabic'
      ? 'witanime'
      : defaultAnimeServer;

  const effectiveDefaultFilmServer: PlayerSourceId = seen.has(defaultFilmServer)
    ? ALL_PLAYER_SERVERS.find(
        (s) => s.id !== 'witanime' && (s.scope === 'all' || s.scope === 'film_series') && !seen.has(s.id)
      )?.id || defaultFilmServer
    : defaultFilmServer;

  const effectiveDefaultAnimeServer: PlayerSourceId = seen.has(migratedDefaultAnimeServer)
    ? ALL_PLAYER_SERVERS.find(
        (s) => (s.scope === 'all' || s.scope === 'anime') && !seen.has(s.id)
      )?.id || (seen.has('witanime') ? 'arabic' : migratedDefaultAnimeServer)
    : migratedDefaultAnimeServer;

  return {
    configId: 'settings',
    announcementEnabled: Boolean(raw?.announcementEnabled),
    announcementText: String(raw?.announcementText || '').trim().slice(0, 240),
    announcementTone,
    maintenanceNotice: String(raw?.maintenanceNotice || '').trim().slice(0, 240),
    defaultFilmServer: effectiveDefaultFilmServer,
    defaultAnimeServer: effectiveDefaultAnimeServer,
    disabledServers,
    allowExplicitAnime: raw?.allowExplicitAnime !== false,
    enableEpisodeAlerts: raw?.enableEpisodeAlerts !== false,
    enableTvMode: raw?.enableTvMode !== false,
    updatedBy: String(raw?.updatedBy || '').trim().slice(0, 120),
    updatedAtMs,
  };
}

export function loadCachedSiteConfig(): SiteConfigSettings | null {
  try {
    const raw = sessionStorage.getItem(SITE_CONFIG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { cachedAt: number; data: SiteConfigSettings };
    if (!parsed || Date.now() - Number(parsed.cachedAt || 0) > SITE_CONFIG_CACHE_TTL_MS) {
      return null;
    }
    return sanitizeSiteConfig(parsed.data);
  } catch {
    return null;
  }
}

export function saveCachedSiteConfig(config: SiteConfigSettings): void {
  try {
    sessionStorage.setItem(
      SITE_CONFIG_CACHE_KEY,
      JSON.stringify({ cachedAt: Date.now(), data: sanitizeSiteConfig(config) })
    );
  } catch {
    // ignore storage failures
  }
}

export function detectVisitorDeviceType(): VisitorDeviceType {
  if (typeof window === 'undefined') return 'desktop';
  if (detectTvBrowser(loadTvModePreference())) return 'tv';
  const width = window.innerWidth || 1024;
  if (width < 640) return 'mobile';
  if (width < 1024) return 'tablet';
  return 'desktop';
}

export function normalizeWitCacheKeyPart(raw: string): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function buildWitAnimeCacheDocId(
  kind: 'slug' | 'title',
  rawKey: string,
  episode: number,
  track: 'sub' | 'dub'
): string {
  const rawLower = String(rawKey || '').trim().toLowerCase();
  if (!rawLower || /^(?:a4u|risto|myseed|aflaam|cimaclub)--/.test(rawLower)) return '';
  const part = normalizeWitCacheKeyPart(rawLower);
  if (!part || /^(?:a4u|risto|myseed|aflaam|cimaclub)-/.test(part)) return '';
  const safeEp = Math.max(1, Math.min(5000, Math.floor(Number(episode) || 1)));
  const safeTrack = track === 'dub' ? 'dub' : 'sub';
  const prefix = kind === 'slug' ? 's' : 't';
  const id = `${prefix}_${part}__e${safeEp}__${safeTrack}`;
  return id.length <= 128 && /^(s|t)_[a-z0-9-]+__e\d+__(sub|dub)$/.test(id) ? id : '';
}
