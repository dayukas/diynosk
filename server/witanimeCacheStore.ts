import type {
  WitAnimeMirrorOption,
  WitAnimeResolvedSource,
  WitAnimeResolvedSubtitle,
  WitAnimeStreamResult,
} from './witanimeProxy.ts';

export interface FirebaseRestConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

// Public Firebase Web Config (same non-secret config shipped in firebase-applet-config.json)
export const PUBLIC_FIREBASE_CONFIG: FirebaseRestConfig = {
  projectId: 'impressive-client-pg33w',
  apiKey: 'AIzaSyAmSyPyDSQOG3-wNXiWGD6hXjuv3XTt-9Y',
  firestoreDatabaseId: 'ai-studio-diynosk-f63e213a-8e87-4844-a327-0f3e7e1cafbf',
};

export function normalizeWitCacheTitleKey(rawTitle: string): string {
  return String(rawTitle || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 88);
}

export function buildWitSlugCacheDocId(title: string, format = ''): string {
  const normTitle = normalizeWitCacheTitleKey(title);
  if (!normTitle) return '';
  const fmt = String(format || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
  const raw = fmt ? `slug_${normTitle}_${fmt}` : `slug_${normTitle}`;
  return raw.slice(0, 124);
}

export function buildWitEpisodeCacheDocId(
  slug: string,
  episode: number,
  track: 'sub' | 'dub' = 'sub'
): string {
  const cleanSlug = String(slug || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  if (!cleanSlug || cleanSlug.startsWith('a4u--') || cleanSlug.startsWith('risto--')) return '';
  const ep = Math.max(1, Math.min(5000, Math.floor(Number(episode) || 1)));
  const cleanTrack = track === 'dub' ? 'dub' : 'sub';
  return `ep_${cleanSlug}__${ep}__${cleanTrack}`.slice(0, 124);
}

export function isValidWitCacheDocId(id: string): boolean {
  return /^(?:ep|slug)_[a-z0-9][a-z0-9_-]{0,118}$/.test(String(id || '')) && id.length <= 124;
}

export function isContaminatedWitStreamData(res: Partial<WitAnimeStreamResult> | null | undefined): boolean {
  if (!res) return false;
  const slugLower = typeof res.slug === 'string' ? res.slug.trim().toLowerCase() : '';
  if (slugLower.startsWith('a4u--') || slugLower.startsWith('risto--')) {
    return true;
  }
  const watchLower = typeof res.watchUrl === 'string' ? res.watchUrl.toLowerCase() : '';
  if (watchLower.includes('animee4up.com') || watchLower.includes('ristoanime.cc')) {
    return true;
  }
  const hasMegaMax = (arr?: Array<{ id?: string; label?: string; url?: string }>) =>
    Array.isArray(arr) &&
    arr.some((item) => {
      const id = String(item?.id || '').trim().toLowerCase();
      const label = String(item?.label || '').trim().toLowerCase();
      const url = String(item?.url || '').trim().toLowerCase();
      return (
        /^megamax/.test(id) ||
        /^megamax/.test(label) ||
        url.includes('animee4up.com') ||
        url.includes('ristoanime.cc')
      );
    });
  return hasMegaMax(res.sources) || hasMegaMax(res.mirrors);
}

function isDirectExpiringMediaUrl(url: string, mediaType?: string): boolean {
  if (mediaType === 'video') return true;
  return /\.(mp4|webm|m3u8)(\?|#|$)/i.test(url);
}

function isSafeHttpsEmbedUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return (
      !h.endsWith('witanime.site') &&
      !h.endsWith('witanime.org') &&
      !h.includes('animee4up.com') &&
      !h.includes('ristoanime.cc') &&
      !h.includes('megamax.') &&
      h !== 'localhost' &&
      !/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)
    );
  } catch {
    return false;
  }
}

export interface SanitizedWitCachePayload {
  cacheId: string;
  entryType: 'episode' | 'slug';
  slug: string;
  episode: number;
  track: 'sub' | 'dub';
  watchUrl: string;
  sources: WitAnimeResolvedSource[];
  mirrors: WitAnimeMirrorOption[];
  subtitleTracks: WitAnimeResolvedSubtitle[];
}

