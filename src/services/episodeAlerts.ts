import type { AiringScheduleEntry, ContinueProgressEntry, MediaItem } from '../types/media';
import { episodeWatchIdentity, type EpisodeWatchMap } from './storage';

const TMDB_API_KEY = 'ac1271906b48afb25efe70114396f54a';
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CHECKED_TITLES = 12;

export interface EpisodeAlert {
  alertKey: string;
  title: string;
  item: MediaItem;
  season: number;
  episode: number;
  episodeLabel: string;
  episodeTitle: string;
  recencyLabel: string;
  airTimestamp: number;
  listSource: 'watching' | 'later' | 'favorites';
}

interface CachedSeriesRelease {
  ts: number;
  status: string;
  season: number;
  episode: number;
  episodeTitle: string;
  airTimestamp: number;
}

interface CachedAnimeRelease {
  ts: number;
  status: string;
  releasedEp: number;
  airTimestamp: number;
}

const tmdbReleaseCache = new Map<string, CachedSeriesRelease>();
const anilistReleaseCache = new Map<string, CachedAnimeRelease>();

function buildEpisodeRank(season: number, episode: number): number {
  return Math.max(1, season) * 10000 + Math.max(1, episode);
}

function getUserWatchState(
  item: MediaItem,
  watchedMap: EpisodeWatchMap,
  continueProgress: Record<string, ContinueProgressEntry>
): { hasProgress: boolean; maxRank: number } {
  let hasProgress = false;
  let maxRank = 0;

  const progress = continueProgress[item.title];
  if (progress) {
    hasProgress = true;
    maxRank = Math.max(maxRank, buildEpisodeRank(Number(progress.season) || 1, Number(progress.episode) || 1));
  }

  const identity = episodeWatchIdentity(item);
  const entryMap = watchedMap[identity];
  if (entryMap && typeof entryMap === 'object') {
    for (const key of Object.keys(entryMap)) {
      const [sRaw, eRaw] = key.split(':');
      const s = Math.max(1, Number(sRaw) || 1);
      const e = Math.max(1, Number(eRaw) || 1);
      hasProgress = true;
      maxRank = Math.max(maxRank, buildEpisodeRank(s, e));
    }
  }

  return { hasProgress, maxRank };
}

function formatRecencyLabel(airTimestamp: number): string {
  if (!airTimestamp || !Number.isFinite(airTimestamp)) return 'Out now';
  const now = Date.now();
  const diffDays = Math.max(0, Math.floor((now - airTimestamp) / 86400000));
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays <= 14) return `${diffDays}d ago`;
  if (diffDays <= 30) return 'This month';
  return 'Out now';
}

