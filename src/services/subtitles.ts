import type { CurrentPlayerTitle } from '../types/media';

const TMDB_API_KEY = 'ac1271906b48afb25efe70114396f54a';

export interface ExternalSubtitleTrack {
  id: string;
  label: string;
  releaseName: string;
  url: string;
  lang: 'ar';
  source: 'OpenSubtitles' | 'OpenSubtitles REST' | 'SubDL' | 'Wyzie' | 'WitAnime' | 'Direct HD' | 'Local file';
  qualityScore?: number;
  isAi?: boolean;
  matchPercent?: number;
  coveredSeconds?: number;
}

export interface SubtitleFetchBundle {
  tracks: ExternalSubtitleTrack[];
  runtimeSeconds: number;
}

export interface SubtitleMatchStats {
  matchPercent: number;
  coveredSeconds: number;
  expectedSeconds: number;
  arabicRatio: number;
}

export interface SubtitleCue {
  start: number; // seconds
  end: number;   // seconds
  text: string;
  isSign?: boolean;
}

interface ResolvedImdbTarget {
  imdbId: string;
  tmdbId?: string;
  season: number;
  episode: number;
  isMovie: boolean;
  runtimeSeconds: number;
}

const imdbCache = new Map<string, ResolvedImdbTarget | null>();
const trackListCache = new Map<string, SubtitleFetchBundle>();
const parsedCueCache = new Map<string, SubtitleCue[]>();

const MAX_IMDB_CACHE_ENTRIES = 200;
const MAX_TRACK_LIST_CACHE_ENTRIES = 120;
const MAX_PARSED_CUE_CACHE_ENTRIES = 40;
const MAX_MAPPING_CACHE_ENTRIES = 200;

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