export function sanitizeWitCacheWritePayload(
  res: WitAnimeStreamResult,
  track: 'sub' | 'dub' = 'sub'
): SanitizedWitCachePayload | null {
  if (!res || !res.available || isContaminatedWitStreamData(res)) return null;
  const slug = String(res.slug || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,119}$/.test(slug) || slug.startsWith('a4u--') || slug.startsWith('risto--')) {
    return null;
  }
  const episode = Math.max(1, Math.min(5000, Math.floor(Number(res.episode) || 1)));
  const cleanTrack = track === 'dub' ? 'dub' : 'sub';
  const cacheId = buildWitEpisodeCacheDocId(slug, episode, cleanTrack);
  if (!isValidWitCacheDocId(cacheId)) return null;

  const watchUrl =
    typeof res.watchUrl === 'string' && /^https:\/\/witanime\.site(\/.*)?$/i.test(res.watchUrl.trim())
      ? res.watchUrl.trim().slice(0, 300)
      : `https://witanime.site/watch/${slug}/${episode}`;

  // Collect all durable HTTPS iframe sources (exclude expiring direct mp4/m3u8 links)
  const cleanSources: WitAnimeResolvedSource[] = [];
  const seenUrls = new Set<string>();
  const addSource = (s: {
    id?: string;
    label?: string;
    url?: string;
    quality?: string;
    mediaType?: string;
    referrerPolicy?: string;
  }) => {
    const url = String(s.url || '').trim();
    if (!url || seenUrls.has(url) || !isSafeHttpsEmbedUrl(url) || isDirectExpiringMediaUrl(url, s.mediaType)) {
      return;
    }
    seenUrls.add(url);
    cleanSources.push({
      id: String(s.id || 'witanime').trim().slice(0, 32) || 'witanime',
      label: String(s.label || 'WitAnime').trim().slice(0, 48) || 'WitAnime',
      url: url.slice(0, 500),
      quality: String(s.quality || 'HD').trim().slice(0, 16) || 'HD',
      mediaType: 'iframe',
      referrerPolicy:
        s.referrerPolicy === 'origin' || s.referrerPolicy === 'strict-origin-when-cross-origin'
          ? s.referrerPolicy
          : 'no-referrer',
    });
  };

  for (const s of res.sources || []) {
    if (cleanSources.length >= 6) break;
    addSource(s);
  }
  for (const m of res.mirrors || []) {
    if (cleanSources.length >= 6) break;
    if (m.url) addSource(m);
  }

  if (cleanSources.length === 0) return null;

  const cleanMirrors: WitAnimeMirrorOption[] = (res.mirrors || []).slice(0, 24).map((m) => {
    const url = String(m.url || '').trim();
    const keepUrl = url && isSafeHttpsEmbedUrl(url) && !isDirectExpiringMediaUrl(url, m.mediaType);
    return {
      id: String(m.id || 'witanime').trim().slice(0, 32) || 'witanime',
      label: String(m.label || 'WitAnime').trim().slice(0, 48) || 'WitAnime',
      quality: String(m.quality || 'HD').trim().slice(0, 16) || 'HD',
      version: String(m.version || cleanTrack).trim().slice(0, 16) || cleanTrack,
      lang: String(m.lang || 'jp').trim().slice(0, 16) || 'jp',
      ...(keepUrl
        ? {
            url: url.slice(0, 500),
            mediaType: 'iframe' as const,
            referrerPolicy:
              m.referrerPolicy === 'origin' || m.referrerPolicy === 'strict-origin-when-cross-origin'
                ? m.referrerPolicy
                : ('no-referrer' as const),
          }
        : {}),
    };
  });

  const cleanSubs: WitAnimeResolvedSubtitle[] = [];
  for (const sub of (res.subtitleTracks || []).slice(0, 8)) {
    const u = String(sub.url || '').trim();
    try {
      const parsed = new URL(u);
      if (parsed.protocol === 'https:') {
        cleanSubs.push({
          label: String(sub.label || 'WitAnime · العربية').trim().slice(0, 80) || 'WitAnime · العربية',
          url: u.slice(0, 500),
          lang: 'ar',
        });
      }
    } catch {
      // skip malformed subtitle URL
    }
  }

  return {
    cacheId,
    entryType: 'episode',
    slug,
    episode,
    track: cleanTrack,
    watchUrl,
    sources: cleanSources,
    mirrors: cleanMirrors,
    subtitleTracks: cleanSubs,
  };
}

