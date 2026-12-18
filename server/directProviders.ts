import {
  buildMediaProxyPath,
  isSafeMediaProxyUrl,
  sanitizeDownloadFilename,
  type MediaRefererPreset,
} from './mediaProxy.ts';
import { isForeignArabicSlug } from './witanimeCacheStore.ts';
import { resolveWitAnimeSources } from './witanimeProxy.ts';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const VIDROCK_AES_KEY_HEX =
  '7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f';
const ZOKO_XOR_KEY = new TextEncoder().encode('otaku-embed-v1');

export interface DirectStreamOption {
  id: string;
  provider: 'vidrock' | 'vidvault' | 'zokoanime' | 'witanime';
  providerLabel: string;
  label: string;
  url: string;
  proxiedUrl: string;
  downloadProxyUrl?: string;
  mediaType: 'hls' | 'mp4';
  quality: string;
  qualities?: string[];
  audioTrack?: 'sub' | 'dub' | 'orig';
  refererPreset?: MediaRefererPreset;
}

export interface DirectSubtitleTrack {
  label: string;
  lang: string;
  url: string;
  format: 'vtt' | 'srt' | 'ass';
}

export interface DirectSkipHint {
  intro?: [number, number];
  outro?: [number, number];
}

export interface DirectStreamsResponse {
  available: boolean;
  kind: 'Film' | 'Series' | 'Anime';
  title?: string;
  sources: DirectStreamOption[];
  subtitles: DirectSubtitleTrack[];
  skip?: DirectSkipHint;
  reason?: string;
}

interface CachedDirectEntry {
  expiresAt: number;
  data: DirectStreamsResponse;
}

const directCache = new Map<string, CachedDirectEntry>();
const inFlightDirect = new Map<string, Promise<DirectStreamsResponse>>();
const DIRECT_CACHE_TTL_MS = 4 * 60 * 1000;