async function fetchJSON<T = any>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function resolveImdbViaTmdbSearch(
  titleText: string,
  preferMovie: boolean,
  season: number,
  episode: number,
  signal?: AbortSignal
): Promise<ResolvedImdbTarget | null> {
  const cleanTitle = String(titleText || '').trim();
  if (!cleanTitle) return null;
  try {
    const search = await fetchJSON<{ results?: any[] }>(
      `https://api.themoviedb.org/3/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(cleanTitle)}&include_adult=false&language=en-US`,
      signal
    );
    const candidates = (search?.results || []).filter((r) => r?.media_type === 'movie' || r?.media_type === 'tv');
    const chosen =
      candidates.find((r) => (preferMovie ? r.media_type === 'movie' : r.media_type === 'tv')) || candidates[0];
    if (!chosen?.id) return null;
    const isMovie = chosen.media_type === 'movie';
    const tmdbId = String(chosen.id);
    const details = await fetchJSON<any>(
      `https://api.themoviedb.org/3/${isMovie ? 'movie' : 'tv'}/${encodeURIComponent(tmdbId)}?api_key=${TMDB_API_KEY}&append_to_response=external_ids`,
      signal
    );
    const imdbId = String(details?.external_ids?.imdb_id || '').trim();
    if (!/^tt\d+$/.test(imdbId)) return null;
    const runtimeMin = isMovie
      ? Number(details?.runtime) || 105
      : Number(details?.episode_run_time?.[0]) || Number(details?.last_episode_to_air?.runtime) || 24;
    return {
      imdbId,
      tmdbId,
      season,
      episode,
      isMovie,
      runtimeSeconds: Math.max(60, Math.round(runtimeMin * 60)),
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return null;
  }
}

async function resolveImdbTarget(
  title: CurrentPlayerTitle,
  signal?: AbortSignal
): Promise<ResolvedImdbTarget | null> {
  const ep = Math.max(1, Number(title.episode) || 1);
  const season = Math.max(1, Number(title.season) || 1);
  const cacheKey = [
    title.kind,
    title.apiId,
    title.anilistId,
    title.format,
    season,
    ep,
  ].join(':');
  if (imdbCache.has(cacheKey)) return imdbCache.get(cacheKey) ?? null;

  try {
    if (title.kind === 'Film') {
      const apiId = String(title.apiId || '').trim();
      if (!/^\d+$/.test(apiId)) {
        setBoundedMapEntry(imdbCache, cacheKey, null, MAX_IMDB_CACHE_ENTRIES);
        return null;
      }
      const data = await fetchJSON<any>(
        `https://api.themoviedb.org/3/movie/${encodeURIComponent(apiId)}?api_key=${TMDB_API_KEY}&append_to_response=external_ids`,
        signal
      );
      const imdbId = String(data?.external_ids?.imdb_id || '').trim();
      if (!/^tt\d+$/.test(imdbId)) {
        setBoundedMapEntry(imdbCache, cacheKey, null, MAX_IMDB_CACHE_ENTRIES);
        return null;
      }
      const runtimeMin = Number(data?.runtime) || 105;
      const resolved: ResolvedImdbTarget = {
        imdbId,
        tmdbId: apiId,
        season,
        episode: ep,
        isMovie: true,
        runtimeSeconds: Math.max(300, Math.round(runtimeMin * 60)),
      };
      setBoundedMapEntry(imdbCache, cacheKey, resolved, MAX_IMDB_CACHE_ENTRIES);
      return resolved;
    }

    if (title.kind === 'Series') {
      const apiId = String(title.apiId || '').trim();
      if (!/^\d+$/.test(apiId)) {
        setBoundedMapEntry(imdbCache, cacheKey, null, MAX_IMDB_CACHE_ENTRIES);
        return null;
      }
      const [tvData, seasonData] = await Promise.all([
        fetchJSON<any>(
          `https://api.themoviedb.org/3/tv/${encodeURIComponent(apiId)}?api_key=${TMDB_API_KEY}&append_to_response=external_ids`,
          signal
        ),
        fetchJSON<any>(
          `https://api.themoviedb.org/3/tv/${encodeURIComponent(apiId)}/season/${season}?api_key=${TMDB_API_KEY}`,
          signal
        ).catch((err) => {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          return null;
        }),
      ]);
      const imdbId = String(tvData?.external_ids?.imdb_id || '').trim();
      if (!/^tt\d+$/.test(imdbId)) {
        setBoundedMapEntry(imdbCache, cacheKey, null, MAX_IMDB_CACHE_ENTRIES);
        return null;
      }
      const epMatch = Array.isArray(seasonData?.episodes)
        ? seasonData.episodes.find((e: any) => Number(e?.episode_number) === ep)
        : null;
      const runtimeMin =
        Number(epMatch?.runtime) ||
        Number(tvData?.episode_run_time?.[0]) ||
        Number(tvData?.last_episode_to_air?.runtime) ||
        45;
      const resolved: ResolvedImdbTarget = {
        imdbId,
        tmdbId: apiId,
        season,
        episode: ep,
        isMovie: false,
        runtimeSeconds: Math.max(300, Math.round(runtimeMin * 60)),
      };
      setBoundedMapEntry(imdbCache, cacheKey, resolved, MAX_IMDB_CACHE_ENTRIES);
      return resolved;
    }

    if (title.kind === 'Anime') {
      const anilistId = String(title.anilistId || '').trim();
      const isMovieHint = title.format === 'MOVIE';
      if (/^\d+$/.test(anilistId)) {
        try {
          const aniZip = await fetchJSON<any>(
            `https://api.ani.zip/mappings?anilist_id=${encodeURIComponent(anilistId)}`,
            signal
          );
          const mappings = aniZip?.mappings || {};
          const isMovie =
            isMovieHint || String(mappings.type || '').toUpperCase() === 'MOVIE';

          let imdbId = String(mappings.imdb_id || '').trim();
          let tmdbRuntimeMin = 0;
          if (/^\d+$/.test(String(mappings.themoviedb_id || ''))) {
            const tmdbType = isMovie ? 'movie' : 'tv';
            if (!/^tt\d+$/.test(imdbId) || isMovie) {
              const ext = await fetchJSON<any>(
                `https://api.themoviedb.org/3/${tmdbType}/${encodeURIComponent(String(mappings.themoviedb_id))}?api_key=${TMDB_API_KEY}&append_to_response=external_ids`,
                signal
              ).catch(() => null);
              if (!/^tt\d+$/.test(imdbId)) {
                imdbId = String(ext?.external_ids?.imdb_id || '').trim();
              }
              tmdbRuntimeMin = Number(ext?.runtime) || Number(ext?.episode_run_time?.[0]) || 0;
            }
          }

          if (/^tt\d+$/.test(imdbId)) {
            const epInfo = aniZip?.episodes?.[String(ep)] || {};
            const mappedSeason = Math.max(1, Number(epInfo.seasonNumber) || 1);
            const mappedEp = Math.max(1, Number(epInfo.episodeNumber) || ep);
            const runtimeMin =
              Number(epInfo.runtime) ||
              Number(epInfo.length) ||
              tmdbRuntimeMin ||
              (isMovie ? 95 : 24);

            const tmdbId = /^\d+$/.test(String(mappings.themoviedb_id || ''))
              ? String(mappings.themoviedb_id)
              : undefined;
            const resolved: ResolvedImdbTarget = {
              imdbId,
              tmdbId,
              season: mappedSeason,
              episode: mappedEp,
              isMovie,
              runtimeSeconds: Math.max(180, Math.round(runtimeMin * 60)),
            };
            setBoundedMapEntry(imdbCache, cacheKey, resolved, MAX_IMDB_CACHE_ENTRIES);
            return resolved;
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
        }
      }

      // Fallback: search TMDB by anime title
      const tmdbFallback = await resolveImdbViaTmdbSearch(title.title, isMovieHint, 1, ep, signal);
      setBoundedMapEntry(imdbCache, cacheKey, tmdbFallback, MAX_IMDB_CACHE_ENTRIES);
      return tmdbFallback;
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }

  return null;
}

const malIdCache = new Map<string, string>();
const aniZipCache = new Map<string, any>();

export interface ResolvedAnimeTmdbTarget {
  tmdbId: string;
  tmdbSeason: number;
  tmdbEpisodeOffset: number;
  tmdbMediaType: 'movie' | 'tv';
}

const animeTmdbCache = new Map<string, ResolvedAnimeTmdbTarget | null>();

function extractAnimeSeasonFromTitle(raw: string): number {
  const s = ` ${String(raw || '').toLowerCase()} `;
  const ord = s.match(/\b(\d+)(?:st|nd|rd|th)\s+season\b/);
  if (ord) return Number(ord[1]);
  const sea = s.match(/\b(?:season|part|cour)\s*(\d+)\b/);
  if (sea) return Number(sea[1]);
  const rom = s.match(/\b(ii|iii|iv|v)\b/);
  if (rom) {
    const map: Record<string, number> = { ii: 2, iii: 3, iv: 4, v: 5 };
    return map[rom[1]] || 0;
  }
  const trail = s.trim().match(/\s([2-9])$/);
  if (trail) return Number(trail[1]);
  return 0;
}

function stripAnimeSeasonSuffix(raw: string): string {
  return String(raw || '')
    .replace(/\((?:tv|ona|ova|movie|special)\)/gi, ' ')
    .replace(/\b\d+(?:st|nd|rd|th)\s+season\b/gi, ' ')
    .replace(/\b(?:final\s+season|the\s+final\s+season|season\s*\d+|part\s*\d+|cour\s*\d+)\b/gi, ' ')
    .replace(/\b(?:ii|iii|iv|v)\b$/i, ' ')
    .replace(/\s+[2-9]$/, '')
    .replace(/[:\-–—]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchAniZipCached(anilistId: string, signal?: AbortSignal): Promise<any | null> {
  if (aniZipCache.has(anilistId)) return aniZipCache.get(anilistId) ?? null;
  try {
    const data = await fetchJSON<any>(
      `https://api.ani.zip/mappings?anilist_id=${encodeURIComponent(anilistId)}`,
      signal
    );
    setBoundedMapEntry(aniZipCache, anilistId, data || null, MAX_MAPPING_CACHE_ENTRIES);
    return data || null;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return null;
  }
}

export async function resolveAnimeMalId(
  anilistId: string | number | undefined,
  signal?: AbortSignal
): Promise<string> {
  const cleanId = String(anilistId || '').trim();
  if (!/^\d+$/.test(cleanId)) return '';
  if (malIdCache.has(cleanId)) return malIdCache.get(cleanId) || '';
  const aniZip = await fetchAniZipCached(cleanId, signal);
  const mal = String(aniZip?.mappings?.mal_id || '').trim();
  const valid = /^\d+$/.test(mal) ? mal : '';
  setBoundedMapEntry(malIdCache, cleanId, valid, MAX_MAPPING_CACHE_ENTRIES);
  return valid;
}

export async function resolveAnimeTmdbTarget(
  title: CurrentPlayerTitle,
  signal?: AbortSignal
): Promise<ResolvedAnimeTmdbTarget | null> {
  if (title.kind !== 'Anime') return null;
  const cacheKey = [
    String(title.anilistId || ''),
    String(title.title || '').toLowerCase(),
    String(title.format || ''),
    String(title.year || ''),
  ].join('::');
  if (animeTmdbCache.has(cacheKey)) return animeTmdbCache.get(cacheKey) ?? null;

  const isMovieHint = title.format === 'MOVIE';
  const cleanAnilist = String(title.anilistId || '').trim();
  const allTitles = [title.title, ...(title.altTitles || [])]
    .map((t) => String(t || '').trim())
    .filter(Boolean);
  const seasonHint = Math.max(
    0,
    ...allTitles.map((t) => extractAnimeSeasonFromTitle(t))
  );
  const yearNum = /^\d{4}$/.test(String(title.year || '')) ? Number(title.year) : 0;

  let candidateTmdbId = '';
  let resolvedMediaType: 'movie' | 'tv' = isMovieHint ? 'movie' : 'tv';

  // 1. Fast path: ani.zip mappings when available
  if (/^\d+$/.test(cleanAnilist)) {
    const aniZip = await fetchAniZipCached(cleanAnilist, signal);
    const mappings = aniZip?.mappings || {};
    const zipTmdb = String(mappings.themoviedb_id || '').trim();
    if (/^\d+$/.test(zipTmdb)) {
      candidateTmdbId = zipTmdb;
      resolvedMediaType =
        isMovieHint || String(mappings.type || '').toUpperCase() === 'MOVIE' ? 'movie' : 'tv';
      if (resolvedMediaType === 'movie') {
        const movieTarget: ResolvedAnimeTmdbTarget = {
          tmdbId: zipTmdb,
          tmdbSeason: 1,
          tmdbEpisodeOffset: 0,
          tmdbMediaType: 'movie',
        };
        setBoundedMapEntry(animeTmdbCache, cacheKey, movieTarget, MAX_MAPPING_CACHE_ENTRIES);
        return movieTarget;
      }
      const ep1 = aniZip?.episodes?.['1'];
      const zipSeason = Number(ep1?.seasonNumber);
      const zipEp1 = Number(ep1?.episodeNumber);
      if (Number.isFinite(zipSeason) && zipSeason >= 1 && Number.isFinite(zipEp1) && zipEp1 >= 1) {
        const tvTarget: ResolvedAnimeTmdbTarget = {
          tmdbId: zipTmdb,
          tmdbSeason: zipSeason,
          tmdbEpisodeOffset: Math.max(0, zipEp1 - 1),
          tmdbMediaType: 'tv',
        };
        setBoundedMapEntry(animeTmdbCache, cacheKey, tvTarget, MAX_MAPPING_CACHE_ENTRIES);
        return tvTarget;
      }
    }
  }

  // 2. TMDB Search path (covers 2026+ anime & sequels not yet indexed in ani.zip)
  if (!candidateTmdbId) {
    const queryCandidates: string[] = [];
    const pushQ = (q: string) => {
      const clean = q.trim();
      if (!clean || /^[\u3000-\u9fff\uff00-\uffef\s!?.]+$/.test(clean)) return;
      if (!queryCandidates.some((x) => x.toLowerCase() === clean.toLowerCase())) {
        queryCandidates.push(clean);
      }
    };
    for (const raw of allTitles) {
      pushQ(stripAnimeSeasonSuffix(raw));
      pushQ(raw.replace(/\((?:tv|ona|ova|movie|special)\)/gi, ' ').trim());
      if (raw.includes(':')) pushQ(stripAnimeSeasonSuffix(raw.split(':')[0]));
    }

    const searchKind = isMovieHint ? 'movie' : 'tv';
    for (const q of queryCandidates.slice(0, 3)) {
      try {
        const search = await fetchJSON<{ results?: any[] }>(
          `https://api.themoviedb.org/3/search/${searchKind}?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(q)}&include_adult=false&language=en-US`,
          signal
        );
        const results = Array.isArray(search?.results) ? search.results : [];
        const anim = results.find((r) => Array.isArray(r?.genre_ids) && r.genre_ids.includes(16));
        const chosen = anim || results[0];
        if (chosen?.id && /^\d+$/.test(String(chosen.id))) {
          candidateTmdbId = String(chosen.id);
          resolvedMediaType = searchKind;
          break;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
      }
    }
  }

  if (!candidateTmdbId) {
    setBoundedMapEntry(animeTmdbCache, cacheKey, null, MAX_MAPPING_CACHE_ENTRIES);
    return null;
  }

  if (resolvedMediaType === 'movie') {
    const res: ResolvedAnimeTmdbTarget = {
      tmdbId: candidateTmdbId,
      tmdbSeason: 1,
      tmdbEpisodeOffset: 0,
      tmdbMediaType: 'movie',
    };
    setBoundedMapEntry(animeTmdbCache, cacheKey, res, MAX_MAPPING_CACHE_ENTRIES);
    return res;
  }

  // 3. Resolve exact TMDB season & cour episode offset (e.g., Jigokuraku S2 = S1 Ep14, Frieren S2 = S1 Ep29)
  try {
    const tvDetails = await fetchJSON<{ seasons?: any[] }>(
      `https://api.themoviedb.org/3/tv/${encodeURIComponent(candidateTmdbId)}?api_key=${TMDB_API_KEY}`,
      signal
    );
    const seasons = (Array.isArray(tvDetails?.seasons) ? tvDetails.seasons : []).filter(
      (s) => Number(s?.season_number) >= 1 && Number(s?.episode_count) > 0
    );

    if (seasonHint >= 2) {
      const exactSeason = seasons.find((s) => Number(s.season_number) === seasonHint);
      if (exactSeason) {
        const airYear = /^\d{4}/.test(String(exactSeason.air_date || ''))
          ? Number(String(exactSeason.air_date).slice(0, 4))
          : 0;
        if (!yearNum || !airYear || Math.abs(airYear - yearNum) <= 1) {
          const res: ResolvedAnimeTmdbTarget = {
            tmdbId: candidateTmdbId,
            tmdbSeason: seasonHint,
            tmdbEpisodeOffset: 0,
            tmdbMediaType: 'tv',
          };
          setBoundedMapEntry(animeTmdbCache, cacheKey, res, MAX_MAPPING_CACHE_ENTRIES);
          return res;
        }
      }
    }

    // Check Season 1 for cour/sequel splits (TMDB often appends Season 2/3 into Season 1)
    if (seasonHint >= 2 || yearNum >= 2020) {
      const latestSeasonNum = seasons.length
        ? Math.max(1, ...seasons.map((s) => Number(s.season_number) || 1))
        : 1;
      const seasonToInspect = seasonHint >= 2 && seasons.length === 1 ? Number(seasons[0].season_number) || 1 : latestSeasonNum;
      const seasonData = await fetchJSON<{ episodes?: any[] }>(
        `https://api.themoviedb.org/3/tv/${encodeURIComponent(candidateTmdbId)}/season/${seasonToInspect}?api_key=${TMDB_API_KEY}`,
        signal
      ).catch(() => null);
      const eps = Array.isArray(seasonData?.episodes) ? seasonData.episodes : [];
      if (eps.length > 0) {
        // Group episodes into cours separated by >75-day air gaps
        const courStarts: Array<{ epNum: number; airYear: number }> = [];
        let prevTime = 0;
        for (const ep of eps) {
          const epNum = Number(ep?.episode_number);
          const air = String(ep?.air_date || '');
          const airTs = air ? Date.parse(air) : NaN;
          const airYr = /^\d{4}/.test(air) ? Number(air.slice(0, 4)) : 0;
          if (!courStarts.length) {
            if (Number.isFinite(epNum) && epNum >= 1) courStarts.push({ epNum, airYear: airYr });
          } else if (Number.isFinite(airTs) && prevTime > 0 && airTs - prevTime > 75 * 86400 * 1000) {
            if (Number.isFinite(epNum) && epNum >= 1) courStarts.push({ epNum, airYear: airYr });
          }
          if (Number.isFinite(airTs)) prevTime = airTs;
        }

        if (courStarts.length > 1) {
          const byYear = yearNum
            ? courStarts.find((c) => c.airYear === yearNum) ||
              courStarts.find((c) => c.airYear > 0 && Math.abs(c.airYear - yearNum) <= 1)
            : null;
          const bySeasonHint =
            !byYear && seasonHint >= 2 && courStarts[seasonHint - 1]
              ? courStarts[seasonHint - 1]
              : null;
          const picked = byYear || bySeasonHint;
          if (picked && picked.epNum > 1) {
            const res: ResolvedAnimeTmdbTarget = {
              tmdbId: candidateTmdbId,
              tmdbSeason: seasonToInspect,
              tmdbEpisodeOffset: picked.epNum - 1,
              tmdbMediaType: 'tv',
            };
            setBoundedMapEntry(animeTmdbCache, cacheKey, res, MAX_MAPPING_CACHE_ENTRIES);
            return res;
          }
        }
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }

  const fallbackRes: ResolvedAnimeTmdbTarget = {
    tmdbId: candidateTmdbId,
    tmdbSeason: 1,
    tmdbEpisodeOffset: 0,
    tmdbMediaType: 'tv',
  };
  setBoundedMapEntry(animeTmdbCache, cacheKey, fallbackRes, MAX_MAPPING_CACHE_ENTRIES);
  return fallbackRes;
}

function scoreOpenSubtitlesItem(item: any): number {
  const fmt = String(item?.releaseFormat || '').toLowerCase();
  const rel = `${item?.movieReleaseName || ''} ${item?.subtitleFileName || ''}`.toLowerCase();
  let score = 0;

  if (/\b(web-dl|webdl|webrip|web|nf|amzn|dsnp|atvp|hmax)\b/.test(rel) || fmt.includes('web')) score += 42;
  else if (/\b(bluray|bdrip|brrip|remux)\b/.test(rel) || fmt.includes('bluray')) score += 30;
  else if (/\b(hdtv|dvd|hdrip)\b/.test(rel) || fmt.includes('dvd')) score += 18;

  if (/\b(cam|hdcam|ts|telesync|hdts|screener|dvdscr|tc)\b/.test(rel) || fmt.includes('cam') || fmt.includes('telesync') || fmt.includes('screener')) {
    score -= 60;
  }

  if (String(item?.SubEncoding || '').toUpperCase() === 'UTF-8') score += 5;
  return score;
}

async function queryOpenSubtitlesArabic(
  isMovie: boolean,
  imdbId: string,
  season: number,
  episode: number,
  signal?: AbortSignal
): Promise<ExternalSubtitleTrack[]> {
  const path = isMovie
    ? `movie/${encodeURIComponent(imdbId)}`
    : `series/${encodeURIComponent(imdbId)}:${season}:${episode}`;
  const url = `https://opensubtitles-v3.strem.io/subtitles/${path}.json`;
  const data = await fetchJSON<{ subtitles?: any[] }>(url, signal);
  const raw = Array.isArray(data?.subtitles) ? data.subtitles : [];
  const arabic = raw
    .filter((s) => {
      const lang = String(s?.lang || '').toLowerCase();
      return (lang === 'ara' || lang === 'ar') && typeof s?.url === 'string' && s.url.startsWith('https://');
    })
    .sort((a, b) => scoreOpenSubtitlesItem(b) - scoreOpenSubtitlesItem(a));

  const seenUrl = new Set<string>();
  const tracks: ExternalSubtitleTrack[] = [];
  for (const item of arabic) {
    const subUrl = String(item.url);
    if (seenUrl.has(subUrl)) continue;
    seenUrl.add(subUrl);
    const release = String(item.movieReleaseName || item.subtitleFileName || 'Arabic Subtitle').trim();
    const formatTag = [item.releaseFormat, item.releaseGroup].filter(Boolean).join(' · ');
    const shortRelease = release.length > 44 ? `${release.slice(0, 41)}…` : release;
    const idx = tracks.length + 1;
    tracks.push({
      id: String(item.id || subUrl),
      label: formatTag ? `Track ${idx} · ${formatTag}` : `Arabic Track ${idx}`,
      releaseName: shortRelease,
      url: subUrl,
      lang: 'ar',
      source: 'OpenSubtitles',
      qualityScore: scoreOpenSubtitlesItem(item),
    });
  }
  return tracks;
}

async function queryProxyArabicTracks(
  isMovie: boolean,
  imdbId: string,
  season: number,
  episode: number,
  signal?: AbortSignal,
  opts?: { tmdbId?: string; absEpisode?: number; title?: string; witanimeSlug?: string; typeOverride?: 'anime' }
): Promise<ExternalSubtitleTrack[]> {
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    try {
      const params = new URLSearchParams({
        type: opts?.typeOverride || (isMovie ? 'movie' : 'series'),
        season: String(season),
        episode: String(episode),
      });
      if (/^tt\d+$/.test(imdbId)) {
        params.set('imdbId', imdbId);
      }
      if (opts?.tmdbId && /^\d+$/.test(opts.tmdbId)) {
        params.set('tmdbId', opts.tmdbId);
      }
      if (!isMovie && opts?.absEpisode && opts.absEpisode > 0) {
        params.set('absEpisode', String(opts.absEpisode));
      }
      if (opts?.title) {
        params.set('title', opts.title);
      }
      if (opts?.witanimeSlug) {
        params.set('witanimeSlug', opts.witanimeSlug);
      }
      const res = await fetch(`/api/subtitles?${params.toString()}`, { signal });
      if (res.ok) {
        const data = (await res.json()) as { tracks?: ExternalSubtitleTrack[] };
        if (Array.isArray(data?.tracks) && data.tracks.length > 0) {
          return data.tracks;
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
    }
  }

  return /^tt\d+$/.test(imdbId) ? queryOpenSubtitlesArabic(isMovie, imdbId, season, episode, signal) : [];
}

function mergeAndSortArabicTracks(lists: ExternalSubtitleTrack[][]): ExternalSubtitleTrack[] {
  const byKey = new Map<string, ExternalSubtitleTrack>();
  for (const list of lists) {
    for (const track of list) {
      const key = track.url || `${track.source}:${track.id}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, track);
      } else {
        const existingHumanBonus = existing.isAi ? 0 : 100;
        const incomingHumanBonus = track.isAi ? 0 : 100;
        if (
          (track.qualityScore ?? 0) + incomingHumanBonus >
          (existing.qualityScore ?? 0) + existingHumanBonus
        ) {
          byKey.set(key, track);
        }
      }
    }
  }
  return Array.from(byKey.values()).sort((a, b) => {
    const aAi = a.isAi ? 1 : 0;
    const bAi = b.isAi ? 1 : 0;
    if (aAi !== bAi) return aAi - bAi;
    return (b.qualityScore ?? 0) - (a.qualityScore ?? 0);
  });
}

export async function fetchArabicSubtitleBundle(
  title: CurrentPlayerTitle,
  signal?: AbortSignal
): Promise<SubtitleFetchBundle> {
  const ep = Math.max(1, Number(title.episode) || 1);
  const season = Math.max(1, Number(title.season) || 1);
  const key = [title.kind, title.apiId, title.anilistId, title.witanimeSlug || '', title.format, season, ep].join(':');
  if (trackListCache.has(key)) return trackListCache.get(key)!;

  const target = await resolveImdbTarget(title, signal);
  if (!target) {
    if (title.kind === 'Anime' && (title.witanimeSlug || title.title)) {
      const witTracks = await queryProxyArabicTracks(false, '', 1, ep, signal, {
        absEpisode: ep,
        title: title.title,
        witanimeSlug: title.witanimeSlug,
        typeOverride: 'anime',
      });
      const bundle = { tracks: witTracks, runtimeSeconds: title.format === 'MOVIE' ? 5400 : 1440 };
      setBoundedMapEntry(trackListCache, key, bundle, MAX_TRACK_LIST_CACHE_ENTRIES);
      return bundle;
    }
    return { tracks: [], runtimeSeconds: 0 };
  }

  const primaryOpts = {
    tmdbId: target.tmdbId,
    absEpisode: !target.isMovie && title.kind === 'Anime' ? ep : undefined,
    title: title.title,
    witanimeSlug: title.witanimeSlug,
    typeOverride: title.kind === 'Anime' ? ('anime' as const) : undefined,
  };

  let tracks: ExternalSubtitleTrack[] = [];

  if (!target.isMovie && title.kind === 'Anime') {
    // Anime fansubs & OpenSubtitles use mixed numbering:
    // (mappedSeason, mappedEpisode), (mappedSeason, absoluteEpisode), or (1, absoluteEpisode).
    const queries: Array<{ s: number; e: number }> = [{ s: target.season, e: target.episode }];
    if (ep !== target.episode) {
      queries.push({ s: target.season, e: ep });
    }
    if (target.season !== 1 || target.episode !== ep) {
      if (!queries.some((q) => q.s === 1 && q.e === ep)) {
        queries.push({ s: 1, e: ep });
      }
    }

    const results = await Promise.allSettled(
      queries.map((q, idx) =>
        queryProxyArabicTracks(
          false,
          target.imdbId,
          q.s,
          q.e,
          signal,
          idx === 0
            ? primaryOpts
            : {
                tmdbId: primaryOpts.tmdbId,
                absEpisode: primaryOpts.absEpisode,
              }
        )
      )
    );
    const lists: ExternalSubtitleTrack[][] = [];
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.length > 0) {
        lists.push(r.value);
      } else if (r.status === 'rejected' && r.reason instanceof DOMException && r.reason.name === 'AbortError') {
        throw r.reason;
      }
    }
    tracks = mergeAndSortArabicTracks(lists);
  } else {
    tracks = await queryProxyArabicTracks(
      target.isMovie,
      target.imdbId,
      target.season,
      target.episode,
      signal,
      primaryOpts
    );
  }

  // Fallback: TMDB title lookup when anime AniZip mapping didn't return tracks
  if (tracks.length === 0 && title.kind === 'Anime' && title.title) {
    const strippedTitle = title.title
      .replace(/[:\-–]\s*(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+|final\s+season)$/i, '')
      .replace(/\s+(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+|final\s+season)$/i, '')
      .trim();
    const tmdbAlt = await resolveImdbViaTmdbSearch(
      strippedTitle || title.title,
      title.format === 'MOVIE',
      1,
      ep,
      signal
    );
    if (tmdbAlt && tmdbAlt.imdbId !== target.imdbId) {
      tracks = await queryProxyArabicTracks(
        tmdbAlt.isMovie,
        tmdbAlt.imdbId,
        tmdbAlt.season,
        tmdbAlt.episode,
        signal,
        {
          tmdbId: tmdbAlt.tmdbId,
          absEpisode: ep,
        }
      );
    }
  }

  const bundle = { tracks, runtimeSeconds: target.runtimeSeconds };
  setBoundedMapEntry(trackListCache, key, bundle, MAX_TRACK_LIST_CACHE_ENTRIES);
  return bundle;
}

export async function fetchArabicSubtitleTracks(
  title: CurrentPlayerTitle,
  signal?: AbortSignal
): Promise<ExternalSubtitleTrack[]> {
  const bundle = await fetchArabicSubtitleBundle(title, signal);
  return bundle.tracks;
}

function parseTimestampToSeconds(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]) || 0;
    const m = Number(parts[1]) || 0;
    const s = Number(parts[2]) || 0;
    return h * 3600 + m * 60 + s;
  }
  if (parts.length === 2) {
    const m = Number(parts[0]) || 0;
    const s = Number(parts[1]) || 0;
    return m * 60 + s;
  }
  return 0;
}

const SUBTITLE_PROMO_RE =
  /(?:https?:\/\/|www\.|fb\.com|facebook\.com|t\.me\/|x\.com\/|discord\.gg\/|instagram\.com|twitter\.com|subscene|opensubtitles|yifysubtitles|subdl\.com|arabscene|egybest|faselhd|witanime|anime4up|over-blog\.com)/i;

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/(?:&#39;|&apos;)/gi, "'")
    .replace(/&laquo;/gi, '«')
    .replace(/&raquo;/gi, '»')
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : '';
    });
}

function normalizeArabicLinePunctuation(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return '';

  // Preserve optional speaker turn dash ("- ...")
  const dashMatch = trimmed.match(/^(-\s+)(.+)$/);
  const speakerPrefix = dashMatch ? dashMatch[1] : '';
  const core = dashMatch ? dashMatch[2].trim() : trimmed;

  // Convert Aegisub/SRT LTR-hack leading punctuation (e.g. "!مرحبا", ".سومرز", "...سأريكم", "؟من هناك")
  const leadMatch = core.match(/^(\.{2,3}|[.!؟\?])\s*([^\s].*)$/);
  if (leadMatch) {
    const lead = leadMatch[1];
    const body = leadMatch[2].trim();
    if (body && !/^\d+\./.test(body) && /[\u0600-\u06FF]/.test(body)) {
      if (/[.!؟\?…]$/.test(body)) {
        // Already ends with terminal punctuation: strip redundant single leading punctuation if identical/simple
        if (lead.length === 1) {
          return `${speakerPrefix}${body}`;
        }
        return `${speakerPrefix}${core}`;
      }
      return `${speakerPrefix}${body}${lead}`;
    }
  }
  return trimmed;
}

function cleanCueText(raw: string): string {
  const noTags = raw
    .replace(/\{\\[^}]+\}/g, '') // strip ASS/SSA override tags like {\an8}
    .replace(/<[^>]+>/g, '')     // strip HTML styling tags like <font>, <i>
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, ''); // strip forced BiDi embeddings that break RTL spans

  return decodeHtmlEntities(noTags)
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => normalizeArabicLinePunctuation(line))
    .filter((line) => line.length > 0 && !SUBTITLE_PROMO_RE.test(line))
    .join('\n')
    .trim();
}

function splitAssFields(raw: string, expectedCols: number): string[] {
  const cols: string[] = [];
  let cursor = 0;
  for (let i = 0; i < expectedCols - 1; i++) {
    const comma = raw.indexOf(',', cursor);
    if (comma === -1) break;
    cols.push(raw.slice(cursor, comma).trim());
    cursor = comma + 1;
  }
  cols.push(raw.slice(cursor).trim());
  return cols;
}

const ASS_SIGN_STYLE_RE =
  /(?:^|\b)(?:sign|signs|ts|typeset|title|titles|logo|staff|credit|credits|banner|watermark|note|op|ed|lyrics|karaoke|kanji|romaji|romanji)(?:\b|[-_]|$)|\{next-ep/i;

function parseAssSubtitles(normalized: string): SubtitleCue[] {
  const lines = normalized.split('\n');
  let inEvents = !/^\[Script Info\]/i.test(normalized);
  let startIdx = 1;
  let endIdx = 2;
  let styleIdx = 3;
  let effectIdx = 8;
  let textIdx = 9;
  let colCount = 10;
  const cues: SubtitleCue[] = [];

  for (const rawLine of lines) {
    if (!inEvents) {
      if (rawLine.startsWith('[') && /^\[Events\]\s*$/i.test(rawLine)) {
        inEvents = true;
      }
      continue;
    }
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('[') && /^\[.+\]$/.test(line)) {
      inEvents = /^\[Events\]$/i.test(line);
      continue;
    }

    if (/^Format:/i.test(line)) {
      const fields = line
        .slice(line.indexOf(':') + 1)
        .split(',')
        .map((f) => f.trim().toLowerCase());
      const s = fields.indexOf('start');
      const e = fields.indexOf('end');
      const t = fields.indexOf('text');
      if (s !== -1 && e !== -1 && t !== -1) {
        startIdx = s;
        endIdx = e;
        styleIdx = fields.indexOf('style');
        effectIdx = fields.indexOf('effect');
        textIdx = t;
        colCount = fields.length;
      }
      continue;
    }

    if (!/^Dialogue:/i.test(line)) continue;
    const payload = line.slice(line.indexOf(':') + 1).trimStart();
    const parts = splitAssFields(payload, colCount);
    if (parts.length <= Math.max(startIdx, endIdx, textIdx)) continue;

    const start = parseTimestampToSeconds(parts[startIdx]);
    const end = parseTimestampToSeconds(parts[endIdx]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const styleName = styleIdx !== -1 ? (parts[styleIdx] || '').trim() : '';
    if (/-furigana$/i.test(styleName)) continue;

    const rawText = parts[textIdx];
    // Skip ASS vector drawing commands (e.g. {\p1}m 0 0 l 10 10)
    if (/\{\\p[1-9]\d*/i.test(rawText)) continue;

    const effectName = effectIdx !== -1 ? (parts[effectIdx] || '').trim() : '';
    const isSign =
      ASS_SIGN_STYLE_RE.test(styleName) ||
      /banner/i.test(effectName) ||
      (/\{\\pos\(/i.test(rawText) && styleName.toLowerCase() !== 'default');

    // Skip sub-100ms karaoke/FX animation frame slices
    if (isSign && end - start < 0.1) continue;

    const text = cleanCueText(
      rawText
        .replace(/\\[Nn]/g, '\n')
        .replace(/\\h/g, ' ')
    );
    if (!text) continue;

    const prev = cues[cues.length - 1];
    if (prev && Math.abs(prev.start - start) < 0.02 && Math.abs(prev.end - end) < 0.02 && prev.text === text) {
      continue;
    }

    cues.push(isSign ? { start, end, text, isSign: true } : { start, end, text });
  }

  cues.sort((a, b) => a.start - b.start);
  return cues;
}

export function parseSubtitlesText(rawText: string): SubtitleCue[] {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  if (/^Dialogue:/im.test(normalized) || /^\[Script Info\]/i.test(normalized)) {
    const assCues = parseAssSubtitles(normalized);
    if (assCues.length > 0) return assCues;
  }

  const blocks = normalized.split(/\n[ \t]*\n+/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd());
    if (!lines.length) continue;

    // Skip WEBVTT header / NOTE / STYLE blocks
    const first = lines[0].trim();
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/i.test(first)) continue;

    const arrowIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowIdx === -1) continue;

    const timingLine = lines[arrowIdx];
    const match = timingLine.match(
      /(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}/
    );
    if (!match) continue;

    const [startRaw, endRaw] = match[0].split('-->').map((s) => s.trim());
    const start = parseTimestampToSeconds(startRaw);
    const end = parseTimestampToSeconds(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const text = cleanCueText(lines.slice(arrowIdx + 1).join('\n'));
    if (!text) continue;

    cues.push({ start, end, text });
  }

  cues.sort((a, b) => a.start - b.start);
  return cues;
}

export function decodeSubtitleBytes(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    }
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('windows-1256').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

export function getCachedSubtitleCues(url: string): SubtitleCue[] | null {
  return parsedCueCache.get(url) ?? null;
}

export async function fetchAndParseSubtitleTrack(
  url: string,
  signal?: AbortSignal
): Promise<SubtitleCue[]> {
  if (parsedCueCache.has(url)) return parsedCueCache.get(url)!;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buffer = await res.arrayBuffer();
  const decoded = decodeSubtitleBytes(buffer);
  const cues = parseSubtitlesText(decoded);
  if (cues.length) setBoundedMapEntry(parsedCueCache, url, cues, MAX_PARSED_CUE_CACHE_ENTRIES);
  return cues;
}

function sampleArabicRatio(cues: SubtitleCue[]): number {
  if (!cues.length) return 0;
  const step = Math.max(1, Math.floor(cues.length / 40));
  let checked = 0;
  let arabicHits = 0;
  for (let i = 0; i < cues.length && checked < 40; i += step) {
    checked++;
    if (/[\u0600-\u06FF]/.test(cues[i].text)) arabicHits++;
  }
  return checked > 0 ? arabicHits / checked : 0;
}

export function evaluateSubtitleMatch(
  cues: SubtitleCue[],
  expectedDurationSec: number
): SubtitleMatchStats | null {
  if (!cues.length || !Number.isFinite(expectedDurationSec) || expectedDurationSec <= 60) {
    return null;
  }

  const arabicRatio = sampleArabicRatio(cues);
  const inBounds = cues.filter((c) => c.end > 0 && c.end <= expectedDurationSec * 1.18);
  const rawMaxEnd = cues[cues.length - 1]?.end || 0;
  const coveredSeconds = Math.round(inBounds[inBounds.length - 1]?.end || Math.min(rawMaxEnd, expectedDurationSec));

  const spanRatio = Math.max(0, Math.min(1, coveredSeconds / expectedDurationSec));
  const coveredMin = Math.max(1, coveredSeconds / 60);
  const cuesPerMin = cues.length / coveredMin;
  const densityFactor = Math.min(1, cuesPerMin / 4);
  const arabicFactor = arabicRatio >= 0.45 ? 1 : Math.max(0.2, arabicRatio * 1.6);
  const driftFactor =
    rawMaxEnd > expectedDurationSec * 1.08
      ? Math.max(0.55, 1 - (rawMaxEnd - expectedDurationSec) / expectedDurationSec)
      : 1;

  const matchPercent = Math.max(
    1,
    Math.min(100, Math.round(spanRatio * densityFactor * arabicFactor * driftFactor * 100))
  );

  return {
    matchPercent,
    coveredSeconds,
    expectedSeconds: Math.round(expectedDurationSec),
    arabicRatio,
  };
}

export async function pickBestWorkingArabicTrack(
  tracks: ExternalSubtitleTrack[],
  signal?: AbortSignal,
  expectedDurationSec = 0
): Promise<{
  track: ExternalSubtitleTrack;
  cues: SubtitleCue[];
  scoresByTrackId: Record<string, SubtitleMatchStats>;
} | null> {
  if (!tracks.length) return null;

  const evaluated: {
    track: ExternalSubtitleTrack;
    cues: SubtitleCue[];
    stats: SubtitleMatchStats | null;
    arabic: boolean;
    rankScore: number;
  }[] = [];
  const scoresByTrackId: Record<string, SubtitleMatchStats> = {};
  const candidates = tracks.slice(0, 6);

  for (let offset = 0; offset < candidates.length; offset += 3) {
    const batch = candidates.slice(offset, offset + 3);
    const settled = await Promise.allSettled(
      batch.map(async (track) => {
        const cues = await fetchAndParseSubtitleTrack(track.url, signal);
        return { track, cues };
      })
    );

    let hasStrongHumanMatch = false;
    for (const outcome of settled) {
      if (outcome.status === 'rejected') {
        if (outcome.reason instanceof DOMException && outcome.reason.name === 'AbortError') {
          throw outcome.reason;
        }
        continue;
      }
      const { track, cues } = outcome.value;
      if (!cues.length) continue;

      const stats = evaluateSubtitleMatch(cues, expectedDurationSec);
      if (stats) scoresByTrackId[track.id] = stats;
      const arabic = stats ? stats.arabicRatio >= 0.35 : sampleArabicRatio(cues) >= 0.35;
      const humanBonus = arabic && !track.isAi ? 220 : track.isAi ? -140 : 0;
      const rankScore =
        (arabic ? 1000 : 0) +
        humanBonus +
        (stats ? stats.matchPercent * 4 : Math.min(300, cues.length)) +
        (cues.length >= 45 ? 120 : 0) +
        (track.qualityScore || 0);

      evaluated.push({ track, cues, stats, arabic, rankScore });

      if (arabic && !track.isAi && stats && stats.matchPercent >= 90 && (track.qualityScore || 0) >= 0) {
        hasStrongHumanMatch = true;
      }
    }

    if (hasStrongHumanMatch) break;
  }

  if (!evaluated.length) return null;
  evaluated.sort((a, b) => b.rankScore - a.rankScore);
  const winner = evaluated[0];
  return {
    track: winner.track,
    cues: winner.cues,
    scoresByTrackId,
  };
}

export function findActiveSubtitleCue(cues: SubtitleCue[], timeSeconds: number): SubtitleCue | null {
  if (!cues.length || !Number.isFinite(timeSeconds) || timeSeconds < 0) return null;

  // Binary search for the last cue with start <= timeSeconds
  let lo = 0;
  let hi = cues.length - 1;
  let upper = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= timeSeconds) {
      upper = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (upper === -1) return null;

  // Scan backwards to collect all overlapping active cues (handles overlapping dialogue & long banners)
  const active: SubtitleCue[] = [];
  for (let i = upper; i >= 0; i--) {
    const cue = cues[i];
    if (timeSeconds - cue.start > 90 && active.length > 0) break;
    if (timeSeconds >= cue.start && timeSeconds <= cue.end) {
      active.unshift(cue);
    }
  }
  if (!active.length) return null;
  if (active.length === 1) return active[0];

  // Prefer spoken dialogue over ASS sign/typeset layers and long watermarks
  const spokenDialogue = active.filter((c) => !c.isSign && c.end - c.start <= 25);
  const normalDuration = spokenDialogue.length ? spokenDialogue : active.filter((c) => c.end - c.start <= 25);
  const chosen = (normalDuration.length ? normalDuration : active).slice(-2);
  const uniqueLines = Array.from(new Set(chosen.map((c) => c.text)));
  return {
    start: chosen[0].start,
    end: chosen[chosen.length - 1].end,
    text: uniqueLines.join('\n'),
  };
}

export function findNeighborSubtitleCues(
  cues: SubtitleCue[],
  timeSeconds: number
): { prev: SubtitleCue | null; next: SubtitleCue | null } {
  if (!cues.length || !Number.isFinite(timeSeconds)) {
    return { prev: null, next: null };
  }
  const t = Math.max(0, timeSeconds);
  let lo = 0;
  let hi = cues.length - 1;
  let firstAfter = cues.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start > t + 0.15) {
      firstAfter = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  let prev: SubtitleCue | null = null;
  for (let i = Math.min(firstAfter - 1, cues.length - 1); i >= 0; i--) {
    if (cues[i].start < t - 0.15 && !cues[i].isSign && cues[i].end - cues[i].start <= 25) {
      prev = cues[i];
      break;
    }
  }
  let next: SubtitleCue | null = null;
  for (let i = firstAfter; i < cues.length; i++) {
    if (!cues[i].isSign && cues[i].end - cues[i].start <= 25) {
      next = cues[i];
      break;
    }
  }
  return { prev, next };
}