export function sanitizeWitSlugCachePayload(
  title: string,
  slug: string,
  format = ''
): SanitizedWitCachePayload | null {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (
    !/^[a-z0-9][a-z0-9-]{0,119}$/.test(cleanSlug) ||
    cleanSlug.startsWith('a4u--') ||
    cleanSlug.startsWith('risto--')
  ) {
    return null;
  }
  const cacheId = buildWitSlugCacheDocId(title, format);
  if (!isValidWitCacheDocId(cacheId)) return null;
  const isMovie = String(format || '').toUpperCase() === 'MOVIE';
  return {
    cacheId,
    entryType: 'slug',
    slug: cleanSlug,
    episode: 0,
    track: 'sub',
    watchUrl: `https://witanime.site/${isMovie ? 'movie' : 'anime'}/${cleanSlug}`,
    sources: [],
    mirrors: [],
    subtitleTracks: [],
  };
}

interface FirestoreValue {
  stringValue?: string;
  integerValue?: string | number;
  doubleValue?: number;
  booleanValue?: boolean;
  arrayValue?: { values?: FirestoreValue[] };
  mapValue?: { fields?: Record<string, FirestoreValue> };
}

function decodeFirestoreValue(val: FirestoreValue | undefined): unknown {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return String(val.stringValue ?? '');
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('arrayValue' in val) {
    return Array.isArray(val.arrayValue?.values)
      ? val.arrayValue!.values!.map((item) => decodeFirestoreValue(item))
      : [];
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

export function decodeFirestoreWitDocument(
  rawJson: unknown,
  preferServer = ''
): { slug: string; result?: WitAnimeStreamResult } | null {
  if (!rawJson || typeof rawJson !== 'object') return null;
  const fields = (rawJson as { fields?: Record<string, FirestoreValue> }).fields;
  if (!fields || typeof fields !== 'object') return null;

  const entryType = String(decodeFirestoreValue(fields.entryType) || '');
  const slug = String(decodeFirestoreValue(fields.slug) || '').trim().toLowerCase();
  if (
    !slug ||
    slug.startsWith('a4u--') ||
    slug.startsWith('risto--') ||
    !/^[a-z0-9][a-z0-9-]*$/.test(slug)
  ) {
    return null;
  }

  if (entryType === 'slug') {
    return { slug };
  }
  if (entryType !== 'episode') return null;

  const episode = Math.max(1, Number(decodeFirestoreValue(fields.episode)) || 1);
  const watchUrl = String(decodeFirestoreValue(fields.watchUrl) || `https://witanime.site/watch/${slug}/${episode}`);
  const watchLower = watchUrl.toLowerCase();
  if (watchLower.includes('animee4up.com') || watchLower.includes('ristoanime.cc')) return null;

  const rawSources = decodeFirestoreValue(fields.sources);
  const rawMirrors = decodeFirestoreValue(fields.mirrors);
  const rawSubs = decodeFirestoreValue(fields.subtitleTracks);

  const sources: WitAnimeResolvedSource[] = Array.isArray(rawSources)
    ? rawSources
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && (s as any).url))
        .map((s) => ({
          id: String(s.id || 'witanime'),
          label: String(s.label || 'WitAnime'),
          url: String(s.url || ''),
          quality: String(s.quality || 'HD'),
          mediaType: s.mediaType === 'video' ? 'video' : 'iframe',
          referrerPolicy:
            s.referrerPolicy === 'origin' || s.referrerPolicy === 'strict-origin-when-cross-origin'
              ? s.referrerPolicy
              : 'no-referrer',
        }))
    : [];

  const mirrors: WitAnimeMirrorOption[] = Array.isArray(rawMirrors)
    ? rawMirrors
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object' && (m as any).id))
        .map((m) => ({
          id: String(m.id || ''),
          label: String(m.label || 'WitAnime'),
          quality: String(m.quality || 'HD'),
          version: String(m.version || 'sub'),
          lang: String(m.lang || 'jp'),
          ...(m.url
            ? {
                url: String(m.url),
                mediaType: m.mediaType === 'video' ? 'video' : 'iframe',
                referrerPolicy:
                  m.referrerPolicy === 'origin' || m.referrerPolicy === 'strict-origin-when-cross-origin'
                    ? m.referrerPolicy
                    : 'no-referrer',
              }
            : {}),
        }))
    : [];

  const subtitleTracks: WitAnimeResolvedSubtitle[] = Array.isArray(rawSubs)
    ? rawSubs
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object' && (t as any).url))
        .map((t) => ({
          label: String(t.label || 'WitAnime · العربية'),
          url: String(t.url || ''),
          lang: 'ar' as const,
        }))
    : [];

  const candidateResult: WitAnimeStreamResult = {
    available: sources.length > 0,
    slug,
    episode,
    watchUrl,
    sources,
    mirrors,
    downloads: [],
    subtitleTracks,
  };

  if (isContaminatedWitStreamData(candidateResult) || sources.length === 0) {
    return { slug };
  }

  const preferClean = String(preferServer || '').trim().toLowerCase();
  if (preferClean) {
    const preferBase = preferClean.split('_')[0] || preferClean;
    const matchedSource =
      sources.find((s) => s.id === preferClean || s.id?.split('_')[0] === preferBase) ||
      (() => {
        const m = mirrors.find(
          (item) => item.url && (item.id === preferClean || item.id.split('_')[0] === preferBase)
        );
        return m?.url
          ? {
              id: m.id,
              label: m.label,
              url: m.url,
              quality: m.quality,
              mediaType: m.mediaType || ('iframe' as const),
              referrerPolicy: m.referrerPolicy || ('no-referrer' as const),
            }
          : undefined;
      })();
    if (!matchedSource) {
      // Requested mirror was not cached with a playable URL — let live path resolve it
      return { slug };
    }
    return {
      slug,
      result: {
        ...candidateResult,
        sources: [matchedSource],
      },
    };
  }

  return { slug, result: candidateResult };
}

