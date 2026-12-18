import type {
  WitAnimeCatalogEntry,
  WitAnimeMirrorOption,
  WitAnimeResolvedSource,
  WitAnimeResolvedSubtitle,
  WitAnimeStreamResult,
} from './catalogApi';

const WITANIME_BASE_URL = 'https://witanime.site';

interface NativeBridgeResponse {
  status: number;
  location: string;
  setCookies: string[];
  body: string;
  error?: string;
}

interface NativeWitBridgeGlobal {
  httpRequestAsync?: (
    requestId: string,
    method: string,
    urlStr: string,
    headersJson: string,
    bodyStr: string
  ) => void;
}

const pendingBridgeCalls = new Map<string, (res: NativeBridgeResponse) => void>();
let bridgeReqSeq = 0;

const COMMON_HEADERS: Record<string, string> = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
};

const HOST_PRIORITY: Record<string, number> = {
  mega: 100,
  mail: 96,
  ok: 94,
  vk: 92,
  dailymotion: 90,
  videa: 88,
  mp4upload: 86,
  yonaplay: 84,
  uqload: 80,
  streamwish: 76,
  filemoon: 74,
  vidmoly: 70,
  google: 62,
  hgcloud: 58,
  yourupload: 40,
  '4shared': 30,
};

function getBridgeInstance(): NativeWitBridgeGlobal | null {
  if (typeof window === 'undefined') return null;
  const b = (window as any).DiynoskTvWitBridge as NativeWitBridgeGlobal | undefined;
  return b && typeof b.httpRequestAsync === 'function' ? b : null;
}

export function hasWitAnimeNativeBridge(): boolean {
  return Boolean(getBridgeInstance());
}

function ensureGlobalCallbackInstalled(): void {
  if (typeof window === 'undefined') return;
  if (!(window as any).__diynoskNativeHttpCb) {
    (window as any).__diynoskNativeHttpCb = (requestId: string, rawJson: string) => {
      const resolver = pendingBridgeCalls.get(requestId);
      if (!resolver) return;
      pendingBridgeCalls.delete(requestId);
      try {
        const parsed = JSON.parse(rawJson) as NativeBridgeResponse;
        resolver({
          status: Number(parsed?.status) || 0,
          location: String(parsed?.location || ''),
          setCookies: Array.isArray(parsed?.setCookies) ? parsed.setCookies.map(String) : [],
          body: String(parsed?.body || ''),
          error: parsed?.error ? String(parsed.error) : undefined,
        });
      } catch {
        resolver({ status: 0, location: '', setCookies: [], body: '', error: 'Malformed bridge response' });
      }
    };
  }
}

function nativeHttp(
  method: 'GET' | 'POST' | 'HEAD',
  urlStr: string,
  headers: Record<string, string> = {},
  bodyStr = ''
): Promise<NativeBridgeResponse> {
  const bridge = getBridgeInstance();
  if (!bridge?.httpRequestAsync) {
    return Promise.resolve({ status: 0, location: '', setCookies: [], body: '', error: 'Bridge missing' });
  }
  ensureGlobalCallbackInstalled();
  const requestId = `wit_${++bridgeReqSeq}_${Date.now().toString(36)}`;
  return new Promise<NativeBridgeResponse>((resolve) => {
    const timer = window.setTimeout(() => {
      if (pendingBridgeCalls.delete(requestId)) {
        resolve({ status: 0, location: '', setCookies: [], body: '', error: 'Bridge timeout' });
      }
    }, 9000);
    pendingBridgeCalls.set(requestId, (res) => {
      window.clearTimeout(timer);
      resolve(res);
    });
    try {
      bridge.httpRequestAsync!(requestId, method, urlStr, JSON.stringify(headers), bodyStr);
    } catch {
      window.clearTimeout(timer);
      pendingBridgeCalls.delete(requestId);
      resolve({ status: 0, location: '', setCookies: [], body: '', error: 'Bridge call failed' });
    }
  });
}

function updateJar(jar: Map<string, string>, setCookies: string[]): void {
  for (const raw of setCookies || []) {
    const first = String(raw || '').split(';')[0]?.trim();
    const eq = first?.indexOf('=') ?? -1;
    if (first && eq > 0) {
      jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
    }
  }
}

