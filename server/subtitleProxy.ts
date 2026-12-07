export interface ProxySubtitleEnv {
  SUBDL_API_KEY?: string;
  WYZIE_API_KEY?: string;
}

export interface ProxySubtitleTrack {
  id: string;
  label: string;
  releaseName: string;
  url: string;
  lang: 'ar';
  source: 'OpenSubtitles' | 'OpenSubtitles REST' | 'SubDL' | 'Wyzie';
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
      host.endsWith('.wyzie.io')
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
  const path = isMovie
    ? `movie/${encodeURIComponent(imdbId)}`
    : `series/${encodeURIComponent(imdbId)}:${season}:${episode}`;
  const res = await fetchWithTimeout(`https://opensubtitles-v3.strem.io/subtitles/${path}.json`);
  if (!res.ok) return [];
  const data = (await res.json()) as { subtitles?: any[] };
  const rows = Array.isArray(data?.subtitles) ? data.subtitles : [];

  const out: InternalSubtitleTrack[] = [];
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
  return out;
}

async function queryOpenSubtitlesRest(
  isMovie: boolean,
  imdbId: string,
  season: number,
  episode: number,
  absEpisode: number
): Promise<InternalSubtitleTrack[]> {
  const numericImdb = imdbId.replace(/^tt/i, '').replace(/^0+/, '') || imdbId.replace(/^tt/i, '');
  if (!/^\d+$/.test(numericImdb)) return [];

  const endpoint = isMovie
    ? `https://rest.opensubtitles.org/search/imdbid-${encodeURIComponent(numericImdb)}/sublanguageid-ara`
    : `https://rest.opensubtitles.org/search/episode-${episode}/imdbid-${encodeURIComponent(numericImdb)}/season-${season}/sublanguageid-ara`;

  const res = await fetchWithTimeout(endpoint, {
    headers: {
      'User-Agent': 'TemporaryUserAgent',
      'X-User-Agent': 'TemporaryUserAgent',
    },
  });
  if (!res.ok) return [];
  const rows = (await res.json()) as any[];
  if (!Array.isArray(rows)) return [];

  const out: InternalSubtitleTrack[] = [];
  for (const item of rows) {
    const rawUrl = String(item?.SubDownloadLink || '');
    const fmt = String(item?.SubFormat || '').toLowerCase();
    if (!rawUrl || !isAllowedSubtitleUrl(rawUrl)) continue;
    if (fmt && !['srt', 'vtt', 'ass', 'ssa', 'sub'].includes(fmt)) continue;
    const cleanUrl = scrubUrlSecrets(rawUrl);
    const release = String(item?.MovieReleaseName || item?.SubFileName || 'Arabic Subtitle').trim();
    const score = scoreRelease(release, fmt, String(item?.SubEncoding || '')) + 16;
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
  return out.slice(0, 12);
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

async function extractMatchingSubtitleFromZip(
  zipBytes: Uint8Array,
  season: number,
  episode: number,
  absEpisode: number
): Promise<Uint8Array | null> {
  const candidates = collectZipCandidates(zipBytes, season, episode, absEpisode);
  for (const entry of candidates) {
    const slice = zipBytes.subarray(entry.dataStart, entry.dataEnd);
    if (entry.method === 0) return slice;
    try {
      const stream = new Blob([new Uint8Array(slice)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      // try next candidate
    }
  }
  return null;
}

export async function handleSubtitleSearchRequest(url: URL, env: ProxySubtitleEnv): Promise<Response> {
  const imdbId = String(url.searchParams.get('imdbId') || '').trim();
  const tmdbId = String(url.searchParams.get('tmdbId') || '').trim();
  const typeParam = String(url.searchParams.get('type') || 'movie').toLowerCase();
  const isMovie = typeParam === 'movie';
  const season = Math.max(1, Number(url.searchParams.get('season')) || 1);
  const episode = Math.max(1, Number(url.searchParams.get('episode')) || 1);
  const absEpisode = Math.max(0, Number(url.searchParams.get('absEpisode')) || 0);

  if (!/^tt\d+$/.test(imdbId)) {
    return Response.json({ error: 'Valid imdbId (e.g. tt0816692) is required.' }, { status: 400 });
  }

  const cacheKey = `${isMovie ? 'm' : 's'}:${imdbId}:${tmdbId}:${season}:${episode}:${absEpisode}:${Boolean(env.SUBDL_API_KEY)}:${Boolean(env.WYZIE_API_KEY)}`;
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return Response.json(cached.payload, {
      headers: { 'Cache-Control': 'public, max-age=600' },
    });
  }

  const sourcesQueried = ['OpenSubtitles', 'OpenSubtitles REST'];
  if (env.SUBDL_API_KEY) sourcesQueried.push('SubDL');
  if (env.WYZIE_API_KEY) sourcesQueried.push('Wyzie');

  const settled = await Promise.allSettled([
    queryStremioOpenSubtitles(isMovie, imdbId, season, episode, absEpisode),
    queryOpenSubtitlesRest(isMovie, imdbId, season, episode, absEpisode),
    querySubDL(env.SUBDL_API_KEY, isMovie, imdbId, tmdbId, season, episode, absEpisode),
    queryWyzie(env.WYZIE_API_KEY, isMovie, imdbId, season, episode, absEpisode),
  ]);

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
    headers: { 'Cache-Control': 'public, max-age=600' },
  });
}

export async function handleSubtitleFileRequest(url: URL, env?: ProxySubtitleEnv): Promise<Response> {
  const targetUrl = String(url.searchParams.get('url') || '').trim();
  const season = Math.max(0, Number(url.searchParams.get('season')) || 0);
  const episode = Math.max(0, Number(url.searchParams.get('episode')) || 0);
  const absEpisode = Math.max(0, Number(url.searchParams.get('absEpisode')) || 0);

  if (!targetUrl || !isAllowedSubtitleUrl(targetUrl)) {
    return Response.json({ error: 'Blocked or invalid subtitle URL.' }, { status: 403 });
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

  const cacheKey = `${targetUrl}|s=${season}|e=${episode}|a=${absEpisode}`;
  const cached = fileCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return new Response(new Uint8Array(cached.bytes), {
      status: 200,
      headers: {
        'Content-Type': cached.contentType,
        'Cache-Control': 'public, max-age=1800',
      },
    });
  }

  let upstream: Response;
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
    return Response.json({ error: 'Upstream subtitle request timed out.' }, { status: 504 });
  }

  if (!upstream.ok) {
    return Response.json({ error: `Upstream returned ${upstream.status}` }, { status: upstream.status === 404 ? 404 : 502 });
  }

  const rawBuf = new Uint8Array(await upstream.arrayBuffer());
  if (rawBuf.byteLength > 6 * 1024 * 1024) {
    return Response.json({ error: 'Subtitle file exceeds size limit.' }, { status: 413 });
  }

  let outBytes: Uint8Array = rawBuf;

  // Detect gzip magic bytes (0x1f 0x8b) or .gz URL
  if ((rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b) || /\.gz(?:$|\?)/i.test(targetUrl)) {
    try {
      const gunzip = new Blob([new Uint8Array(rawBuf)]).stream().pipeThrough(new DecompressionStream('gzip'));
      outBytes = new Uint8Array(await new Response(gunzip).arrayBuffer());
    } catch {
      return Response.json({ error: 'Failed to decompress gzip subtitle.' }, { status: 502 });
    }
  } else if (
    (rawBuf.length >= 4 && rawBuf[0] === 0x50 && rawBuf[1] === 0x4b && rawBuf[2] === 0x03 && rawBuf[3] === 0x04) ||
    /\.zip(?:$|\?)/i.test(targetUrl)
  ) {
    const extracted = await extractMatchingSubtitleFromZip(rawBuf, season, episode, absEpisode);
    if (!extracted) {
      return Response.json({ error: 'No subtitle file found inside archive.' }, { status: 422 });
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

  const contentType = 'text/plain; charset=utf-8';
  fileCache.set(cacheKey, {
    expiresAt: Date.now() + 30 * 60 * 1000,
    bytes: outBytes,
    contentType,
  });
  pruneCache(fileCache, 160);

  return new Response(new Uint8Array(outBytes), {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=1800',
    },
  });
}
