export interface ProxySubtitleEnv {
  SUBDL_API_KEY?: string;
  WYZIE_API_KEY?: string;
}

export interface ProxySubtitleTrack {
  id: string;
  label: string;
  releaseName: string;
  url: string;
  rawUrl: string;
  lang: 'ar';
  source: 'OpenSubtitles' | 'OpenSubtitles REST' | 'SubDL' | 'Wyzie';
  qualityScore: number;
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

  if (/\b(web-dl|webdl|webrip|web|nf|amzn|dsnp|atvp|hmax|crunchyroll|cr_ar)\b/.test(rel) || rel.includes('web')) {
    score += 42;
  } else if (/\b(bluray|bdrip|brrip|remux)\b/.test(rel)) {
    score += 30;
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
  return clean.length > 48 ? `${clean.slice(0, 45)}…` : clean;
}

function wrapProxyFileUrl(rawUrl: string): string {
  return `/api/subtitles/file?url=${encodeURIComponent(rawUrl)}`;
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

async function queryStremioOpenSubtitles(
  isMovie: boolean,
  imdbId: string,
  season: number,
  episode: number
): Promise<ProxySubtitleTrack[]> {
  const path = isMovie
    ? `movie/${encodeURIComponent(imdbId)}`
    : `series/${encodeURIComponent(imdbId)}:${season}:${episode}`;
  const res = await fetchWithTimeout(`https://opensubtitles-v3.strem.io/subtitles/${path}.json`);
  if (!res.ok) return [];
  const data = (await res.json()) as { subtitles?: any[] };
  const rows = Array.isArray(data?.subtitles) ? data.subtitles : [];

  const out: ProxySubtitleTrack[] = [];
  for (const item of rows) {
    const lang = String(item?.lang || '').toLowerCase();
    const rawUrl = String(item?.url || '');
    if ((lang !== 'ara' && lang !== 'ar') || !isAllowedSubtitleUrl(rawUrl)) continue;
    const release = String(item?.movieReleaseName || item?.subtitleFileName || 'Arabic Subtitle').trim();
    const tag = [item?.releaseFormat, item?.releaseGroup].filter(Boolean).join(' · ');
    const score = scoreRelease(release, String(item?.releaseFormat || ''), String(item?.SubEncoding || ''));
    out.push({
      id: `osv3:${String(item?.id || rawUrl)}`,
      label: tag ? `OpenSub · ${tag}` : 'OpenSubtitles',
      releaseName: shortReleaseLabel(release),
      url: wrapProxyFileUrl(rawUrl),
      rawUrl,
      lang: 'ar',
      source: 'OpenSubtitles',
      qualityScore: score,
    });
  }
  return out;
}

async function queryOpenSubtitlesRest(
  isMovie: boolean,
  imdbId: string,
  season: number,
  episode: number
): Promise<ProxySubtitleTrack[]> {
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

  const out: ProxySubtitleTrack[] = [];
  for (const item of rows) {
    const rawUrl = String(item?.SubDownloadLink || '');
    const fmt = String(item?.SubFormat || '').toLowerCase();
    if (!rawUrl || !isAllowedSubtitleUrl(rawUrl)) continue;
    if (fmt && !['srt', 'vtt', 'ass', 'ssa', 'sub'].includes(fmt)) continue;
    const release = String(item?.MovieReleaseName || item?.SubFileName || 'Arabic Subtitle').trim();
    const score = scoreRelease(release, fmt, String(item?.SubEncoding || ''));
    const fmtTag = fmt ? fmt.toUpperCase() : 'SRT';
    out.push({
      id: `osrest:${String(item?.IDSubtitleFile || rawUrl)}`,
      label: `OpenSub REST · ${fmtTag}`,
      releaseName: shortReleaseLabel(release),
      url: wrapProxyFileUrl(rawUrl),
      rawUrl,
      lang: 'ar',
      source: 'OpenSubtitles REST',
      qualityScore: score,
    });
  }
  return out.slice(0, 12);
}

async function querySubDL(
  apiKey: string | undefined,
  isMovie: boolean,
  imdbId: string,
  season: number,
  episode: number
): Promise<ProxySubtitleTrack[]> {
  const key = String(apiKey || '').trim();
  if (!key) return [];

  const params = new URLSearchParams({
    api_key: key,
    imdb_id: imdbId,
    languages: 'AR',
    type: isMovie ? 'movie' : 'tv',
    subs_per_page: '12',
  });
  if (!isMovie) {
    params.set('season_number', String(season));
    params.set('episode_number', String(episode));
  }

  const res = await fetchWithTimeout(`https://api.subdl.com/api/v1/subtitles?${params.toString()}`);
  if (!res.ok) return [];
  const data = (await res.json()) as { status?: boolean; subtitles?: any[] };
  if (!data?.status || !Array.isArray(data.subtitles)) return [];

  const out: ProxySubtitleTrack[] = [];
  for (const item of data.subtitles) {
    const relPath = String(item?.url || '').trim();
    if (!relPath) continue;
    const rawUrl = relPath.startsWith('http')
      ? relPath
      : `https://dl.subdl.com${relPath.startsWith('/') ? '' : '/'}${relPath}`;
    if (!isAllowedSubtitleUrl(rawUrl)) continue;
    const release = String(item?.release_name || item?.name || 'SubDL Arabic').trim();
    const score = scoreRelease(release, '', 'UTF-8') + 4;
    out.push({
      id: `subdl:${rawUrl}`,
      label: 'SubDL · AR',
      releaseName: shortReleaseLabel(release),
      url: wrapProxyFileUrl(rawUrl),
      rawUrl,
      lang: 'ar',
      source: 'SubDL',
      qualityScore: score,
    });
  }
  return out;
}

async function queryWyzie(
  apiKey: string | undefined,
  isMovie: boolean,
  imdbId: string,
  season: number,
  episode: number
): Promise<ProxySubtitleTrack[]> {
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

  const out: ProxySubtitleTrack[] = [];
  for (const item of rows) {
    const rawUrl = String(item?.url || '').trim();
    if (!rawUrl || !isAllowedSubtitleUrl(rawUrl)) continue;
    const release = String(item?.release || item?.display || 'Wyzie Arabic').trim();
    const fmt = String(item?.format || 'srt').toUpperCase();
    out.push({
      id: `wyzie:${String(item?.id || rawUrl)}`,
      label: `Wyzie · ${fmt}`,
      releaseName: shortReleaseLabel(release),
      url: wrapProxyFileUrl(rawUrl),
      rawUrl,
      lang: 'ar',
      source: 'Wyzie',
      qualityScore: scoreRelease(release, fmt, String(item?.encoding || '')),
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

async function extractFirstSubtitleFromZip(zipBytes: Uint8Array): Promise<Uint8Array | null> {
  // Scan local file headers (PK\x03\x04) in standard ZIP archives
  let offset = 0;
  let fallbackEntry: Uint8Array | null = null;
  const decoder = new TextDecoder('utf-8');

  while (offset + 30 <= zipBytes.length) {
    const sig = readUint32LE(zipBytes, offset);
    if (sig !== 0x04034b50) break;

    const flags = readUint16LE(zipBytes, offset + 6);
    const method = readUint16LE(zipBytes, offset + 8);
    const compressedSize = readUint32LE(zipBytes, offset + 18);
    const nameLen = readUint16LE(zipBytes, offset + 26);
    const extraLen = readUint16LE(zipBytes, offset + 28);
    const dataStart = offset + 30 + nameLen + extraLen;

    if (dataStart > zipBytes.length) break;
    const name = decoder.decode(zipBytes.subarray(offset + 30, offset + 30 + nameLen));

    // Skip data descriptor entries with unknown size
    if ((flags & 0x08) !== 0 && compressedSize === 0) break;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBytes.length) break;

    const isSubFile = /\.(srt|vtt|ass|ssa)$/i.test(name) && !name.startsWith('__MACOSX');
    if (isSubFile && (method === 0 || method === 8)) {
      const slice = zipBytes.subarray(dataStart, dataEnd);
      let extracted: Uint8Array | null = null;
      if (method === 0) {
        extracted = slice;
      } else {
        try {
          const stream = new Blob([new Uint8Array(slice)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
          extracted = new Uint8Array(await new Response(stream).arrayBuffer());
        } catch {
          extracted = null;
        }
      }
      if (extracted) {
        if (/\.(srt|vtt)$/i.test(name)) return extracted;
        if (!fallbackEntry) fallbackEntry = extracted;
      }
    }

    offset = dataEnd;
  }

  return fallbackEntry;
}

export async function handleSubtitleSearchRequest(url: URL, env: ProxySubtitleEnv): Promise<Response> {
  const imdbId = String(url.searchParams.get('imdbId') || '').trim();
  const typeParam = String(url.searchParams.get('type') || 'movie').toLowerCase();
  const isMovie = typeParam === 'movie';
  const season = Math.max(1, Number(url.searchParams.get('season')) || 1);
  const episode = Math.max(1, Number(url.searchParams.get('episode')) || 1);

  if (!/^tt\d+$/.test(imdbId)) {
    return Response.json({ error: 'Valid imdbId (e.g. tt0816692) is required.' }, { status: 400 });
  }

  const cacheKey = `${isMovie ? 'm' : 's'}:${imdbId}:${season}:${episode}:${Boolean(env.SUBDL_API_KEY)}:${Boolean(env.WYZIE_API_KEY)}`;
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
    queryStremioOpenSubtitles(isMovie, imdbId, season, episode),
    queryOpenSubtitlesRest(isMovie, imdbId, season, episode),
    querySubDL(env.SUBDL_API_KEY, isMovie, imdbId, season, episode),
    queryWyzie(env.WYZIE_API_KEY, isMovie, imdbId, season, episode),
  ]);

  const combined: ProxySubtitleTrack[] = [];
  for (const res of settled) {
    if (res.status === 'fulfilled' && res.value.length > 0) {
      combined.push(...res.value);
    }
  }

  combined.sort((a, b) => b.qualityScore - a.qualityScore);

  const seenRawUrl = new Set<string>();
  const seenRelease = new Set<string>();
  const sourceCounts = new Map<string, number>();
  const deduped: ProxySubtitleTrack[] = [];
  const overflow: ProxySubtitleTrack[] = [];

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

  const numbered = finalTracks.map((track, idx) => ({
    ...track,
    label: `Track ${idx + 1} · ${track.label}`,
  }));

  const payload = { tracks: numbered, sourcesQueried };
  searchCache.set(cacheKey, {
    expiresAt: Date.now() + 10 * 60 * 1000,
    payload,
  });
  pruneCache(searchCache, 180);

  return Response.json(payload, {
    headers: { 'Cache-Control': 'public, max-age=600' },
  });
}

export async function handleSubtitleFileRequest(url: URL): Promise<Response> {
  const targetUrl = String(url.searchParams.get('url') || '').trim();
  if (!targetUrl || !isAllowedSubtitleUrl(targetUrl)) {
    return Response.json({ error: 'Blocked or invalid subtitle URL.' }, { status: 403 });
  }

  const cached = fileCache.get(targetUrl);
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
      targetUrl,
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
  if (rawBuf.byteLength > 2.5 * 1024 * 1024) {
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
    const extracted = await extractFirstSubtitleFromZip(rawBuf);
    if (!extracted) {
      return Response.json({ error: 'No subtitle file found inside archive.' }, { status: 422 });
    }
    outBytes = new Uint8Array(extracted);
  }

  const contentType = 'text/plain; charset=utf-8';
  fileCache.set(targetUrl, {
    expiresAt: Date.now() + 30 * 60 * 1000,
    bytes: outBytes,
    contentType,
  });
  pruneCache(fileCache, 140);

  return new Response(new Uint8Array(outBytes), {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=1800',
    },
  });
}