function cookieHeader(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function decodeEntities(raw: string): string {
  return String(raw || '')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(raw: string): string {
  return decodeEntities(String(raw || '').replace(/<[^>]*>/g, ' '));
}

function parseCatalogCards(html: string): WitAnimeCatalogEntry[] {
  const out: WitAnimeCatalogEntry[] = [];
  const seen = new Set<string>();
  const re = /<a\b[^>]*data-preview="https:\/\/witanime\.site\/preview\/(anime|movie)\/([^"/?#]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const kind = String(m[1] || 'anime').toLowerCase() === 'movie' ? 'movie' : 'anime';
    const slug = String(m[2] || '').trim();
    const inner = m[3] || '';
    if (!slug || seen.has(slug)) continue;
    const imgMatch = inner.match(/<img[^>]+src="([^"]+)"/i);
    const altMatch = inner.match(/<img[^>]+alt="([^"]*)"/i);
    const h3Match = inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const title = stripTags(h3Match?.[1] || '') || decodeEntities(altMatch?.[1] || '') || slug.replace(/-/g, ' ');
    const badgeMatch = inner.match(/rounded-md[^>]*>([^<]+)</i);
    const badgeUpper = stripTags(badgeMatch?.[1] || 'TV').toUpperCase();
    const format = kind === 'movie' ? 'MOVIE' : badgeUpper.includes('MOVIE') ? 'MOVIE' : badgeUpper.includes('OVA') ? 'OVA' : 'TV';
    seen.add(slug);
    out.push({
      slug,
      title,
      poster: imgMatch?.[1] || '',
      url: `${WITANIME_BASE_URL}/${kind}/${encodeURIComponent(slug)}`,
      format,
      rating: '',
    });
  }
  return out;
}

function normalizeCmp(raw: string): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\((?:tv|ona|ova|movie|special)\)/gi, ' ')
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .trim();
}

function pickBestSlug(entries: WitAnimeCatalogEntry[], titles: string[], desiredFormat?: string): string {
  if (!entries.length) return '';
  let bestSlug = entries[0].slug;
  let bestScore = -9999;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const eNorm = normalizeCmp(e.title);
    const sNorm = normalizeCmp(e.slug.replace(/-/g, ' '));
    let score = Math.max(0, 60 - i * 12);
    for (const t of titles) {
      const tNorm = normalizeCmp(t);
      if (!tNorm) continue;
      if (eNorm === tNorm || sNorm === tNorm) score += 800;
      else if (eNorm.includes(tNorm) || tNorm.includes(eNorm)) score += 200;
    }
    if (desiredFormat === 'MOVIE' && e.format !== 'MOVIE' && !/\b(movie|film)\b/i.test(`${e.title} ${e.slug}`)) {
      score -= 900;
    } else if (desiredFormat && desiredFormat !== 'OVA' && (e.format === 'OVA' || /\bova\b/i.test(e.slug))) {
      score -= 220;
    }
    if (score > bestScore) {
      bestScore = score;
      bestSlug = e.slug;
    }
  }
  return bestScore > -200 ? bestSlug : '';
}

function canonicalHost(rawLabel: string): string {
  const lower = String(rawLabel || '').trim().toLowerCase();
  if (lower.includes('google') || lower === 'gdrive') return 'google';
  if (lower.includes('mega')) return 'mega';
  if (lower.includes('yona')) return 'yonaplay';
  if (lower.includes('mail')) return 'mail';
  if (lower.includes('ok')) return 'ok';
  if (lower.includes('vk')) return 'vk';
  if (lower.includes('dailymotion')) return 'dailymotion';
  if (lower.includes('videa')) return 'videa';
  if (lower.includes('mp4upload')) return 'mp4upload';
  if (lower.includes('uqload')) return 'uqload';
  if (lower.includes('streamwish') || lower.includes('wish')) return 'streamwish';
  if (lower.includes('filemoon')) return 'filemoon';
  if (lower.includes('vidmoly')) return 'vidmoly';
  return lower.replace(/[^a-z0-9_-]/g, '') || 'witanime';
}

function qualScore(q: string): number {
  const u = q.toUpperCase();
  if (u === 'FHD') return 40;
  if (u === 'HD') return 30;
  if (u === '4K') return 25;
  if (u === 'SD') return 15;
  return 10;
}