function parseTmdbAirDateMs(dateStr: string): number {
  const clean = String(dateStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return 0;
  const ms = Date.parse(`${clean}T12:00:00Z`);
  return Number.isFinite(ms) ? ms : 0;
}

async function fetchUncachedTMDBReleases(apiIds: string[], signal?: AbortSignal): Promise<void> {
  const now = Date.now();
  const pending = apiIds.filter((id) => {
    const cached = tmdbReleaseCache.get(id);
    return !cached || now - cached.ts > CACHE_TTL_MS;
  });
  if (!pending.length) return;

  await Promise.allSettled(
    pending.map(async (id) => {
      const params = new URLSearchParams({ api_key: TMDB_API_KEY, language: 'en-US' });
      const res = await fetch(`https://api.themoviedb.org/3/tv/${encodeURIComponent(id)}?${params}`, { signal });
      if (!res.ok) return;
      const data = (await res.json()) as any;
      const last = data?.last_episode_to_air;
      const season = Number(last?.season_number) || 0;
      const episode = Number(last?.episode_number) || 0;
      const airTimestamp = parseTmdbAirDateMs(String(last?.air_date || ''));
      const todayEnd = new Date();
      todayEnd.setHours(23, 59, 59, 999);

      if (season > 0 && episode > 0 && airTimestamp > 0 && airTimestamp <= todayEnd.getTime()) {
        tmdbReleaseCache.set(id, {
          ts: Date.now(),
          status: String(data?.status || ''),
          season,
          episode,
          episodeTitle: String(last?.name || '').trim(),
          airTimestamp,
        });
      } else {
        tmdbReleaseCache.set(id, {
          ts: Date.now(),
          status: String(data?.status || ''),
          season: 0,
          episode: 0,
          episodeTitle: '',
          airTimestamp: 0,
        });
      }
    })
  );
}

async function fetchUncachedAniListReleases(anilistIds: string[], signal?: AbortSignal): Promise<void> {
  const now = Date.now();
  const pending = anilistIds.filter((id) => {
    const cached = anilistReleaseCache.get(id);
    return !cached || now - cached.ts > CACHE_TTL_MS;
  });
  if (!pending.length) return;

  const aliases = pending.map(
    (id, idx) =>
      `m${idx}: Media(id:${Number(id)},type:ANIME) { id status episodes nextAiringEpisode { episode airingAt } airingSchedule(notYetAired:false,perPage:1) { nodes { episode airingAt } } }`
  );
  const query = `query { ${aliases.join(' ')} }`;

  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query }),
    signal,
  });
  if (!res.ok) return;
  const payload = (await res.json()) as { data?: Record<string, any> };
  const data = payload?.data;
  if (!data) return;

  const nowSec = Math.floor(Date.now() / 1000);
  for (let idx = 0; idx < pending.length; idx++) {
    const id = pending[idx];
    const media = data[`m${idx}`];
    if (!media) continue;

    const total = Math.max(0, Number(media.episodes) || 0);
    const nextEp = Number(media.nextAiringEpisode?.episode) || 0;
    const latestAiredNode = Array.isArray(media.airingSchedule?.nodes) ? media.airingSchedule.nodes[0] : null;
    const nodeEp = Number(latestAiredNode?.episode) || 0;
    const nodeAtSec = Number(latestAiredNode?.airingAt) || 0;

    let releasedEp = 0;
    if (nextEp > 1) {
      releasedEp = nextEp - 1;
    } else if (nodeEp > 0 && (nodeAtSec === 0 || nodeAtSec <= nowSec)) {
      releasedEp = nodeEp;
    } else if (media.status === 'FINISHED' && total > 0) {
      releasedEp = total;
    }

    if (total > 0 && releasedEp > total) releasedEp = total;

    anilistReleaseCache.set(id, {
      ts: Date.now(),
      status: String(media.status || ''),
      releasedEp,
      airTimestamp: nodeAtSec > 0 && nodeAtSec <= nowSec ? nodeAtSec * 1000 : 0,
    });
  }
}

