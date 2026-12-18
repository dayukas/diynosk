import { resolveRelayOrigins } from './witanimeEdgeHelper.ts';
import { queryWitAnimeSubtitleTracks } from './witanimeProxy.ts';

export interface ProxySubtitleEnv {
  SUBDL_API_KEY?: string;
  WYZIE_API_KEY?: string;
  WITANIME_RELAY_URL?: string;
  requestOrigin?: string;
}

export interface ProxySubtitleTrack {
  id: string;
  label: string;
  releaseName: string;
  url: string;
  lang: 'ar';
  source: 'OpenSubtitles' | 'OpenSubtitles REST' | 'SubDL' | 'Wyzie' | 'WitAnime';
  qualityScore: number;
  isAi?: boolean;
}

interface InternalSubtitleTrack extends ProxySubtitleTrack {
  rawUrl: string;
}

const ALLOWED_SUBTITLE_HOSTS = new Set([
  'opensubtitles-v3.strem.io',
  'rest.opensubtitles.org',
  'dl.opensubtitles.org',
  'subdl.com',
  'api.subdl.com',
  'dl.subdl.com',
  'sub.wyzie.ru',
  'subs.wyzie.ru',
  'sub.wyzie.io',
  'subs.wyzie.io',
  'witanime.site',
  'cdn.witanime.site',
]);

function isAllowedSubtitleUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (ALLOWED_SUBTITLE_HOSTS.has(host)) return true;
    if (
      host.endsWith('.strem.io') ||
      host.endsWith('.opensubtitles.org') ||
      host.endsWith('.subdl.com') ||
      host.endsWith('.wyzie.ru') ||
      host.endsWith('.wyzie.io') ||
      host.endsWith('.witanime.site')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function scrubUrlSecrets(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase().endsWith('subdl.com')) {
      parsed.searchParams.delete('api_key');
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

const searchCache = new Map<string, { expiresAt: number; payload: { tracks: ProxySubtitleTrack[]; sourcesQueried: string[] } }>();
const fileCache = new Map<string, { expiresAt: number; bytes: Uint8Array; contentType: string }>();

function pruneCache<T extends { expiresAt: number }>(map: Map<string, T>, maxEntries: number) {
  const now = Date.now();
  for (const [k, v] of map) {
    if (v.expiresAt <= now) map.delete(k);
  }
  if (map.size > maxEntries) {
    const excess = map.size - maxEntries;
    let count = 0;
    for (const k of map.keys()) {
      map.delete(k);
      count++;
      if (count >= excess) break;
    }
  }
}

function scoreRelease(releaseText: string, formatHint = '', encodingHint = ''): number {
  const rel = `${releaseText} ${formatHint}`.toLowerCase();
  let score = 0;

  if (/\b(web-dl|webdl|webrip|web|nf|netflix|amzn|dsnp|atvp|hmax|crunchyroll|cr)\b/.test(rel) || rel.includes('web')) {
    score += 42;
  } else if (/\b(bluray|bdrip|brrip|remux)\b/.test(rel)) {
    score += 32;
  } else if (/\b(hdtv|dvd|hdrip)\b/.test(rel)) {
    score += 18;
  }

  if (/\b(cam|hdcam|ts|telesync|hdts|screener|dvdscr|tc)\b/.test(rel)) {
    score -= 60;
  }

  if (encodingHint.toUpperCase() === 'UTF-8') score += 5;
  return score;
}

function shortReleaseLabel(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim() || 'Arabic Subtitle';
  return clean.length > 52 ? `${clean.slice(0, 49)}…` : clean;
}

function wrapProxyFileUrl(cleanUrl: string, season: number, episode: number, absEpisode: number): string {
  const params = new URLSearchParams({ url: cleanUrl });
  if (season > 0) params.set('season', String(season));
  if (episode > 0) params.set('episode', String(episode));
  if (absEpisode > 0) params.set('absEpisode', String(absEpisode));
  return `/api/subtitles/file?${params.toString()}`;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 6500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function matchesRequestedEpisode(
  releaseText: string,
  itemSeason: number,
  itemEpisode: number,
  epFrom: number,
  epEnd: number,
  fullSeason: boolean,
  reqSeason: number,
  reqEpisode: number,
  absEpisode: number
): { match: boolean; boost: number } {
  const text = releaseText.toLowerCase();
  const candidates = Array.from(new Set([reqEpisode, absEpisode].filter((n) => n > 0)));

  // Explicit range in release name, e.g. "[1 ~ 61]", "1157 - 1180", "E1156~E1180"
  const rangeMatch = text.match(/(?:^|[\s\[(_\-e])(\d{1,4})\s*[~\-–]\s*[e]?(\d{1,4})(?:$|[\s\])_.\[])/i);
  if (rangeMatch) {
    const start = Number(rangeMatch[1]);
    const end = Number(rangeMatch[2]);
    if (start > 0 && end >= start && end - start <= 500 && start < 1900) {
      const hit = candidates.some((c) => c >= start && c <= end);
      return { match: hit, boost: hit ? 4 : -100 };
    }
  }

  // Exact SxxEyy or Exx or standalone episode number in release name
  for (const epNum of candidates) {
    const pad2 = String(epNum).padStart(2, '0');
    const padS = String(reqSeason).padStart(2, '0');
    const sxeRe = new RegExp(`(?:s0*${reqSeason}|${padS})\\s*[ex]\\s*0*${epNum}(?:[^0-9]|$)`, 'i');
    const exRe = new RegExp(`(?:^|[^a-z0-9])(?:ep?|episode)\\s*0*${epNum}(?:[^0-9]|$)`, 'i');
    const numTokenRe = new RegExp(`(?:^|[\\s.\\-_\\[(])0*${epNum}(?:$|[\\s.\\-_\\])])`, 'i');
    if (sxeRe.test(text) || exRe.test(text)) {
      return { match: true, boost: 24 };
    }
    if (epNum >= 10 && numTokenRe.test(text) && !text.includes(pad2 + 'p')) {
      return { match: true, boost: 18 };
    }
  }

  // Detect conflicting episode numbers in release title (e.g. "One Piece - 1126" or "S01E03" when requesting 1180)
  const explicitSxe = text.match(/s0*(\d+)\s*e0*(\d+)/i);
  if (explicitSxe) {
    const foundS = Number(explicitSxe[1]);
    const foundE = Number(explicitSxe[2]);
    if (foundS !== reqSeason || !candidates.includes(foundE)) {
      return { match: false, boost: -100 };
    }
  }

  const standaloneEp = text.match(/(?:^|[\s\-_\[])(?:ep?\.?\s*)?(\d{2,4})(?:[\s\-_\].\[]|$)/gi);
  if (standaloneEp && standaloneEp.length > 0) {
    const nums = standaloneEp
      .map((m) => Number(m.replace(/\D+/g, '')))
      .filter((n) => n > 0 && n !== 720 && n !== 1080 && n !== 2160 && n !== 264 && n !== 265 && !(n >= 1980 && n <= 2035));
    if (nums.length > 0 && !nums.some((n) => candidates.includes(n))) {
      return { match: false, boost: -100 };
    }
  }

  // Trust API metadata range when present
  if (fullSeason && epEnd > epFrom && epFrom > 0) {
    const hit = candidates.some((c) => c >= epFrom && c <= epEnd);
    return { match: hit && (!itemSeason || itemSeason === reqSeason), boost: hit ? 2 : -100 };
  }

  if (itemEpisode > 0 && !candidates.includes(itemEpisode)) {
    return { match: false, boost: -100 };
  }

  if (itemSeason > 0 && itemSeason !== reqSeason) {
    return { match: false, boost: -100 };
  }

  return { match: true, boost: 0 };
}

async function queryStremioOpenSubtitles(
  isMovie: boolean,
  imdbId: string,
  season: number,
  episode: number,
  absEpisode: number
): Promise<InternalSubtitleTrack[]> {
  const paths = isMovie
    ? [`movie/${encodeURIComponent(imdbId)}`]
    : Array.from(
        new Set([
          `series/${encodeURIComponent(imdbId)}:${season}:${episode}`,
          ...(absEpisode > 0 && absEpisode !== episode
            ? [`series/${encodeURIComponent(imdbId)}:1:${absEpisode}`]
            : []),
        ])
      );

  const out: InternalSubtitleTrack[] = [];
  for (const path of paths) {
    try {
      const res = await fetchWithTimeout(`https://opensubtitles-v3.strem.io/subtitles/${path}.json`, {}, 5500);
      if (!res.ok) continue;
      const data = (await res.json()) as { subtitles?: any[] };
      const rows = Array.isArray(data?.subtitles) ? data.subtitles : [];

      for (const item of rows) {
        const lang = String(item?.lang || '').toLowerCase();
        const rawUrl = String(item?.url || '');
        if ((lang !== 'ara' && lang !== 'ar') || !isAllowedSubtitleUrl(rawUrl)) continue;
        const cleanUrl = scrubUrlSecrets(rawUrl);
        const release = String(item?.movieReleaseName || item?.subtitleFileName || 'Arabic Subtitle').trim();
        const tag = [item?.releaseFormat, item?.releaseGroup].filter(Boolean).join(' · ');
        const score = scoreRelease(release, String(item?.releaseFormat || ''), String(item?.SubEncoding || '')) + 16;
        out.push({
          id: `osv3:${String(item?.id || cleanUrl)}`,
          label: tag ? `OpenSub · ${tag}` : 'OpenSubtitles',
          releaseName: shortReleaseLabel(release),
          url: wrapProxyFileUrl(cleanUrl, season, episode, absEpisode),
          rawUrl: cleanUrl,
          lang: 'ar',
          source: 'OpenSubtitles',
          qualityScore: score,
          isAi: false,
        });
      }
    } catch {
      // ignore individual path failure
    }
  }
  return out;
}

function titleWordsMatch(releaseText: string, titleQuery: string): boolean {
  const words = titleQuery
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'season', 'part', 'movie'].includes(w));
  if (words.length === 0) return true;
  const lower = releaseText.toLowerCase();
  const hits = words.filter((w) => lower.includes(w));
  return hits.length >= Math.min(2, words.length);
}

async function queryOpenSubtitlesRest(
  isMovie: boolean,
  imdbId: string,
  season: number,
  episode: number,
  absEpisode: number,
  titleQuery = ''
): Promise<InternalSubtitleTrack[]> {
  const numericImdb = imdbId.replace(/^tt/i, '').replace(/^0+/, '') || imdbId.replace(/^tt/i, '');
  if (!/^\d+$/.test(numericImdb)) return [];

  const endpoints: Array<{ url: string; fulltext: boolean }> = isMovie
    ? [
        {
          url: `https://rest.opensubtitles.org/search/imdbid-${encodeURIComponent(numericImdb)}/sublanguageid-ara`,
          fulltext: false,
        },
      ]
    : [
        {
          url: `https://rest.opensubtitles.org/search/episode-${episode}/imdbid-${encodeURIComponent(numericImdb)}/season-${season}/sublanguageid-ara`,
          fulltext: false,
        },
        ...(absEpisode > 0
          ? [
              {
                url: `https://rest.opensubtitles.org/search/episode-${absEpisode}/imdbid-${encodeURIComponent(numericImdb)}/sublanguageid-ara`,
                fulltext: false,
              },
            ]
          : []),
      ];

  const fetchEndpoint = async (endpoint: string): Promise<any[]> => {
    try {
      const res = await fetchWithTimeout(
        endpoint,
        {
          headers: {
            'User-Agent': 'TemporaryUserAgent',
            'X-User-Agent': 'TemporaryUserAgent',
          },
        },
        5500
      );
      if (!res.ok) return [];
      const rows = (await res.json()) as any[];
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  };

  let allRows: Array<{ item: any; fulltext: boolean }> = [];
  const primaryResults = await Promise.all(endpoints.map((ep) => fetchEndpoint(ep.url)));
  primaryResults.forEach((rows, idx) => {
    for (const item of rows) allRows.push({ item, fulltext: endpoints[idx].fulltext });
  });

  // Fallback for anime/series indexed without season tags or by absolute episode text
  if (!isMovie && allRows.length === 0) {
    const cleanTitle = titleQuery
      .replace(/[:\-–]\s*(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+|final\s+season)$/i, '')
      .trim();
    const targetEp = absEpisode > 0 ? absEpisode : episode;
    const fallbacks: Array<{ url: string; fulltext: boolean }> = [
      {
        url: `https://rest.opensubtitles.org/search/imdbid-${encodeURIComponent(numericImdb)}/sublanguageid-ara`,
        fulltext: false,
      },
    ];
    if (cleanTitle && targetEp > 0) {
      fallbacks.push({
        url: `https://rest.opensubtitles.org/search/query-${encodeURIComponent(`${cleanTitle} ${targetEp}`)}/sublanguageid-ara`,
        fulltext: true,
      });
    }
    const fallbackResults = await Promise.all(fallbacks.map((ep) => fetchEndpoint(ep.url)));
    fallbackResults.forEach((rows, idx) => {
      for (const item of rows) allRows.push({ item, fulltext: fallbacks[idx].fulltext });
    });
  }

  const out: InternalSubtitleTrack[] = [];
  for (const { item, fulltext } of allRows) {
    const rawUrl = String(item?.SubDownloadLink || '');
    const fmt = String(item?.SubFormat || '').toLowerCase();
    if (!rawUrl || !isAllowedSubtitleUrl(rawUrl)) continue;
    if (fmt && !['srt', 'vtt', 'ass', 'ssa', 'sub'].includes(fmt)) continue;
    const cleanUrl = scrubUrlSecrets(rawUrl);
    const release = String(item?.MovieReleaseName || item?.SubFileName || 'Arabic Subtitle').trim();
    const combinedMeta = `${release} ${item?.SubFileName || ''}`;

    let epBoost = 0;
    if (!isMovie) {
      if (fulltext && titleQuery && !titleWordsMatch(`${combinedMeta} ${item?.MovieName || ''}`, titleQuery)) {
        continue;
      }
      const check = matchesRequestedEpisode(
        combinedMeta,
        Number(item?.SeriesSeason) || 0,
        Number(item?.SeriesEpisode) || 0,
        0,
        0,
        false,
        season,
        episode,
        absEpisode
      );
      if (!check.match) continue;
      epBoost = check.boost;
    }

    const score = scoreRelease(release, fmt, String(item?.SubEncoding || '')) + 16 + epBoost;
    const fmtTag = fmt ? fmt.toUpperCase() : 'SRT';
    out.push({
      id: `osrest:${String(item?.IDSubtitleFile || cleanUrl)}`,
      label: `OpenSub REST · ${fmtTag}`,
      releaseName: shortReleaseLabel(release),
      url: wrapProxyFileUrl(cleanUrl, season, episode, absEpisode),
      rawUrl: cleanUrl,
      lang: 'ar',
      source: 'OpenSubtitles REST',
      qualityScore: score,
      isAi: false,
    });
  }
  return out.slice(0, 14);
}

async function querySubDL(
  apiKey: string | undefined,
  isMovie: boolean,
  imdbId: string,
  tmdbId: string,
  season: number,
  episode: number,
  absEpisode: number
): Promise<InternalSubtitleTrack[]> {
  const key = String(apiKey || '').trim();
  if (!key) return [];

  const runQuery = async (idMode: 'imdb_id' | 'tmdb_id', idVal: string) => {
    const params = new URLSearchParams({
      api_key: key,
      [idMode]: idVal,
      languages: 'AR',
      type: isMovie ? 'movie' : 'tv',
      subs_per_page: '16',
    });
    if (!isMovie) {
      params.set('season_number', String(season));
      params.set('episode_number', String(episode));
    }
    const res = await fetchWithTimeout(`https://api.subdl.com/api/v1/subtitles?${params.toString()}`);
    if (!res.ok) return [] as any[];
    const data = (await res.json()) as { status?: boolean; subtitles?: any[] };
    return data?.status && Array.isArray(data.subtitles) ? data.subtitles : [];
  };

  let rawRows = await runQuery('imdb_id', imdbId);
  if (rawRows.length === 0 && /^\d+$/.test(tmdbId)) {
    rawRows = await runQuery('tmdb_id', tmdbId);
  }

  const out: InternalSubtitleTrack[] = [];
  for (const item of rawRows) {
    const relPath = String(item?.url || '').trim();
    if (!relPath) continue;
    const fullUrl = relPath.startsWith('http')
      ? relPath
      : `https://dl.subdl.com${relPath.startsWith('/') ? '' : '/'}${relPath}`;
    if (!isAllowedSubtitleUrl(fullUrl)) continue;
    const cleanUrl = scrubUrlSecrets(fullUrl);
    const release = String(item?.release_name || item?.name || 'SubDL Arabic').trim();

    let epBoost = 0;
    if (!isMovie) {
      const check = matchesRequestedEpisode(
        `${release} ${item?.name || ''}`,
        Number(item?.season) || 0,
        Number(item?.episode) || 0,
        Number(item?.episode_from) || 0,
        Number(item?.episode_end) || 0,
        Boolean(item?.full_season),
        season,
        episode,
        absEpisode
      );
      if (!check.match) continue;
      epBoost = check.boost;
    }

    const score = scoreRelease(release, '', 'UTF-8') + 18 + epBoost;
    out.push({
      id: `subdl:${cleanUrl}`,
      label: 'SubDL · AR',
      releaseName: shortReleaseLabel(release),
      url: wrapProxyFileUrl(cleanUrl, season, episode, absEpisode),
      rawUrl: cleanUrl,
      lang: 'ar',
      source: 'SubDL',
      qualityScore: score,
      isAi: false,
    });
  }
  return out;
}

async function queryWyzie(
  apiKey: string | undefined,
  isMovie: boolean,
  imdbId: string,
  season: number,
  episode: number,
  absEpisode: number
): Promise<InternalSubtitleTrack[]> {
  const key = String(apiKey || '').trim();
  if (!key) return [];

  const params = new URLSearchParams({
    id: imdbId,
    language: 'ar',
    key,
  });
  if (!isMovie) {
    params.set('season', String(season));
    params.set('episode', String(episode));
  }

  const res = await fetchWithTimeout(`https://sub.wyzie.ru/search?${params.toString()}`);
  if (!res.ok) return [];
  const rows = (await res.json()) as any[];
  if (!Array.isArray(rows)) return [];

  const out: InternalSubtitleTrack[] = [];
  for (const item of rows) {
    const rawUrl = String(item?.url || '').trim();
    if (!rawUrl || !isAllowedSubtitleUrl(rawUrl)) continue;
    const cleanUrl = scrubUrlSecrets(rawUrl);
    const isAi = Boolean(item?.ai || item?.machine || String(item?.source || '').toLowerCase() === 'ai');
    const release = String(item?.release || item?.display || 'Wyzie Arabic').trim();
    const fmt = String(item?.format || 'srt').toUpperCase();
    const baseScore = scoreRelease(release, fmt, String(item?.encoding || ''));
    const score = isAi ? baseScore - 18 : baseScore + 14;
    out.push({
      id: `wyzie:${String(item?.id || cleanUrl)}`,
      label: isAi ? `Wyzie AI · ${fmt}` : `Wyzie · ${fmt}`,
      releaseName: shortReleaseLabel(isAi ? `${release} (AI translated)` : release),
      url: wrapProxyFileUrl(cleanUrl, season, episode, absEpisode),
      rawUrl: cleanUrl,
      lang: 'ar',
      source: 'Wyzie',
      qualityScore: score,
      isAi,
    });
  }
  return out;
}

function readUint16LE(buf: Uint8Array, offset: number): number {
  return buf[offset] | (buf[offset + 1] << 8);
}

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset] |
      (buf[offset + 1] << 8) |
      (buf[offset + 2] << 16) |
      (buf[offset + 3] << 24)) >>>
    0
  );
}