function buildFirestoreDocUrl(docId: string, config: FirebaseRestConfig = PUBLIC_FIREBASE_CONFIG): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    config.projectId
  )}/databases/${encodeURIComponent(config.firestoreDatabaseId)}/documents/witanime_cache/${encodeURIComponent(
    docId
  )}?key=${encodeURIComponent(config.apiKey)}`;
}

async function fetchFirestoreWitDoc(
  docId: string,
  preferServer = '',
  timeoutMs = 3000,
  fetchFn: typeof fetch = fetch
): Promise<{ slug: string; result?: WitAnimeStreamResult } | null> {
  if (!isValidWitCacheDocId(docId)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(buildFirestoreDocUrl(docId), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    return decodeFirestoreWitDocument(json, preferServer);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function lookupSharedWitSlugFromTitles(
  titles: string[],
  format = '',
  fetchFn: typeof fetch = fetch
): Promise<string> {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  const upperFmt = String(format || '').trim().toUpperCase();
  for (const rawTitle of titles.slice(0, 3)) {
    const title = String(rawTitle || '').trim();
    if (!title) continue;
    for (const id of [
      upperFmt ? buildWitSlugCacheDocId(title, upperFmt) : '',
      buildWitSlugCacheDocId(title, ''),
    ]) {
      if (id && !seen.has(id) && isValidWitCacheDocId(id)) {
        seen.add(id);
        uniqueIds.push(id);
      }
    }
  }
  if (!uniqueIds.length) return '';

  const checks = await Promise.allSettled(
    uniqueIds.slice(0, 4).map((id) => fetchFirestoreWitDoc(id, '', 2600, fetchFn))
  );
  for (const item of checks) {
    if (item.status === 'fulfilled' && item.value?.slug) {
      return item.value.slug;
    }
  }
  return '';
}

export async function lookupSharedWitEpisode(opts: {
  slug: string;
  episode: number;
  track?: 'sub' | 'dub';
  prefer?: string;
  fetchFn?: typeof fetch;
}): Promise<WitAnimeStreamResult | null> {
  const docId = buildWitEpisodeCacheDocId(opts.slug, opts.episode, opts.track === 'dub' ? 'dub' : 'sub');
  if (!docId) return null;
  const decoded = await fetchFirestoreWitDoc(docId, opts.prefer || '', 3000, opts.fetchFn || fetch);
  return decoded?.result || null;
}
