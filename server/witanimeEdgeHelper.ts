import {
  isContaminatedWitStreamData,
  lookupSharedWitEpisode,
  lookupSharedWitSlugFromTitles,
} from './witanimeCacheStore.ts';
import type { WitAnimeStreamResult } from './witanimeProxy.ts';

export const TRUSTED_PUBLIC_ORIGINS = [
  'https://diynosk.ds-yukas.workers.dev',
  'https://diynosk.ai.studio',
] as const;

export const DEFAULT_WITANIME_RELAY_ORIGINS = 'https://diynosk.ai.studio,https://diynosk.vercel.app';

export function isTrustedPublicOrigin(origin: string | null | undefined): boolean {
  const clean = String(origin || '').trim().replace(/\/+$/, '').toLowerCase();
  if (!clean) return false;
  return TRUSTED_PUBLIC_ORIGINS.some((trusted) => trusted.toLowerCase() === clean);
}

export function resolveRelayTimeoutMs(relayOrigin: string): number {
  try {
    const host = new URL(relayOrigin).hostname.toLowerCase();
    if (
      host.endsWith('.onrender.com') ||
      host.endsWith('.hf.space') ||
      host.endsWith('.leapcell.dev')
    ) {
      return 26000;
    }
  } catch {
    // fallback to default timeout
  }
  return 9000;
}

export function resolveRelayOrigins(raw?: string, selfOrigin?: string): string[] {
  const parts = String(raw || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  let normalizedSelf = '';
  if (selfOrigin) {
    try {
      normalizedSelf = new URL(selfOrigin).origin;
    } catch {
      normalizedSelf = '';
    }
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const clean of parts) {
    try {
      const u = new URL(clean);
      if (u.protocol !== 'https:') continue;
      if (normalizedSelf && u.origin === normalizedSelf) continue;
      const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (
        !host ||
        host === 'localhost' ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host.endsWith('.workers.dev') ||
        /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host)
      ) {
        continue;
      }
      if (!seen.has(u.origin)) {
        seen.add(u.origin);
        out.push(u.origin);
      }
    } catch {
      // ignore invalid URLs
    }
  }
  return out;
}

export function isValidWitCatalogBody(bodyText: string): boolean {
  try {
    const parsed = JSON.parse(bodyText);
    return (
      Array.isArray(parsed?.items) &&
      parsed.items.length > 0 &&
      !parsed.rateLimited &&
      !parsed.items.some((it: any) => {
        const sl = String(it?.slug || '').toLowerCase();
        return sl.startsWith('a4u--') || sl.startsWith('risto--');
      })
    );
  } catch {
    return false;
  }
}

export function isValidWitAnimeDetailBody(bodyText: string): boolean {
  try {
    const parsed = JSON.parse(bodyText);
    const sl = String(parsed?.slug || '').toLowerCase();
    return Boolean(sl && !sl.startsWith('a4u--') && !sl.startsWith('risto--'));
  } catch {
    return false;
  }
}

export function isValidWitSourcesBody(bodyText: string): boolean {
  try {
    const parsed = JSON.parse(bodyText) as WitAnimeStreamResult;
    if (!parsed?.available || !Array.isArray(parsed?.sources) || parsed.sources.length === 0) {
      return false;
    }
    return !isContaminatedWitStreamData(parsed);
  } catch {
    return false;
  }
}

const EDGE_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