export async function computeListEpisodeAlerts(params: {
  continueEntries: ContinueProgressEntry[];
  watchingSet: Set<string>;
  laterSet: Set<string>;
  favoritesSet: Set<string>;
  libraryLookup: Map<string, MediaItem>;
  watchedMap: EpisodeWatchMap;
  continueProgress: Record<string, ContinueProgressEntry>;
  weeklySchedule: AiringScheduleEntry[];
  signal?: AbortSignal;
}): Promise<EpisodeAlert[]> {
  const {
    continueEntries,
    watchingSet,
    laterSet,
    favoritesSet,
    libraryLookup,
    watchedMap,
    continueProgress,
    weeklySchedule,
    signal,
  } = params;

  const candidates: { item: MediaItem; listSource: 'watching' | 'later' | 'favorites' }[] = [];
  const seenTitle = new Set<string>();

  const pushCandidate = (item: MediaItem | undefined, listSource: 'watching' | 'later' | 'favorites') => {
    if (!item || seenTitle.has(item.title)) return;
    if (item.kind !== 'Series' && item.kind !== 'Anime') return;
    if (item.kind === 'Anime' && item.format === 'MOVIE') return;
    seenTitle.add(item.title);
    candidates.push({ item, listSource });
  };

  for (const entry of continueEntries) {
    pushCandidate(
      libraryLookup.get(entry.title) || {
        ...entry,
        backdrop: entry.backdrop || '',
        genres: entry.genres || [],
      },
      'watching'
    );
  }
  for (const title of watchingSet) pushCandidate(libraryLookup.get(title), 'watching');
  for (const title of laterSet) pushCandidate(libraryLookup.get(title), 'later');
  for (const title of favoritesSet) pushCandidate(libraryLookup.get(title), 'favorites');

  const bounded = candidates.slice(0, MAX_CHECKED_TITLES);
  if (!bounded.length) return [];

  const tmdbIds = [
    ...new Set(
      bounded
        .filter((c) => c.item.kind === 'Series')
        .map((c) => String(c.item.apiId || c.item.id || '').trim())
        .filter((id) => /^\d+$/.test(id))
    ),
  ];

  const anilistIds = [
    ...new Set(
      bounded
        .filter((c) => c.item.kind === 'Anime')
        .map((c) => String(c.item.anilistId || (c.item.source === 'AniList' ? c.item.id : '') || '').trim())
        .filter((id) => /^\d+$/.test(id))
    ),
  ];

  await Promise.allSettled([
    fetchUncachedTMDBReleases(tmdbIds, signal),
    fetchUncachedAniListReleases(anilistIds, signal),
  ]);

  if (signal?.aborted) return [];

  // Index recently aired episodes from weeklySchedule so same-hour releases reflect immediately
  const nowMs = Date.now();
  const scheduleAiredByAniId = new Map<string, { ep: number; airingAt: number }>();
  for (const sched of weeklySchedule) {
    const aniId = String(sched.media.anilistId || sched.media.id || '').trim();
    if (!/^\d+$/.test(aniId) || sched.airingAt > nowMs) continue;
    const prev = scheduleAiredByAniId.get(aniId);
    if (!prev || sched.episode > prev.ep) {
      scheduleAiredByAniId.set(aniId, { ep: sched.episode, airingAt: sched.airingAt });
    }
  }

  const alerts: EpisodeAlert[] = [];

  for (const { item, listSource } of bounded) {
    const { hasProgress, maxRank } = getUserWatchState(item, watchedMap, continueProgress);

    let latestSeason = 1;
    let latestEp = 0;
    let episodeTitle = '';
    let airTimestamp = 0;
    let ongoing = false;

    if (item.kind === 'Series') {
      const apiId = String(item.apiId || item.id || '').trim();
      const cached = tmdbReleaseCache.get(apiId);
      if (!cached || cached.episode <= 0) continue;
      latestSeason = cached.season;
      latestEp = cached.episode;
      episodeTitle = cached.episodeTitle;
      airTimestamp = cached.airTimestamp;
      ongoing = /returning|production|planned/i.test(cached.status);
    } else {
      const aniId = String(item.anilistId || (item.source === 'AniList' ? item.id : '') || '').trim();
      const cached = anilistReleaseCache.get(aniId);
      const schedHit = scheduleAiredByAniId.get(aniId);
      latestEp = Math.max(cached?.releasedEp || 0, schedHit?.ep || 0);
      airTimestamp = Math.max(cached?.airTimestamp || 0, schedHit?.airingAt || 0);
      ongoing = cached?.status === 'RELEASING' || Boolean(schedHit);
    }

    if (latestEp <= 0) continue;

    const latestRank = buildEpisodeRank(latestSeason, latestEp);
    const ageDays = airTimestamp > 0 ? Math.floor((nowMs - airTimestamp) / 86400000) : null;
    const recentlyAired = ageDays !== null && ageDays >= 0 && ageDays <= 21;
    const brandNewDrop = ageDays !== null && ageDays >= 0 && ageDays <= 14;

    let shouldNotify = false;
    if (hasProgress) {
      if (latestRank > maxRank) {
        if (recentlyAired || ongoing || (listSource === 'watching' && latestRank === maxRank + 1)) {
          shouldNotify = true;
        }
      }
    } else if (brandNewDrop) {
      shouldNotify = true;
    }

    if (!shouldNotify) continue;

    const identity = episodeWatchIdentity(item);
    const alertKey = `${identity}:S${latestSeason}:E${latestEp}`;
    const episodeLabel =
      item.kind === 'Series'
        ? `S${String(latestSeason).padStart(2, '0')} · E${String(latestEp).padStart(2, '0')}`
        : `EP ${latestEp}`;

    alerts.push({
      alertKey,
      title: item.title,
      item,
      season: latestSeason,
      episode: latestEp,
      episodeLabel,
      episodeTitle,
      recencyLabel: formatRecencyLabel(airTimestamp),
      airTimestamp,
      listSource,
    });
  }

  alerts.sort((a, b) => {
    if (a.listSource === 'watching' && b.listSource !== 'watching') return -1;
    if (b.listSource === 'watching' && a.listSource !== 'watching') return 1;
    return b.airTimestamp - a.airTimestamp;
  });

  return alerts;
}