function isPrivateBridgeHost(rawHost: string): boolean {
  const h = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
  if (h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;
  if (h.startsWith('::ffff:')) {
    const mapped = h.slice(7);
    return mapped.includes('.') ? isPrivateBridgeHost(mapped) : true;
  }
  return false;
}

function isSafeExternalHttps(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return !h.endsWith('witanime.site') && !h.endsWith('witanime.org') && !isPrivateBridgeHost(h);
  } catch {
    return false;
  }
}

async function decryptYonaAes(b64Data: string, key: string): Promise<string> {
  const bin = atob(b64Data);
  const raw = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) raw[i] = bin.charCodeAt(i);
  if (raw.byteLength <= 28) return '';
  const iv = raw.slice(0, 12);
  const tag = raw.slice(12, 28);
  const ct = raw.slice(28);
  const combined = new Uint8Array(ct.byteLength + tag.byteLength);
  combined.set(ct);
  combined.set(tag, ct.byteLength);
  const sha = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const cKey = await crypto.subtle.importKey('raw', sha, { name: 'AES-GCM' }, false, ['decrypt']);
  const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cKey, combined);
  return new TextDecoder().decode(dec).trim();
}

async function unwrapYonaNative(embedUrl: string): Promise<WitAnimeResolvedSource | null> {
  const u = new URL(embedUrl);
  const jar = new Map<string, string>();
  const pageRes = await nativeHttp('GET', embedUrl, { ...COMMON_HEADERS, Referer: `${WITANIME_BASE_URL}/` });
  if (pageRes.status < 200 || pageRes.status >= 300) return null;
  updateJar(jar, pageRes.setCookies);

  const post = async (endpoint: string, payload: Record<string, unknown>) => {
    const hdrs: Record<string, string> = {
      ...COMMON_HEADERS,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      Origin: u.origin,
      Referer: embedUrl,
    };
    const ck = cookieHeader(jar);
    if (ck) hdrs['Cookie'] = ck;
    const r = await nativeHttp('POST', `${u.origin}/api/${endpoint}`, hdrs, JSON.stringify(payload));
    updateJar(jar, r.setCookies);
    if (r.status < 200 || r.status >= 300) return null;
    try {
      return JSON.parse(r.body);
    } catch {
      return null;
    }
  };

  const init = await post('init-session.php', {});
  if (!init?.success || !init?.c || !init?.k) return null;
  const manifest = await post('sources.php', { code: init.c });
  if (!manifest?.success || !manifest?.qualities) return null;

  for (const qk of ['fhd', 'hd', '4k', 'sd']) {
    const servers = Array.isArray(manifest.qualities?.[qk]?.servers) ? manifest.qualities[qk].servers : [];
    for (const srv of servers.slice(0, 2)) {
      if (!srv?.token) continue;
      const dec = await post('api.php', { code: init.c, token: srv.token, key: init.k });
      if (!dec?.success || !dec?.d || dec.r) continue;
      const url = await decryptYonaAes(dec.d, String(init.k)).catch(() => '');
      if (url && isSafeExternalHttps(url) && !/dotplay\.(net|org)/i.test(url)) {
        return {
          id: 'yonaplay',
          label: stripTags(srv.name || 'YonaPlay'),
          url,
          quality: qk.toUpperCase(),
          mediaType: /\.(mp4|webm|m3u8)(\?|#|$)/i.test(url) ? 'video' : 'iframe',
          referrerPolicy: 'no-referrer',
        };
      }
    }
  }
  return {
    id: 'yonaplay',
    label: 'YonaPlay',
    url: embedUrl,
    quality: 'HD',
    mediaType: 'iframe',
    referrerPolicy: 'origin',
  };
}

export async function fetchWitAnimeCatalogViaNativeBridge(
  query = '',
  page = 1,
  format = ''
): Promise<{ items: WitAnimeCatalogEntry[]; source: 'WitAnime'; page: number; query: string }> {
  const cleanQuery = String(query || '').trim();
  const safePage = Math.max(1, Math.min(20, Number(page) || 1));
  const desiredFormat = String(format || '').trim().toUpperCase();

  let url = '';
  if (cleanQuery && safePage === 1 && (!desiredFormat || desiredFormat === 'MOVIE')) {
    url = `${WITANIME_BASE_URL}/search?q=${encodeURIComponent(cleanQuery)}`;
  } else {
    const params = new URLSearchParams();
    if (cleanQuery) {
      params.set('search', cleanQuery);
      params.set('sort', 'popular');
    }
    if (safePage > 1) params.set('page', String(safePage));
    url = `${WITANIME_BASE_URL}/browse${params.toString() ? `?${params.toString()}` : ''}`;
  }

  const res = await nativeHttp('GET', url, COMMON_HEADERS);
  let items = res.status >= 200 && res.status < 300 ? parseCatalogCards(res.body) : [];
  if (cleanQuery && safePage === 1 && items.length === 0 && url.includes('/browse')) {
    const searchRes = await nativeHttp(
      'GET',
      `${WITANIME_BASE_URL}/search?q=${encodeURIComponent(cleanQuery)}`,
      COMMON_HEADERS
    );
    if (searchRes.status >= 200 && searchRes.status < 300) {
      items = parseCatalogCards(searchRes.body);
    }
  }
  return { items: items.slice(0, 36), source: 'WitAnime', page: safePage, query: cleanQuery };
}

export async function resolveWitAnimeViaNativeBridge(opts: {
  slug?: string;
  title?: string;
  titles?: string[];
  format?: string;
  episode?: number;
  prefer?: string;
  track?: 'sub' | 'dub';
}): Promise<WitAnimeStreamResult> {
  const episode = Math.max(1, Number(opts.episode) || 1);
  const track = opts.track === 'dub' ? 'dub' : 'sub';
  const titles = Array.from(
    new Set([opts.title, ...(opts.titles || [])].map((t) => String(t || '').trim()).filter(Boolean))
  );

  let slug = String(opts.slug || '')
    .trim()
    .replace(/^\/+|\/+$/g, '');
  const slugLower = slug.toLowerCase();
  if (/^(?:a4u|risto|myseed|aflaam|cimaclub)--/.test(slugLower) || !/^[a-z0-9][a-z0-9-]*$/i.test(slug)) {
    slug = '';
  }

  if (!slug && titles.length > 0) {
    for (const q of titles.slice(0, 3)) {
      const cat = await fetchWitAnimeCatalogViaNativeBridge(q, 1, opts.format || '');
      if (cat.items.length > 0) {
        const picked = pickBestSlug(cat.items, titles, opts.format);
        if (picked) {
          slug = picked;
          break;
        }
      }
    }
  }

  if (!slug) {
    return {
      available: false,
      slug: '',
      episode,
      watchUrl: WITANIME_BASE_URL,
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      reason: 'No matching anime entry was found on WitAnime.',
    };
  }

  const jar = new Map<string, string>();
  const isMovieRequest = String(opts.format || '').trim().toUpperCase() === 'MOVIE';
  let watchPath = isMovieRequest
    ? `/watch/movie/${encodeURIComponent(slug)}`
    : `/watch/${encodeURIComponent(slug)}/${episode}`;
  let watchUrl = `${WITANIME_BASE_URL}${watchPath}`;
  let watchRes = await nativeHttp('GET', watchUrl, COMMON_HEADERS);
  updateJar(jar, watchRes.setCookies);

  if (watchRes.status === 404 && !isMovieRequest && episode === 1) {
    const movieUrl = `${WITANIME_BASE_URL}/watch/movie/${encodeURIComponent(slug)}`;
    const movieRes = await nativeHttp('GET', movieUrl, COMMON_HEADERS);
    if (movieRes.status >= 200 && movieRes.status < 300) {
      watchPath = `/watch/movie/${encodeURIComponent(slug)}`;
      watchUrl = movieUrl;
      watchRes = movieRes;
      updateJar(jar, watchRes.setCookies);
    }
  }

  if (watchRes.status < 200 || watchRes.status >= 300) {
    return {
      available: false,
      slug,
      episode,
      watchUrl,
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      statusCode: watchRes.status || undefined,
      reason: `WitAnime watch page returned HTTP ${watchRes.status || 0}.`,
    };
  }

  const csrfMatch = watchRes.body.match(/<meta[^>]+name="csrf-token"[^>]+content="([^"]+)"/i);
  const csrfToken = csrfMatch?.[1] || '';
  const sourcesPathMatch = watchRes.body.match(/sourcesUrl:\s*['"]([^'"]+)['"]/i);
  const rawSourcesPath = sourcesPathMatch?.[1] ? sourcesPathMatch[1].replace(/\\\//g, '/') : '';
  const sourcesUrl = rawSourcesPath.startsWith('/')
    ? `${WITANIME_BASE_URL}${rawSourcesPath}`
    : `${watchUrl}/sources`;

  const apiHeaders: Record<string, string> = {
    ...COMMON_HEADERS,
    Accept: 'application/json',
    Origin: WITANIME_BASE_URL,
    Referer: watchUrl,
  };
  if (csrfToken) apiHeaders['X-CSRF-TOKEN'] = csrfToken;
  const ck = cookieHeader(jar);
  if (ck) apiHeaders['Cookie'] = ck;

  const sourcesRes = await nativeHttp('POST', sourcesUrl, apiHeaders, '');
  updateJar(jar, sourcesRes.setCookies);
  if (sourcesRes.status < 200 || sourcesRes.status >= 300) {
    return {
      available: false,
      slug,
      episode,
      watchUrl,
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      statusCode: sourcesRes.status || undefined,
      reason: `WitAnime sources endpoint returned HTTP ${sourcesRes.status || 0}.`,
    };
  }

  let data: { players?: unknown; subtitles?: any[] } = {};
  try {
    data = JSON.parse(sourcesRes.body);
  } catch {
    return {
      available: false,
      slug,
      episode,
      watchUrl,
      sources: [],
      mirrors: [],
      downloads: [],
      subtitleTracks: [],
      reason: 'WitAnime returned an unreadable source manifest.',
    };
  }

  const subtitleTracks: WitAnimeResolvedSubtitle[] = [];
  if (Array.isArray(data?.subtitles)) {
    for (const sub of data.subtitles) {
      const url = String(sub?.url || sub?.src || '').trim();
      if (url.startsWith('https://')) {
        subtitleTracks.push({
          label: stripTags(sub?.label || 'WitAnime · العربية'),
          url,
          lang: 'ar',
        });
      }
    }
  }

  const rawList: Array<{ token: string; label: string; quality: string; version: string; lang: string }> = [];
  const rawPlayers = data?.players;
  if (Array.isArray(rawPlayers)) {
    for (const p of rawPlayers) {
      if (p && typeof p === 'object' && (p as any).token) {
        rawList.push({
          token: String((p as any).token),
          label: stripTags((p as any).label || (p as any).name || 'WitAnime'),
          quality: String((p as any).quality || 'HD').toUpperCase(),
          version: String((p as any).version || 'sub').toLowerCase(),
          lang: String((p as any).lang || 'jp').toLowerCase(),
        });
      }
    }
  } else if (rawPlayers && typeof rawPlayers === 'object') {
    for (const [qk, arr] of Object.entries(rawPlayers as Record<string, unknown>)) {
      if (!Array.isArray(arr)) continue;
      for (const p of arr) {
        if (p && typeof p === 'object' && (p as any).token) {
          rawList.push({
            token: String((p as any).token),
            label: stripTags((p as any).label || (p as any).name || 'WitAnime'),
            quality: qk.toUpperCase(),
            version: String((p as any).version || 'sub').toLowerCase(),
            lang: String((p as any).lang || 'jp').toLowerCase(),
          });
        }
      }
    }
  }

  rawList.sort((a, b) => {
    const scoreA = (a.version === track ? 200 : 0) + (HOST_PRIORITY[canonicalHost(a.label)] ?? 35) + qualScore(a.quality);
    const scoreB = (b.version === track ? 200 : 0) + (HOST_PRIORITY[canonicalHost(b.label)] ?? 35) + qualScore(b.quality);
    return scoreB - scoreA;
  });

  const plan: Array<{ id: string; hostKey: string; token: string; label: string; quality: string; version: string; lang: string }> = [];
  const seenHq = new Set<string>();
  const seenBase = new Set<string>();
  for (const p of rawList) {
    const hk = canonicalHost(p.label);
    if (hk === '4shared') continue;
    const qNorm = p.quality.toLowerCase().replace(/[^a-z0-9]/g, '') || 'hd';
    const hq = `${hk}::${qNorm}`;
    if (seenHq.has(hq)) continue;
    seenHq.add(hq);
    const id = seenBase.has(hk) ? `${hk}_${qNorm}` : hk;
    seenBase.add(hk);
    plan.push({ ...p, id, hostKey: hk });
  }

  const prefer = String(opts.prefer || '').trim().toLowerCase();
  const exactPreferred = prefer
    ? plan.find((p) => p.id === prefer) || plan.find((p) => p.hostKey === prefer.split('_')[0])
    : undefined;
  const targets = exactPreferred ? [exactPreferred] : plan;
  const resolveLimit = exactPreferred ? 1 : 2;

  const sources: WitAnimeResolvedSource[] = [];
  const resolvedById = new Map<string, WitAnimeResolvedSource>();
  const seenHosts = new Set<string>();

  for (const cand of targets) {
    if (!exactPreferred && sources.length >= 1 && seenHosts.has(cand.hostKey)) continue;
    if (!/^[a-f0-9]{16,128}$/i.test(cand.token)) continue;
    const hdrs = { ...apiHeaders };
    const nextCk = cookieHeader(jar);
    if (nextCk) hdrs['Cookie'] = nextCk;

    const metaRes = await nativeHttp(
      'POST',
      `${WITANIME_BASE_URL}/watch/stream-source/${encodeURIComponent(cand.token)}`,
      hdrs,
      ''
    );
    updateJar(jar, metaRes.setCookies);
    if (metaRes.status < 200 || metaRes.status >= 300) continue;

    let meta: { referrerPolicy?: string } = {};
    try {
      meta = JSON.parse(metaRes.body);
    } catch {
      // ignore
    }

    const gateHdrs: Record<string, string> = {
      ...COMMON_HEADERS,
      ...(cookieHeader(jar) ? { Cookie: cookieHeader(jar) } : {}),
    };
    if (meta.referrerPolicy === 'origin') gateHdrs['Referer'] = `${WITANIME_BASE_URL}/`;

    const gateRes = await nativeHttp(
      'GET',
      `${WITANIME_BASE_URL}/watch/stream-gate/${encodeURIComponent(cand.token)}`,
      gateHdrs
    );
    let rawUrl = decodeEntities(gateRes.location || '');
    if (rawUrl && rawUrl.startsWith('/')) {
      try {
        rawUrl = new URL(rawUrl, WITANIME_BASE_URL).toString();
      } catch {
        rawUrl = '';
      }
    }
    if (!rawUrl && gateRes.status === 200 && gateRes.body) {
      const im = gateRes.body.match(/<iframe[^>]+src=["']([^"']+)["']/i);
      const found = decodeEntities(im?.[1] || '');
      if (found.startsWith('/')) {
        try {
          rawUrl = new URL(found, WITANIME_BASE_URL).toString();
        } catch {
          rawUrl = '';
        }
      } else {
        rawUrl = found;
      }
    }
    if (!rawUrl || !isSafeExternalHttps(rawUrl)) continue;

    let resolved: WitAnimeResolvedSource = {
      id: cand.id,
      label: cand.label,
      url: rawUrl,
      quality: cand.quality,
      mediaType: /\.(mp4|webm|m3u8)(\?|#|$)/i.test(rawUrl) ? 'video' : 'iframe',
      referrerPolicy: meta.referrerPolicy === 'origin' ? 'origin' : 'no-referrer',
    };

    if (/yonaplay\.(net|org)/i.test(new URL(rawUrl).hostname)) {
      const yona = await unwrapYonaNative(rawUrl).catch(() => null);
      if (yona) {
        resolved = { ...yona, id: cand.id, quality: yona.quality || cand.quality };
      }
    }

    resolvedById.set(cand.id, resolved);
    sources.push(resolved);
    seenHosts.add(cand.hostKey);
    if (sources.length >= resolveLimit) break;
  }

  const mirrors: WitAnimeMirrorOption[] = plan.map((p) => {
    const r = resolvedById.get(p.id);
    return {
      id: p.id,
      label: r?.label || p.label,
      quality: r?.quality || p.quality,
      version: p.version,
      lang: p.lang,
      ...(r ? { url: r.url, mediaType: r.mediaType || 'iframe', referrerPolicy: r.referrerPolicy || 'no-referrer' } : {}),
    };
  });

  return {
    available: sources.length > 0,
    slug,
    episode,
    watchUrl,
    sources,
    mirrors,
    downloads: [],
    subtitleTracks,
    ...(sources.length === 0 ? { reason: 'WitAnime did not return a playable embed stream for this episode.' } : {}),
  };
}
