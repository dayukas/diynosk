import type { CurrentPlayerTitle } from '../types/media';

const TMDB_API_KEY = 'ac1271906b48afb25efe70114396f54a';

export interface ExternalSubtitleTrack {
  id: string;
  label: string;
  releaseName: string;
  url: string;
  lang: 'ar';
  source: 'OpenSubtitles' | 'Local file';
}

export interface SubtitleCue {
  start: number; // seconds
  end: number;   // seconds
  text: string;
}

const imdbCache = new Map<string, { imdbId: string; season: number; episode: number; isMovie: boolean } | null>();
const trackListCache = new Map<string, ExternalSubtitleTrack[]>();
const parsedCueCache = new Map<string, SubtitleCue[]>();

async function fetchJSON<T = any>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function resolveImdbTarget(
  title: CurrentPlayerTitle,
  signal?: AbortSignal
): Promise<{ imdbId: string; season: number; episode: number; isMovie: boolean } | null> {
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
    if (title.kind === 'Film' || title.kind === 'Series') {
      const apiId = String(title.apiId || '').trim();
      if (!/^\d+$/.test(apiId)) {
        imdbCache.set(cacheKey, null);
        return null;
      }
      const route = title.kind === 'Film' ? 'movie' : 'tv';
      const data = await fetchJSON<{ imdb_id?: string }>(
        `https://api.themoviedb.org/3/${route}/${encodeURIComponent(apiId)}/external_ids?api_key=${TMDB_API_KEY}`,
        signal
      );
      const imdbId = String(data?.imdb_id || '').trim();
      if (!/^tt\d+$/.test(imdbId)) {
        imdbCache.set(cacheKey, null);
        return null;
      }
      const resolved = {
        imdbId,
        season,
        episode: ep,
        isMovie: title.kind === 'Film',
      };
      imdbCache.set(cacheKey, resolved);
      return resolved;
    }

    if (title.kind === 'Anime') {
      const anilistId = String(title.anilistId || '').trim();
      if (!/^\d+$/.test(anilistId)) {
        imdbCache.set(cacheKey, null);
        return null;
      }
      const aniZip = await fetchJSON<any>(
        `https://api.ani.zip/mappings?anilist_id=${encodeURIComponent(anilistId)}`,
        signal
      );
      const mappings = aniZip?.mappings || {};
      const isMovie =
        title.format === 'MOVIE' || String(mappings.type || '').toUpperCase() === 'MOVIE';

      let imdbId = String(mappings.imdb_id || '').trim();
      if (!/^tt\d+$/.test(imdbId) && /^\d+$/.test(String(mappings.themoviedb_id || ''))) {
        const tmdbType = isMovie ? 'movie' : 'tv';
        const ext = await fetchJSON<{ imdb_id?: string }>(
          `https://api.themoviedb.org/3/${tmdbType}/${encodeURIComponent(String(mappings.themoviedb_id))}/external_ids?api_key=${TMDB_API_KEY}`,
          signal
        );
        imdbId = String(ext?.imdb_id || '').trim();
      }

      if (!/^tt\d+$/.test(imdbId)) {
        imdbCache.set(cacheKey, null);
        return null;
      }

      const epInfo = aniZip?.episodes?.[String(ep)] || {};
      const mappedSeason = Math.max(1, Number(epInfo.seasonNumber) || 1);
      const mappedEp = Math.max(1, Number(epInfo.episodeNumber) || ep);

      const resolved = {
        imdbId,
        season: mappedSeason,
        episode: mappedEp,
        isMovie,
      };
      imdbCache.set(cacheKey, resolved);
      return resolved;
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }

  return null;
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
  const arabic = raw.filter((s) => {
    const lang = String(s?.lang || '').toLowerCase();
    return (lang === 'ara' || lang === 'ar') && typeof s?.url === 'string' && s.url.startsWith('https://');
  });

  const seenUrl = new Set<string>();
  const tracks: ExternalSubtitleTrack[] = [];
  for (const item of arabic) {
    const subUrl = String(item.url);
    if (seenUrl.has(subUrl)) continue;
    seenUrl.add(subUrl);
    const release = String(item.movieReleaseName || item.subtitleFileName || 'Arabic Subtitle').trim();
    const formatTag = [item.releaseFormat, item.releaseGroup].filter(Boolean).join(' · ');
    const shortRelease = release.length > 44 ? `${release.slice(0, 41)}…` : release;
    tracks.push({
      id: String(item.id || subUrl),
      label: formatTag ? `Arabic · ${formatTag}` : `Arabic #${tracks.length + 1}`,
      releaseName: shortRelease,
      url: subUrl,
      lang: 'ar',
      source: 'OpenSubtitles',
    });
  }
  return tracks;
}

export async function fetchArabicSubtitleTracks(
  title: CurrentPlayerTitle,
  signal?: AbortSignal
): Promise<ExternalSubtitleTrack[]> {
  const ep = Math.max(1, Number(title.episode) || 1);
  const season = Math.max(1, Number(title.season) || 1);
  const key = [title.kind, title.apiId, title.anilistId, title.format, season, ep].join(':');
  if (trackListCache.has(key)) return trackListCache.get(key)!;

  const target = await resolveImdbTarget(title, signal);
  if (!target) return [];

  let tracks = await queryOpenSubtitlesArabic(
    target.isMovie,
    target.imdbId,
    target.season,
    target.episode,
    signal
  );

  // Fallback for anime indexed under Season 1 with absolute episode numbering
  if (
    tracks.length === 0 &&
    title.kind === 'Anime' &&
    !target.isMovie &&
    (target.season !== 1 || target.episode !== ep)
  ) {
    tracks = await queryOpenSubtitlesArabic(false, target.imdbId, 1, ep, signal);
  }

  trackListCache.set(key, tracks);
  return tracks;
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

function cleanCueText(raw: string): string {
  return raw
    .replace(/\{\\[^}]+\}/g, '') // strip ASS/SSA override tags like {\an8}
    .replace(/<[^>]+>/g, '')     // strip HTML styling tags like <font>, <i>
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\r/g, '')
    .trim();
}

export function parseSubtitlesText(rawText: string): SubtitleCue[] {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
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
  if (cues.length) parsedCueCache.set(url, cues);
  return cues;
}

export function findActiveSubtitleCue(cues: SubtitleCue[], timeSeconds: number): SubtitleCue | null {
  if (!cues.length || !Number.isFinite(timeSeconds) || timeSeconds < 0) return null;
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid];
    if (timeSeconds < cue.start) {
      hi = mid - 1;
    } else if (timeSeconds > cue.end) {
      lo = mid + 1;
    } else {
      return cue;
    }
  }
  return null;
}