interface ZipSubCandidate {
  name: string;
  method: number;
  dataStart: number;
  dataEnd: number;
  score: number;
}

function scoreZipEntryName(fullName: string, season: number, episode: number, absEpisode: number): number {
  const lower = fullName.toLowerCase();
  const base = lower.split('/').pop() || lower;
  let score = 0;

  if (/\.(srt|vtt)$/i.test(base)) score += 6;
  else if (/\.(ass|ssa)$/i.test(base)) score += 3;

  if (/(?:^|[\s._\-\[])(ar|ara|arabic)(?:$|[\s._\-\]])/i.test(base)) score += 14;
  if (/\b(forced|signs|songs|sdh)\b/i.test(base)) score -= 18;

  const targets = Array.from(new Set([episode, absEpisode].filter((n) => n > 0)));
  if (targets.length > 0) {
    let matchedTarget = false;
    for (const ep of targets) {
      const sPad = String(Math.max(1, season)).padStart(2, '0');
      const ePad2 = String(ep).padStart(2, '0');
      const sxeRe = new RegExp(`(?:s0*${season}|${sPad})\\s*[ex]\\s*0*${ep}(?:[^0-9]|$)`, 'i');
      const exRe = new RegExp(`(?:^|[^a-z0-9])(?:ep?|episode)\\s*0*${ep}(?:[^0-9]|$)`, 'i');
      const numRe = new RegExp(`(?:^|[\\s.\\-_\\[(])0*${ep}(?:$|[\\s.\\-_\\])])`, 'i');
      if (sxeRe.test(base)) {
        score += 140;
        matchedTarget = true;
        break;
      }
      if (exRe.test(base) || numRe.test(base)) {
        score += 110;
        matchedTarget = true;
        break;
      }
      if (base.includes(ePad2) && ep < 100) {
        score += 40;
      }
    }
    if (!matchedTarget) {
      // Penalize entries that clearly carry another episode number
      const otherSxe = base.match(/s\d+\s*e(\d+)/i);
      const otherEp = base.match(/(?:^|[\s\-_\[])(?:ep?\.?\s*)?(\d{2,4})(?:[\s\-_\].\[]|$)/i);
      if (otherSxe && !targets.includes(Number(otherSxe[1]))) score -= 120;
      else if (otherEp && !targets.includes(Number(otherEp[1]))) score -= 90;
    }
  }

  return score;
}

function collectZipCandidates(
  zipBytes: Uint8Array,
  season: number,
  episode: number,
  absEpisode: number
): ZipSubCandidate[] {
  const decoder = new TextDecoder('utf-8');
  const candidates: ZipSubCandidate[] = [];

  // 1. Parse Central Directory (PK\x01\x02) — works even when Local Headers use flags & 0x08 data descriptors
  let eocdOffset = -1;
  const minSearch = Math.max(0, zipBytes.length - 65558);
  for (let i = zipBytes.length - 22; i >= minSearch; i--) {
    if (readUint32LE(zipBytes, i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset !== -1) {
    const cdSize = readUint32LE(zipBytes, eocdOffset + 12);
    const cdOffset = readUint32LE(zipBytes, eocdOffset + 16);
    if (cdOffset < zipBytes.length && cdOffset + cdSize <= zipBytes.length) {
      let ptr = cdOffset;
      const cdEnd = cdOffset + cdSize;
      while (ptr + 46 <= cdEnd) {
        if (readUint32LE(zipBytes, ptr) !== 0x02014b50) break;
        const method = readUint16LE(zipBytes, ptr + 10);
        const compressedSize = readUint32LE(zipBytes, ptr + 20);
        const nameLen = readUint16LE(zipBytes, ptr + 28);
        const extraLen = readUint16LE(zipBytes, ptr + 30);
        const commentLen = readUint16LE(zipBytes, ptr + 32);
        const localOffset = readUint32LE(zipBytes, ptr + 42);
        const name = decoder.decode(zipBytes.subarray(ptr + 46, ptr + 46 + nameLen));
        ptr += 46 + nameLen + extraLen + commentLen;

        if (!/\.(srt|vtt|ass|ssa)$/i.test(name) || name.startsWith('__MACOSX') || compressedSize === 0) {
          continue;
        }
        if ((method !== 0 && method !== 8) || localOffset + 30 > zipBytes.length) continue;
        if (readUint32LE(zipBytes, localOffset) !== 0x04034b50) continue;

        const lNameLen = readUint16LE(zipBytes, localOffset + 26);
        const lExtraLen = readUint16LE(zipBytes, localOffset + 28);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > zipBytes.length) continue;

        candidates.push({
          name,
          method,
          dataStart,
          dataEnd,
          score: scoreZipEntryName(name, season, episode, absEpisode),
        });
      }
    }
  }

  // 2. Fallback: scan Local File Headers (PK\x03\x04) if Central Directory wasn't readable
  if (candidates.length === 0) {
    let offset = 0;
    while (offset + 30 <= zipBytes.length) {
      if (readUint32LE(zipBytes, offset) !== 0x04034b50) break;
      const flags = readUint16LE(zipBytes, offset + 6);
      const method = readUint16LE(zipBytes, offset + 8);
      const compressedSize = readUint32LE(zipBytes, offset + 18);
      const nameLen = readUint16LE(zipBytes, offset + 26);
      const extraLen = readUint16LE(zipBytes, offset + 28);
      const dataStart = offset + 30 + nameLen + extraLen;
      if (dataStart > zipBytes.length) break;
      const name = decoder.decode(zipBytes.subarray(offset + 30, offset + 30 + nameLen));
      if ((flags & 0x08) !== 0 && compressedSize === 0) break;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > zipBytes.length) break;

      if (/\.(srt|vtt|ass|ssa)$/i.test(name) && !name.startsWith('__MACOSX') && (method === 0 || method === 8)) {
        candidates.push({
          name,
          method,
          dataStart,
          dataEnd,
          score: scoreZipEntryName(name, season, episode, absEpisode),
        });
      }
      offset = dataEnd;
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

const MAX_DECOMPRESSED_SUBTITLE_BYTES = 8 * 1024 * 1024;

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function extractMatchingSubtitleFromZip(
  zipBytes: Uint8Array,
  season: number,
  episode: number,
  absEpisode: number
): Promise<Uint8Array | null> {
  const candidates = collectZipCandidates(zipBytes, season, episode, absEpisode);
  for (const entry of candidates) {
    const slice = zipBytes.subarray(entry.dataStart, entry.dataEnd);
    if (entry.method === 0) {
      if (slice.byteLength > MAX_DECOMPRESSED_SUBTITLE_BYTES) continue;
      return slice;
    }
    try {
      const stream = new Blob([new Uint8Array(slice)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const inflated = await readStreamWithLimit(stream, MAX_DECOMPRESSED_SUBTITLE_BYTES);
      if (inflated) return inflated;
    } catch {
      // try next candidate
    }
  }
  return null;
}

export async function handleSubtitleSearchRequest(url: URL, env: ProxySubtitleEnv): Promise<Response> {
  const imdbId = String(url.searchParams.get('imdbId') || '').trim();
  const tmdbId = String(url.searchParams.get('tmdbId') || '').trim();
  const titleQuery = String(url.searchParams.get('title') || '').trim();
  const witanimeSlug = String(url.searchParams.get('witanimeSlug') || '').trim();
  const typeParam = String(url.searchParams.get('type') || 'movie').toLowerCase();
  const isMovie = typeParam === 'movie';
  const isAnime = typeParam === 'anime' || Boolean(witanimeSlug);
  const season = Math.max(1, Number(url.searchParams.get('season')) || 1);
  const episode = Math.max(1, Number(url.searchParams.get('episode')) || 1);
  const absEpisode = Math.max(0, Number(url.searchParams.get('absEpisode')) || 0);
  const hasValidImdb = /^tt\d+$/.test(imdbId);
  const shouldQueryWitAnime = Boolean(witanimeSlug || (isAnime && titleQuery));

  if (!hasValidImdb && !shouldQueryWitAnime) {
    return Response.json(
      { error: 'Valid imdbId (e.g. tt0816692) or anime title/slug is required.' },
      { status: 400, headers: SUBTITLE_FILE_CORS_HEADERS }
    );
  }

  const cacheKey = `${typeParam}:${imdbId}:${tmdbId}:${witanimeSlug}:${season}:${episode}:${absEpisode}:${titleQuery.toLowerCase()}:${Boolean(env.SUBDL_API_KEY)}:${Boolean(env.WYZIE_API_KEY)}`;
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return Response.json(cached.payload, {
      headers: {
        ...SUBTITLE_FILE_CORS_HEADERS,
        'Cache-Control': 'public, max-age=600',
      },
    });
  }

  const sourcesQueried: string[] = [];
  if (hasValidImdb) {
    sourcesQueried.push('OpenSubtitles', 'OpenSubtitles REST');
    if (env.SUBDL_API_KEY) sourcesQueried.push('SubDL');
    if (env.WYZIE_API_KEY) sourcesQueried.push('Wyzie');
  }
  if (shouldQueryWitAnime) {
    sourcesQueried.push('WitAnime');
  }

  const jobs: Promise<InternalSubtitleTrack[]>[] = [];
  if (hasValidImdb) {
    jobs.push(
      queryStremioOpenSubtitles(isMovie, imdbId, season, episode, absEpisode),
      queryOpenSubtitlesRest(isMovie, imdbId, season, episode, absEpisode, titleQuery),
      querySubDL(env.SUBDL_API_KEY, isMovie, imdbId, tmdbId, season, episode, absEpisode),
      queryWyzie(env.WYZIE_API_KEY, isMovie, imdbId, season, episode, absEpisode)
    );
  }
  if (shouldQueryWitAnime) {
    jobs.push(
      (async () => {
        let rows: Awaited<ReturnType<typeof queryWitAnimeSubtitleTracks>> = [];
        const selfOrigin = env.requestOrigin || (url.protocol === 'https:' ? url.origin : undefined);
        const relayOrigins = resolveRelayOrigins(env.WITANIME_RELAY_URL, selfOrigin);
        for (const relayOrigin of relayOrigins) {
          try {
            const qp = new URLSearchParams();
            if (witanimeSlug) qp.set('slug', witanimeSlug);
            if (titleQuery) qp.set('title', titleQuery);
            qp.set('episode', String(absEpisode || episode));
            const relayRes = await fetchWithTimeout(
              `${relayOrigin}/api/witanime/sources?${qp.toString()}`,
              { headers: { Accept: 'application/json' } },
              6000
            );
            if (!relayRes.ok) continue;
            const json = (await relayRes.json()) as {
              slug?: string;
              episode?: number;
              subtitleTracks?: Array<{ label?: string; url?: string }>;
            };
            if (Array.isArray(json?.subtitleTracks) && json.subtitleTracks.length > 0) {
              rows = json.subtitleTracks
                .filter((t) => t?.url && isAllowedSubtitleUrl(t.url))
                .map((t, idx) => ({
                  id: `witanime:${json.slug || witanimeSlug || 'ep'}:${json.episode || episode}:${idx}`,
                  label: t.label || 'WitAnime · العربية',
                  releaseName: `${json.slug || titleQuery || 'WitAnime'} Ep ${json.episode || episode} (WitAnime)`,
                  url: String(t.url),
                  rawUrl: String(t.url),
                  lang: 'ar' as const,
                  source: 'WitAnime' as const,
                  qualityScore: 80 - idx,
                  isAi: false as const,
                }));
              if (rows.length > 0) break;
            }
          } catch {
            // try next relay or fall through to local WitAnime subtitle query
          }
        }
        if (rows.length === 0) {
          rows = await queryWitAnimeSubtitleTracks({
            title: titleQuery,
            slug: witanimeSlug,
            episode: absEpisode || episode,
          });
        }
        return rows
          .filter((r) => isAllowedSubtitleUrl(r.rawUrl))
          .map((r) => ({
            ...r,
            url: wrapProxyFileUrl(r.rawUrl, season, episode, absEpisode),
          }));
      })()
    );
  }

  const settled = await Promise.allSettled(jobs);

  const combined: InternalSubtitleTrack[] = [];
  for (const res of settled) {
    if (res.status === 'fulfilled' && res.value.length > 0) {
      combined.push(...res.value);
    }
  }

  combined.sort((a, b) => b.qualityScore - a.qualityScore);

  const seenRawUrl = new Set<string>();
  const seenRelease = new Set<string>();
  const sourceCounts = new Map<string, number>();
  const deduped: InternalSubtitleTrack[] = [];
  const overflow: InternalSubtitleTrack[] = [];

  for (const track of combined) {
    if (seenRawUrl.has(track.rawUrl)) continue;
    const relKey = track.releaseName.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, '');
    if (relKey.length > 10 && seenRelease.has(`${track.source}:${relKey}`)) continue;
    seenRawUrl.add(track.rawUrl);
    if (relKey.length > 10) seenRelease.add(`${track.source}:${relKey}`);

    const countForSource = sourceCounts.get(track.source) || 0;
    if (countForSource < 6) {
      sourceCounts.set(track.source, countForSource + 1);
      deduped.push(track);
    } else {
      overflow.push(track);
    }
  }

  for (const track of overflow) {
    if (deduped.length >= 24) break;
    deduped.push(track);
  }

  const finalTracks = deduped.slice(0, 24);
  finalTracks.sort((a, b) => b.qualityScore - a.qualityScore);

  const publicTracks: ProxySubtitleTrack[] = finalTracks.map(({ rawUrl: _rawUrl, ...track }, idx) => ({
    ...track,
    label: `Track ${idx + 1} · ${track.label}`,
  }));

  const payload = { tracks: publicTracks, sourcesQueried };
  searchCache.set(cacheKey, {
    expiresAt: Date.now() + 10 * 60 * 1000,
    payload,
  });
  pruneCache(searchCache, 180);

  return Response.json(payload, {
    headers: {
      ...SUBTITLE_FILE_CORS_HEADERS,
      'Cache-Control': 'public, max-age=600',
    },
  });
}

function decodeSubtitleBytesServer(bytes: Uint8Array): string {
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder('utf-16le', { fatal: false }).decode(bytes.subarray(2));
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be', { fatal: false }).decode(bytes.subarray(2));
    }
  }
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const arabicMatches = utf8.match(/[\u0600-\u06FF]/g)?.length ?? 0;
  const replacementMatches = utf8.match(/\uFFFD/g)?.length ?? 0;
  if (replacementMatches > 2 || arabicMatches === 0) {
    try {
      const cp1256 = new TextDecoder('windows-1256', { fatal: false }).decode(bytes);
      const cpArabic = cp1256.match(/[\u0600-\u06FF]/g)?.length ?? 0;
      if (cpArabic > arabicMatches) return cp1256;
    } catch {
      // ignore unsupported encoding
    }
  }
  return utf8;
}

export function formatVttTimestamp(sec: number): string {
  const safeSec = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  const totalMs = Math.round(safeSec * 1000);
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function parseAssTimeServer(raw: string): number {
  const m = raw.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!m) return NaN;
  const frac = m[4] ? Number(`0.${m[4].padEnd(3, '0').slice(0, 3)}`) : 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac;
}

function convertSubtitleBytesToWebVtt(bytes: Uint8Array): Uint8Array {
  const text = decodeSubtitleBytesServer(bytes)
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  if (/^WEBVTT\b/i.test(text.trimStart())) {
    return new TextEncoder().encode(text);
  }

  // ASS / SSA conversion
  if (/\[Script Info\]/i.test(text) || /^Dialogue:/im.test(text)) {
    const lines = text.split('\n');
    let textIdx = 9;
    let startIdx = 1;
    let endIdx = 2;
    const cues: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (line.toLowerCase().startsWith('format:')) {
        const cols = line
          .slice(7)
          .split(',')
          .map((c) => c.trim().toLowerCase());
        const si = cols.indexOf('start');
        const ei = cols.indexOf('end');
        const ti = cols.indexOf('text');
        if (si !== -1 && ei !== -1 && ti !== -1) {
          startIdx = si;
          endIdx = ei;
          textIdx = ti;
        }
        continue;
      }
      if (!line.toLowerCase().startsWith('dialogue:')) continue;
      const body = line.slice(9).trim();
      const parts: string[] = [];
      let cursor = 0;
      for (let i = 0; i < textIdx; i++) {
        const comma = body.indexOf(',', cursor);
        if (comma === -1) break;
        parts.push(body.slice(cursor, comma));
        cursor = comma + 1;
      }
      parts.push(body.slice(cursor));
      if (parts.length <= textIdx) continue;
      const startSec = parseAssTimeServer(parts[startIdx] || '');
      const endSec = parseAssTimeServer(parts[endIdx] || '');
      if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) continue;
      const cleaned = (parts[textIdx] || '')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/g, '\n')
        .replace(/\\n/g, '\n')
        .replace(/\\h/g, ' ')
        .trim();
      if (!cleaned) continue;
      cues.push(`${formatVttTimestamp(startSec)} --> ${formatVttTimestamp(endSec)}\n${cleaned}`);
    }

    return new TextEncoder().encode(`WEBVTT\n\n${cues.join('\n\n')}\n`);
  }

  // SRT -> WEBVTT conversion
  const blocks = text.split(/\n{2,}/);
  const vttBlocks: string[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd());
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue;
    const timing = lines[timeIdx].replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2').replace(/(\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    const content = lines
      .slice(timeIdx + 1)
      .join('\n')
      .replace(/\{\\an?\d+\}/gi, '')
      .trim();
    if (!content) continue;
    vttBlocks.push(`${timing}\n${content}`);
  }
  return new TextEncoder().encode(`WEBVTT\n\n${vttBlocks.join('\n\n')}\n`);
}