function pruneDirectCache() {
  if (directCache.size <= 220) return;
  const now = Date.now();
  for (const [k, v] of directCache.entries()) {
    if (v.expiresAt <= now) directCache.delete(k);
  }
  while (directCache.size > 200) {
    const firstKey = directCache.keys().next().value;
    if (!firstKey) break;
    directCache.delete(firstKey);
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 7000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlToBytes(raw: string): Uint8Array {
  let b64 = String(raw || '').replace(/-/g, '+').replace(/_/g, '/').trim();
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function decodeBase64ToUtf8(raw: string): string {
  const bin = atob(String(raw || '').trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

let cachedVidrockCryptoKey: CryptoKey | null = null;
async function getVidrockAesKey(): Promise<CryptoKey> {
  if (cachedVidrockCryptoKey) return cachedVidrockCryptoKey;
  const keyBytes = hexToBytes(VIDROCK_AES_KEY_HEX);
  cachedVidrockCryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer as ArrayBuffer,
    { name: 'AES-GCM' },
    false,
    ['decrypt']
  );
  return cachedVidrockCryptoKey;
}

export async function decryptVidRockStreamToken(token: string): Promise<string> {
  const bytes = base64UrlToBytes(token);
  if (bytes.byteLength < 28) return '';
  const iv = bytes.slice(0, 12);
  const ciphertext = bytes.slice(12);
  const key = await getVidrockAesKey();
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    ciphertext
  );
  return new TextDecoder().decode(decrypted).trim();
}

function parseSkipPair(raw: unknown): [number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 2) return undefined;
  const start = Number(raw[0]);
  const end = Number(raw[1]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return undefined;
  return [start, end];
}

export function decodeZokoAnimePayload(encodedB64: string): {
  src?: string;
  backup_src?: string;
  subtitles?: Array<{ lang?: string; label?: string; src?: string }>;
  skip?: { intro?: [number, number]; outro?: [number, number] };
} | null {
  try {
    const raw = base64UrlToBytes(encodedB64);
    const decoded = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      decoded[i] = raw[i] ^ ZOKO_XOR_KEY[i % ZOKO_XOR_KEY.length];
    }
    const jsonText = new TextDecoder().decode(decoded);
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object') return null;
    const rawSkip = (parsed as { skip?: { intro?: unknown; outro?: unknown } }).skip;
    if (rawSkip && typeof rawSkip === 'object') {
      const intro = parseSkipPair(rawSkip.intro);
      const outro = parseSkipPair(rawSkip.outro);
      return {
        ...parsed,
        skip:
          intro || outro
            ? {
                ...(intro ? { intro } : {}),
                ...(outro ? { outro } : {}),
              }
            : undefined,
      };
    }
    return parsed;
  } catch {
    return null;
  }
}

async function verifyStreamReachable(
  url: string,
  refPreset: MediaRefererPreset
): Promise<boolean> {
  if (!isSafeMediaProxyUrl(url)) return false;
  try {
    const headers: Record<string, string> = { 'User-Agent': UA, Accept: '*/*' };
    if (refPreset === 'vidrock') {
      headers.Referer = 'https://vidrock.net/';
      headers.Origin = 'https://vidrock.net';
    } else if (refPreset === 'zokoanime') {
      headers.Referer = 'https://zokoanime.video/';
      headers.Origin = 'https://zokoanime.video';
    }
    const res = await fetchWithTimeout(url, { method: 'GET', headers }, 4500);
    if (!res.ok) return false;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html')) return false;
    const text = await res.text();
    return text.trimStart().startsWith('#EXTM3U');
  } catch {
    return false;
  }
}

function buildDownloadFilename(
  title: string | undefined,
  kind: 'Film' | 'Series' | 'Anime',
  season: number,
  episode: number
): string {
  const base = String(title || 'DIYNOSK Video').trim();
  const suffix =
    kind === 'Series'
      ? ` S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`
      : kind === 'Anime' && episode > 0
        ? ` Ep ${String(episode).padStart(2, '0')}`
        : '';
  return sanitizeDownloadFilename(`${base}${suffix}.mp4`);
}

async function resolveVidRockDirect(params: {
  tmdbId: string;
  mediaType: 'movie' | 'tv';
  season: number;
  episode: number;
  filename: string;
}): Promise<{ sources: DirectStreamOption[]; subtitles: DirectSubtitleTrack[] }> {
  if (!/^\d+$/.test(params.tmdbId)) return { sources: [], subtitles: [] };

  const apiPath =
    params.mediaType === 'tv'
      ? `tv/${params.tmdbId}/${params.season}/${params.episode}`
      : `movie/${params.tmdbId}`;

  const [streamResult, subsResult] = await Promise.allSettled([
    fetchWithTimeout(
      `https://vidrock.net/api/${apiPath}`,
      {
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, */*',
          Referer: 'https://vidrock.net/',
          Origin: 'https://vidrock.net',
        },
      },
      6500
    ).then(async (r) => (r.ok ? ((await r.json()) as Record<string, any>) : null)),
    fetchWithTimeout(
      `https://sub.vdrk.site/v2/${apiPath}`,
      {
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, */*',
          Referer: 'https://vidrock.net/',
        },
      },
      4500
    ).then(async (r) => (r.ok ? ((await r.json()) as Array<{ label?: string; file?: string }>) : [])),
  ]);

  const sources: DirectStreamOption[] = [];
  const rawMap = streamResult.status === 'fulfilled' ? streamResult.value : null;

  if (rawMap && typeof rawMap === 'object') {
    const entries = Object.entries(rawMap);
    // Prioritize Nova and English streams first
    entries.sort(([nameA, a], [nameB, b]) => {
      const score = (name: string, obj: any) => {
        let s = 0;
        if (/^nova$/i.test(name)) s += 100;
        if (/english/i.test(String(obj?.language || ''))) s += 50;
        if (String(obj?.type || '').toLowerCase() === 'mp4') s += 20;
        return s;
      };
      return score(nameB, b) - score(nameA, a);
    });

    for (const [serverName, entry] of entries) {
      if (!entry || typeof entry !== 'object' || !entry.url) continue;
      // Skip known signed Google Edge Cache endpoints whose segment URLs reject proxy signing
      if (/^(lyra|elara|vega|aether|solara|altair)$/i.test(serverName)) continue;

      let decrypted = '';
      try {
        decrypted = await decryptVidRockStreamToken(String(entry.url));
      } catch {
        continue;
      }
      if (!isSafeMediaProxyUrl(decrypted)) continue;
      // Skip currently unreliable ngcloud 502 hosts unless reachable
      if (decrypted.includes('ngcloud.app')) {
        const ok = await verifyStreamReachable(decrypted, 'vidrock');
        if (!ok) continue;
      }

      const isMp4 = entry.type === 'mp4' || /\.mp4(\?|#|$)/i.test(decrypted);
      const ref: MediaRefererPreset = 'vidrock';
      const proxiedUrl = buildMediaProxyPath(decrypted, {
        ref,
        fmt: isMp4 ? 'mp4' : 'hls',
      });
      const lang = String(entry.language || 'English').trim();

      sources.push({
        id: `vidrock:${serverName.toLowerCase()}`,
        provider: 'vidrock',
        providerLabel: 'VidRock',
        label: `VidRock · ${serverName}${lang ? ` (${lang})` : ''}`,
        url: decrypted,
        proxiedUrl,
        ...(isMp4
          ? {
              downloadProxyUrl: buildMediaProxyPath(decrypted, {
                ref,
                fmt: 'mp4',
                download: true,
                filename: params.filename,
              }),
            }
          : {}),
        mediaType: isMp4 ? 'mp4' : 'hls',
        quality: isMp4 ? '1080p' : '1080p · Multi',
        audioTrack: /english/i.test(lang) ? 'orig' : undefined,
        refererPreset: ref,
      });

      if (sources.length >= 2) break;
    }
  }

  const subtitles: DirectSubtitleTrack[] = [];
  const rawSubs = subsResult.status === 'fulfilled' && Array.isArray(subsResult.value) ? subsResult.value : [];
  for (const sub of rawSubs) {
    const fileUrl = String(sub?.file || '').trim();
    if (!isSafeMediaProxyUrl(fileUrl)) continue;
    const label = String(sub?.label || 'Subtitle').trim();
    const format = /\.srt(\?|#|$)/i.test(fileUrl) ? 'srt' : 'vtt';
    subtitles.push({
      label,
      lang: /arab/i.test(label) ? 'ar' : label.slice(0, 2).toLowerCase(),
      url: buildMediaProxyPath(fileUrl, { ref: 'vidrock' }),
      format,
    });
  }

  return { sources, subtitles };
}

async function resolveVidVaultDirect(params: {
  tmdbId: string;
  mediaType: 'movie' | 'tv';
  season: number;
  episode: number;
  filename: string;
}): Promise<{ sources: DirectStreamOption[]; subtitles: DirectSubtitleTrack[] }> {
  if (!/^\d+$/.test(params.tmdbId)) return { sources: [], subtitles: [] };

  const apiPath =
    params.mediaType === 'tv'
      ? `tv/${params.tmdbId}/${params.season}/${params.episode}`
      : `movie/${params.tmdbId}`;

  try {
    const res = await fetchWithTimeout(
      `https://vidvault.to/resolve/${apiPath}`,
      {
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, */*',
          Referer: 'https://vidvault.to/',
        },
      },
      6000
    );
    if (!res.ok) return { sources: [], subtitles: [] };
    const data = (await res.json()) as { url?: string; qualities?: string[] };
    const streamUrl = String(data?.url || '').trim();
    if (!isSafeMediaProxyUrl(streamUrl)) return { sources: [], subtitles: [] };

    const isMp4 = /\.mp4(\?|#|$)/i.test(streamUrl);
    const ref: MediaRefererPreset = 'vidvault';
    const qualities = Array.isArray(data?.qualities) ? data.qualities.filter(Boolean) : [];
    return {
      sources: [
        {
          id: 'vidvault:primary',
          provider: 'vidvault',
          providerLabel: 'VidVault',
          label: 'VidVault · Multi-Quality',
          url: streamUrl,
          proxiedUrl: buildMediaProxyPath(streamUrl, {
            ref,
            fmt: isMp4 ? 'mp4' : 'hls',
          }),
          ...(isMp4
            ? {
                downloadProxyUrl: buildMediaProxyPath(streamUrl, {
                  ref,
                  fmt: 'mp4',
                  download: true,
                  filename: params.filename,
                }),
              }
            : {}),
          mediaType: isMp4 ? 'mp4' : 'hls',
          quality: qualities[0] || '1080p',
          qualities,
          audioTrack: 'orig',
          refererPreset: ref,
        },
      ],
      subtitles: [],
    };
  } catch {
    return { sources: [], subtitles: [] };
  }
}

async function findZokoEmbedUrlViaHiAnimeSearch(
  title: string,
  episode: number,
  track: 'sub' | 'dub'
): Promise<string> {
  if (!title.trim()) return '';
  try {
    const searchRes = await fetchWithTimeout(
      `https://hianime.at/search?keyword=${encodeURIComponent(title.trim())}`,
      { headers: { 'User-Agent': UA } },
      5500
    );
    if (!searchRes.ok) return '';
    const searchHtml = await searchRes.text();
    const idMatch =
      searchHtml.match(/<h3[^>]*class="film-name"[^>]*>[\s\S]*?href="[^"]*?-(\d+)"/i) ||
      searchHtml.match(/href="\/[^"]*?-(\d+)"/i);
    const animeId = idMatch?.[1];
    if (!animeId) return '';

    const epListRes = await fetchWithTimeout(
      `https://hianime.at/api/theme/episode/list/${animeId}`,
      { headers: { 'User-Agent': UA, Referer: 'https://hianime.at/' } },
      5000
    );
    if (!epListRes.ok) return '';
    const epJson = (await epListRes.json()) as { html?: string };
    const epHtml = String(epJson?.html || '');
    const epRegex = new RegExp(
      `data-number="${episode}"[^>]*data-id="(\\d+)"|data-id="(\\d+)"[^>]*data-number="${episode}"`,
      'i'
    );
    const epMatch = epHtml.match(epRegex) || (episode === 1 ? epHtml.match(/data-id="(\d+)"/) : null);
    const epId = epMatch?.[1] || epMatch?.[2];
    if (!epId) return '';

    const srvRes = await fetchWithTimeout(
      `https://hianime.at/api/theme/episode/servers?episodeId=${epId}`,
      { headers: { 'User-Agent': UA, Referer: 'https://hianime.at/' } },
      5000
    );
    if (!srvRes.ok) return '';
    const srvJson = (await srvRes.json()) as { html?: string };
    const srvHtml = String(srvJson?.html || '');

    for (const m of srvHtml.matchAll(/<div[^>]*class="[^"]*server-item[^"]*"[^>]*>/gi)) {
      const tag = m[0];
      const t = tag.match(/data-type="([^"]+)"/i)?.[1]?.toLowerCase();
      const hash = tag.match(/data-hash="([^"]+)"/i)?.[1];
      if (!hash || (t && t !== track)) continue;
      let decoded = '';
      try {
        decoded = decodeBase64ToUtf8(hash);
      } catch {
        continue;
      }
      if (decoded.includes('zokoanime.video') && isSafeMediaProxyUrl(decoded)) {
        return decoded;
      }
    }
    return '';
  } catch {
    return '';
  }
}

async function resolveZokoAnimeDirect(params: {
  malId: string;
  title: string;
  titles: string[];
  episode: number;
  track: 'sub' | 'dub';
}): Promise<{
  sources: DirectStreamOption[];
  subtitles: DirectSubtitleTrack[];
  skip?: DirectSkipHint;
}> {
  const candidateEmbedUrls: string[] = [];
  if (/^\d+$/.test(params.malId)) {
    candidateEmbedUrls.push(
      `https://zokoanime.video/stream/mal/${params.malId}/${params.episode}/${params.track}`
    );
  } else {
    for (const q of [params.title, ...params.titles].filter(Boolean).slice(0, 2)) {
      const found = await findZokoEmbedUrlViaHiAnimeSearch(q, params.episode, params.track);
      if (found) {
        candidateEmbedUrls.push(found);
        break;
      }
    }
  }

  for (const embedUrl of candidateEmbedUrls) {
    if (!isSafeMediaProxyUrl(embedUrl)) continue;
    try {
      const res = await fetchWithTimeout(
        embedUrl,
        { headers: { 'User-Agent': UA, Referer: 'https://hianime.at/' } },
        6500
      );
      if (!res.ok) continue;
      const html = await res.text();
      const pMatch = html.match(/window\.__P\s*=\s*"([^"]+)"/);
      if (!pMatch?.[1]) continue;
      const decoded = decodeZokoAnimePayload(pMatch[1]);
      if (!decoded) continue;

      const sources: DirectStreamOption[] = [];
      const ref: MediaRefererPreset = 'zokoanime';
      for (const [idx, rawUrl] of [decoded.src, decoded.backup_src].entries()) {
        const streamUrl = String(rawUrl || '').trim();
        if (!isSafeMediaProxyUrl(streamUrl)) continue;
        sources.push({
          id: `zokoanime:${params.track}:${idx}`,
          provider: 'zokoanime',
          providerLabel: 'ZokoAnime',
          label: `ZokoAnime · ${params.track.toUpperCase()}${idx > 0 ? ' Backup' : ' (1080p)'}`,
          url: streamUrl,
          proxiedUrl: buildMediaProxyPath(streamUrl, { ref, fmt: 'hls' }),
          mediaType: 'hls',
          quality: '1080p · Multi',
          audioTrack: params.track,
          refererPreset: ref,
        });
      }

      const subtitles: DirectSubtitleTrack[] = [];
      if (Array.isArray(decoded.subtitles)) {
        for (const sub of decoded.subtitles) {
          const subUrl = String(sub?.src || '').trim();
          if (!isSafeMediaProxyUrl(subUrl)) continue;
          subtitles.push({
            label: String(sub?.label || sub?.lang || 'Subtitle').trim(),
            lang: String(sub?.lang || 'en').trim().toLowerCase(),
            url: buildMediaProxyPath(subUrl, { ref }),
            format: 'vtt',
          });
        }
      }

      const intro = parseSkipPair(decoded.skip?.intro);
      const outro = parseSkipPair(decoded.skip?.outro);
      const skip: DirectSkipHint | undefined =
        intro || outro
          ? {
              ...(intro ? { intro } : {}),
              ...(outro ? { outro } : {}),
            }
          : undefined;

      if (sources.length > 0) {
        return { sources, subtitles, skip };
      }
    } catch {
      // try next candidate
    }
  }

  return { sources: [], subtitles: [] };
}

export async function resolveDirectStreams(opts: {
  kind: 'Film' | 'Series' | 'Anime';
  tmdbId?: string;
  tmdbMediaType?: 'movie' | 'tv';
  tmdbSeason?: number;
  tmdbEpisodeOffset?: number;
  malId?: string;
  witanimeSlug?: string;
  title?: string;
  titles?: string[];
  format?: string;
  season?: number;
  episode?: number;
  track?: 'sub' | 'dub';
}): Promise<DirectStreamsResponse> {
  const kind = opts.kind;
  const season = Math.max(1, Math.floor(Number(opts.season) || 1));
  const episode = Math.max(1, Math.floor(Number(opts.episode) || 1));
  const track = opts.track === 'dub' ? 'dub' : 'sub';
  const tmdbId = String(opts.tmdbId || '').trim();
  const malId = String(opts.malId || '').trim();
  const title = String(opts.title || '').trim();
  const titles = (Array.isArray(opts.titles) ? opts.titles : [])
    .map((t) => String(t || '').trim())
    .filter(Boolean)
    .slice(0, 5);
  const filename = buildDownloadFilename(title, kind, season, episode);

  const cacheKey = [
    kind,
    tmdbId,
    malId,
    opts.witanimeSlug || '',
    title.toLowerCase(),
    season,
    episode,
    track,
  ].join('::');

  const cached = directCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() && cached.data.available) {
    return cached.data;
  }

  const inflight = inFlightDirect.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<DirectStreamsResponse> => {
    const sources: DirectStreamOption[] = [];
    const subtitles: DirectSubtitleTrack[] = [];
    let skip: DirectSkipHint | undefined;

    if (kind === 'Film' || kind === 'Series') {
      const mediaType: 'movie' | 'tv' = kind === 'Series' ? 'tv' : 'movie';
      if (!/^\d+$/.test(tmdbId)) {
        return {
          available: false,
          kind,
          title,
          sources: [],
          subtitles: [],
          reason: 'A valid TMDB ID is required to resolve downloadable streams.',
        };
      }

      const vr = await resolveVidRockDirect({
        tmdbId,
        mediaType,
        season,
        episode,
        filename,
      });
      sources.push(...vr.sources);
      subtitles.push(...vr.subtitles);

      if (sources.length === 0) {
        const vv = await resolveVidVaultDirect({
          tmdbId,
          mediaType,
          season,
          episode,
          filename,
        });
        sources.push(...vv.sources);
        subtitles.push(...vv.subtitles);
      }
    } else {
      // Anime: resolve ZokoAnime + WitAnime direct mirrors + VidRock (if TMDB ID mapped) in parallel
      const mappedSeason = Math.max(1, Math.floor(Number(opts.tmdbSeason) || 1));
      const mappedEp = Math.max(1, episode + (Math.floor(Number(opts.tmdbEpisodeOffset) || 0)));
      const mappedType: 'movie' | 'tv' =
        opts.tmdbMediaType === 'movie' || opts.format === 'MOVIE' ? 'movie' : 'tv';

      const [zokoRes, witRes, vrRes] = await Promise.allSettled([
        resolveZokoAnimeDirect({ malId, title, titles, episode, track }),
        title || opts.witanimeSlug
          ? resolveWitAnimeSources({
              slug: opts.witanimeSlug,
              title,
              titles,
              format: opts.format,
              episode,
              track,
            })
          : Promise.resolve(null),
        /^\d+$/.test(tmdbId)
          ? resolveVidRockDirect({
              tmdbId,
              mediaType: mappedType,
              season: mappedSeason,
              episode: mappedEp,
              filename,
            })
          : Promise.resolve({ sources: [], subtitles: [] }),
      ]);

      // Prefer progressive WitAnime direct MP4s when available for 1-click MP4 saves, alongside ZokoAnime ABR HLS
      if (witRes.status === 'fulfilled' && witRes.value?.available) {
        for (const s of witRes.value.sources || []) {
          if (s.mediaType !== 'video' || !s.url) continue;
          const isHls = /\.m3u8(\?|#|$)/i.test(s.url);
          const alreadyProxied = s.url.startsWith('/api/media/proxy');
          const proxiedUrl = alreadyProxied
            ? s.url
            : isSafeMediaProxyUrl(s.url)
              ? buildMediaProxyPath(s.url)
              : '';
          if (!proxiedUrl) continue;

          const downloadProxyUrl = !isHls
            ? alreadyProxied
              ? `${s.url}${s.url.includes('?') ? '&' : '?'}download=1&filename=${encodeURIComponent(filename)}`
              : buildMediaProxyPath(s.url, { download: true, filename })
            : undefined;

          sources.push({
            id: `witanime:${s.id || s.label.toLowerCase()}`,
            provider: 'witanime',
            providerLabel: 'WitAnime',
            label: `WitAnime · ${s.label}${s.quality ? ` (${s.quality})` : ''}`,
            url: s.url,
            proxiedUrl,
            ...(downloadProxyUrl ? { downloadProxyUrl } : {}),
            mediaType: isHls ? 'hls' : 'mp4',
            quality: s.quality || 'HD',
            audioTrack: track,
          });
        }
      }

      if (zokoRes.status === 'fulfilled') {
        sources.push(...zokoRes.value.sources);
        subtitles.push(...zokoRes.value.subtitles);
        skip = zokoRes.value.skip;
      }

      if (vrRes.status === 'fulfilled') {
        sources.push(...vrRes.value.sources);
        subtitles.push(...vrRes.value.subtitles);
      }
    }

    // Deduplicate by resolved upstream URL
    const dedupedSources: DirectStreamOption[] = [];
    const seenUrls = new Set<string>();
    for (const s of sources) {
      if (seenUrls.has(s.url)) continue;
      seenUrls.add(s.url);
      dedupedSources.push(s);
    }

    const result: DirectStreamsResponse = {
      available: dedupedSources.length > 0,
      kind,
      title,
      sources: dedupedSources,
      subtitles,
      ...(skip ? { skip } : {}),
      ...(dedupedSources.length === 0
        ? { reason: 'No direct downloadable stream is currently available for this episode.' }
        : {}),
    };

    if (result.available) {
      directCache.set(cacheKey, {
        expiresAt: Date.now() + DIRECT_CACHE_TTL_MS,
        data: result,
      });
      pruneDirectCache();
    }

    return result;
  })();

  inFlightDirect.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightDirect.delete(cacheKey);
  }
}

export async function handleDirectStreamsRequest(requestUrl: URL): Promise<Response> {
  const rawKind = String(requestUrl.searchParams.get('kind') || '').trim().toLowerCase();
  const kind: 'Film' | 'Series' | 'Anime' =
    rawKind === 'film' || rawKind === 'movie'
      ? 'Film'
      : rawKind === 'series' || rawKind === 'tv'
        ? 'Series'
        : 'Anime';

  const tmdbId = String(requestUrl.searchParams.get('tmdbId') || '').trim();
  if (tmdbId && !/^\d{1,12}$/.test(tmdbId)) {
    return new Response(JSON.stringify({ available: false, error: 'Invalid TMDB ID.' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }

  const malId = String(requestUrl.searchParams.get('malId') || '').trim();
  if (malId && !/^\d{1,12}$/.test(malId)) {
    return new Response(JSON.stringify({ available: false, error: 'Invalid MAL ID.' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }

  const season = Math.max(1, Math.min(200, Math.floor(Number(requestUrl.searchParams.get('season')) || 1)));
  const episode = Math.max(1, Math.min(5000, Math.floor(Number(requestUrl.searchParams.get('episode')) || 1)));
  const tmdbSeason = Math.max(1, Math.min(200, Math.floor(Number(requestUrl.searchParams.get('tmdbSeason')) || 1)));
  const tmdbEpisodeOffset = Math.max(0, Math.min(5000, Math.floor(Number(requestUrl.searchParams.get('tmdbEpisodeOffset')) || 0)));
  const tmdbMediaType = requestUrl.searchParams.get('tmdbMediaType') === 'movie' ? 'movie' : 'tv';
  const track = requestUrl.searchParams.get('track') === 'dub' ? 'dub' : 'sub';
  const title = String(requestUrl.searchParams.get('title') || '').trim().slice(0, 140);
  const format = String(requestUrl.searchParams.get('format') || '').trim().slice(0, 24);
  const rawWitanimeSlug = String(requestUrl.searchParams.get('slug') || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 120);
  const witanimeSlug = isForeignArabicSlug(rawWitanimeSlug) ? '' : rawWitanimeSlug;
  const titlesParam = String(requestUrl.searchParams.get('titles') || '').trim();
  const titles = titlesParam
    ? titlesParam
        .split('||')
        .map((t) => t.trim().slice(0, 140))
        .filter(Boolean)
        .slice(0, 5)
    : [];

  const result = await resolveDirectStreams({
    kind,
    tmdbId,
    tmdbMediaType,
    tmdbSeason,
    tmdbEpisodeOffset,
    malId,
    witanimeSlug,
    title,
    titles,
    format,
    season,
    episode,
    track,
  });

  return new Response(JSON.stringify(result), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'private, max-age=120',
    },
  });
}