export async function resolveEdgeWitSourcesWithRelayAndSharedCache(opts: {
  url: URL;
  relayEnv?: string;
  localHandler: (effectiveUrl: URL) => Promise<Response>;
  fetchFn?: typeof fetch;
}): Promise<Response> {
  const fetchFn = opts.fetchFn || fetch;
  const url = opts.url;
  const refresh = url.searchParams.get('refresh') === '1';
  const rawSlug = String(url.searchParams.get('slug') || '').trim();
  const rawSlugLower = rawSlug.toLowerCase();
  let discoveredSlug =
    rawSlug &&
    !rawSlugLower.startsWith('a4u--') &&
    !rawSlugLower.startsWith('risto--') &&
    /^[a-z0-9][a-z0-9-]*$/i.test(rawSlug)
      ? rawSlug
      : '';
  const episode = Math.max(1, Math.min(5000, Number(url.searchParams.get('episode')) || 1));
  const track = url.searchParams.get('track') === 'dub' ? 'dub' : 'sub';
  const prefer = String(url.searchParams.get('prefer') || '').trim();
  const format = String(url.searchParams.get('format') || '').trim().toUpperCase();
  const titles = Array.from(
    new Set(
      [...url.searchParams.getAll('titles'), url.searchParams.get('title') || '']
        .map((t) => String(t || '').trim())
        .filter(Boolean)
    )
  );

  // 1. If no slug was provided, look up canonical WitAnime slug from shared Firestore slug index
  if (!discoveredSlug && titles.length > 0) {
    discoveredSlug = await lookupSharedWitSlugFromTitles(titles, format, fetchFn);
  }

  // 2. Check shared Firestore episode cache if we know the slug (unless explicit refresh)
  if (!refresh && discoveredSlug) {
    const sharedHit = await lookupSharedWitEpisode({
      slug: discoveredSlug,
      episode,
      track,
      prefer,
      fetchFn,
    });
    if (sharedHit && sharedHit.available && sharedHit.sources.length > 0 && !isContaminatedWitStreamData(sharedHit)) {
      return Response.json(sharedHit, {
        headers: {
          ...EDGE_CORS_HEADERS,
          'Cache-Control': 'public, max-age=600',
        },
      });
    }
  }

  // 3. Query configured non-Workers relay origins (supports comma-separated multi-relay)
  const selfOrigin = url.protocol === 'https:' ? url.origin : undefined;
  const relays = resolveRelayOrigins(opts.relayEnv, selfOrigin);
  let lastRelayedFailure: WitAnimeStreamResult | null = null;
  const checkedSlugs = new Set<string>(discoveredSlug ? [discoveredSlug] : []);

  for (const relayOrigin of relays) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), resolveRelayTimeoutMs(relayOrigin));
    try {
      const relayUrl = new URL(`${relayOrigin}${url.pathname}${url.search}`);
      if (discoveredSlug && !relayUrl.searchParams.get('slug')) {
        relayUrl.searchParams.set('slug', discoveredSlug);
      }
      const res = await fetchFn(relayUrl.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const bodyText = await res.text();
      let parsed: WitAnimeStreamResult | null = null;
      try {
        parsed = JSON.parse(bodyText) as WitAnimeStreamResult;
      } catch {
        parsed = null;
      }
      if (!parsed) continue;
      if (isContaminatedWitStreamData(parsed)) continue;

      if (parsed.available && Array.isArray(parsed.sources) && parsed.sources.length > 0) {
        return new Response(bodyText, {
          status: res.status,
          headers: {
            ...EDGE_CORS_HEADERS,
            'Content-Type': res.headers.get('Content-Type') || 'application/json',
            'Cache-Control': 'public, max-age=600',
          },
        });
      }

      // Even if a relay failed on /watch/* (e.g. Vercel HTTP 403), harvest any resolved WitAnime slug
      // so we can immediately check the shared Firestore episode cache using that canonical slug!
      if (
        parsed.slug &&
        !parsed.slug.toLowerCase().startsWith('a4u--') &&
        !parsed.slug.toLowerCase().startsWith('risto--') &&
        /^[a-z0-9][a-z0-9-]*$/i.test(parsed.slug)
      ) {
        discoveredSlug = parsed.slug;
        if (!refresh && !checkedSlugs.has(discoveredSlug)) {
          checkedSlugs.add(discoveredSlug);
          const sharedFromRelayedSlug = await lookupSharedWitEpisode({
            slug: discoveredSlug,
            episode,
            track,
            prefer,
            fetchFn,
          });
          if (
            sharedFromRelayedSlug &&
            sharedFromRelayedSlug.available &&
            sharedFromRelayedSlug.sources.length > 0 &&
            !isContaminatedWitStreamData(sharedFromRelayedSlug)
          ) {
            return Response.json(sharedFromRelayedSlug, {
              headers: {
                ...EDGE_CORS_HEADERS,
                'Cache-Control': 'public, max-age=600',
              },
            });
          }
        }
      }
      if (!lastRelayedFailure) {
        lastRelayedFailure = parsed;
      }
    } catch {
      // try next relay or local fallback
    } finally {
      clearTimeout(timer);
    }
  }

  // 4. Local handler fallback with any discovered slug attached
  const localUrl = new URL(url.href);
  if (discoveredSlug && !localUrl.searchParams.get('slug')) {
    localUrl.searchParams.set('slug', discoveredSlug);
  }
  const localRes = await opts.localHandler(localUrl);
  const localText = await localRes.clone().text().catch(() => '');
  if (localRes.ok && isValidWitSourcesBody(localText)) {
    return localRes;
  }

  // 5. Even on explicit refresh=1, if live relays & local edge were blocked/unavailable,
  // serve a verified shared Firestore entry rather than stranding the user on HTTP 403.
  if (refresh) {
    if (!discoveredSlug && titles.length > 0) {
      discoveredSlug = await lookupSharedWitSlugFromTitles(titles, format, fetchFn);
    }
    if (discoveredSlug) {
      const sharedFallback = await lookupSharedWitEpisode({
        slug: discoveredSlug,
        episode,
        track,
        prefer,
        fetchFn,
      });
      if (
        sharedFallback &&
        sharedFallback.available &&
        sharedFallback.sources.length > 0 &&
        !isContaminatedWitStreamData(sharedFallback)
      ) {
        return Response.json(sharedFallback, {
          headers: {
            ...EDGE_CORS_HEADERS,
            'Cache-Control': 'public, max-age=600',
          },
        });
      }
    }
  }

  // If local execution also failed (e.g., Workers got 403 before even resolving slug)
  // and relay already gave us the canonical slug + detailed status, return that enriched failure
  if (lastRelayedFailure && discoveredSlug) {
    try {
      const localJson = JSON.parse(localText) as WitAnimeStreamResult;
      if (!localJson.available && !localJson.slug) {
        return Response.json(
          {
            ...lastRelayedFailure,
            slug: discoveredSlug,
          },
          {
            headers: {
              ...EDGE_CORS_HEADERS,
              'Cache-Control': 'no-store',
            },
          }
        );
      }
    } catch {
      // fall back to local response
    }
  }

  return localRes;
}