const SUBTITLE_FILE_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

export async function handleSubtitleFileRequest(url: URL, env?: ProxySubtitleEnv): Promise<Response> {
  const targetUrl = String(url.searchParams.get('url') || '').trim();
  const season = Math.max(0, Number(url.searchParams.get('season')) || 0);
  const episode = Math.max(0, Number(url.searchParams.get('episode')) || 0);
  const absEpisode = Math.max(0, Number(url.searchParams.get('absEpisode')) || 0);
  const wantVtt = url.searchParams.get('format') === 'vtt';

  if (!targetUrl || !isAllowedSubtitleUrl(targetUrl)) {
    return Response.json({ error: 'Blocked or invalid subtitle URL.' }, { status: 403, headers: SUBTITLE_FILE_CORS_HEADERS });
  }

  let fetchUrl = targetUrl;
  try {
    const parsed = new URL(targetUrl);
    if (parsed.hostname.toLowerCase() === 'dl.subdl.com' && env?.SUBDL_API_KEY && !parsed.searchParams.has('api_key')) {
      parsed.searchParams.set('api_key', env.SUBDL_API_KEY);
      fetchUrl = parsed.toString();
    }
  } catch {
    // keep targetUrl
  }

  const cacheKey = `${targetUrl}|s=${season}|e=${episode}|a=${absEpisode}|vtt=${wantVtt ? 1 : 0}`;
  const cached = fileCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return new Response(new Uint8Array(cached.bytes), {
      status: 200,
      headers: {
        ...SUBTITLE_FILE_CORS_HEADERS,
        'Content-Type': cached.contentType,
        'Cache-Control': 'public, max-age=1800',
      },
    });
  }

  let upstream: Response | null = null;
  try {
    upstream = await fetchWithTimeout(
      fetchUrl,
      {
        headers: {
          'User-Agent': 'TemporaryUserAgent',
        },
      },
      8000
    );
  } catch {
    upstream = null;
  }

  const isWitAnimeHost = (() => {
    try {
      const h = new URL(fetchUrl).hostname.toLowerCase();
      return h === 'witanime.site' || h.endsWith('.witanime.site');
    } catch {
      return false;
    }
  })();

  if ((!upstream || upstream.status === 403 || upstream.status === 401) && isWitAnimeHost && env?.WITANIME_RELAY_URL) {
    const selfOrigin = env.requestOrigin || (url.protocol === 'https:' ? url.origin : undefined);
    const relayOrigins = resolveRelayOrigins(env.WITANIME_RELAY_URL, selfOrigin);
    for (const relayOrigin of relayOrigins) {
      try {
        const relayed = await fetchWithTimeout(
          `${relayOrigin}/api/subtitles/file${url.search}`,
          { headers: { Accept: '*/*' } },
          8000
        );
        if (relayed.ok) {
          if (upstream?.body) {
            await upstream.body.cancel().catch(() => {});
          }
          upstream = relayed;
          break;
        }
      } catch {
        // try next relay
      }
    }
  }

  if (!upstream) {
    return Response.json({ error: 'Upstream subtitle request timed out.' }, { status: 504, headers: SUBTITLE_FILE_CORS_HEADERS });
  }

  if (!upstream.ok) {
    return Response.json(
      { error: `Upstream returned ${upstream.status}` },
      { status: upstream.status === 404 ? 404 : 502, headers: SUBTITLE_FILE_CORS_HEADERS }
    );
  }

  const rawBuf = new Uint8Array(await upstream.arrayBuffer());
  if (rawBuf.byteLength > 6 * 1024 * 1024) {
    return Response.json({ error: 'Subtitle file exceeds size limit.' }, { status: 413, headers: SUBTITLE_FILE_CORS_HEADERS });
  }

  let outBytes: Uint8Array = rawBuf;

  // Detect gzip magic bytes (0x1f 0x8b) or .gz URL
  if ((rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b) || /\.gz(?:$|\?)/i.test(targetUrl)) {
    try {
      const gunzip = new Blob([new Uint8Array(rawBuf)]).stream().pipeThrough(new DecompressionStream('gzip'));
      const inflated = await readStreamWithLimit(gunzip, MAX_DECOMPRESSED_SUBTITLE_BYTES);
      if (!inflated) {
        return Response.json({ error: 'Decompressed subtitle exceeds size limit.' }, { status: 413, headers: SUBTITLE_FILE_CORS_HEADERS });
      }
      outBytes = inflated;
    } catch {
      return Response.json({ error: 'Failed to decompress gzip subtitle.' }, { status: 502, headers: SUBTITLE_FILE_CORS_HEADERS });
    }
  } else if (
    (rawBuf.length >= 4 && rawBuf[0] === 0x50 && rawBuf[1] === 0x4b && rawBuf[2] === 0x03 && rawBuf[3] === 0x04) ||
    /\.zip(?:$|\?)/i.test(targetUrl)
  ) {
    const extracted = await extractMatchingSubtitleFromZip(rawBuf, season, episode, absEpisode);
    if (!extracted) {
      return Response.json({ error: 'No subtitle file found inside archive.' }, { status: 422, headers: SUBTITLE_FILE_CORS_HEADERS });
    }
    outBytes = new Uint8Array(extracted);
  }

  if (outBytes.byteLength > 200 * 1024) {
    // Strip UUencoded [Fonts], [Graphics], and [Aegisub Extradata] blocks from large ASS scripts
    // Only touch ASCII/UTF-8 ASS files (skip UTF-16 BOMs so encoding stays intact)
    const isUtf16 =
      outBytes.length >= 2 &&
      ((outBytes[0] === 0xff && outBytes[1] === 0xfe) || (outBytes[0] === 0xfe && outBytes[1] === 0xff));
    if (!isUtf16) {
      const head = new TextDecoder('utf-8', { fatal: false }).decode(outBytes.subarray(0, 512));
      if (/\[Script Info\]|^Dialogue:/im.test(head)) {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(outBytes);
        const stripped = text.replace(
          /^\[(?:Fonts|Graphics|Aegisub Extradata)\][\s\S]*?(?=^\[(?:Script Info|Aegisub Project Garbage|V4\+? Styles|Events)\]|(?![\s\S]))/gim,
          ''
        );
        if (stripped.length < text.length) {
          outBytes = new TextEncoder().encode(stripped);
        }
      }
    }
  }

  if (wantVtt) {
    outBytes = convertSubtitleBytesToWebVtt(outBytes);
  }

  const contentType = wantVtt ? 'text/vtt; charset=utf-8' : 'text/plain; charset=utf-8';
  fileCache.set(cacheKey, {
    expiresAt: Date.now() + 30 * 60 * 1000,
    bytes: outBytes,
    contentType,
  });
  pruneCache(fileCache, 160);

  return new Response(new Uint8Array(outBytes), {
    status: 200,
    headers: {
      ...SUBTITLE_FILE_CORS_HEADERS,
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=1800',
    },
  });
}
