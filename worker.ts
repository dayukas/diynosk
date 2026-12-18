import { handleArabicAnimeSourcesRequest } from './server/anime4upFallback.ts';
import { handleDirectStreamsRequest } from './server/directProviders.ts';
import { handleMediaProxyRequest } from './server/mediaProxy.ts';
import { handleSubtitleFileRequest, handleSubtitleSearchRequest, type ProxySubtitleEnv } from './server/subtitleProxy.ts';
import {
  DEFAULT_WITANIME_RELAY_ORIGINS,
  isValidWitAnimeDetailBody,
  isValidWitCatalogBody,
  isValidWitSourcesBody,
  resolveEdgeWitSourcesWithRelayAndSharedCache,
  resolveRelayOrigins,
  resolveRelayTimeoutMs,
} from './server/witanimeEdgeHelper.ts';
import {
  handleWitAnimeAnimeRequest,
  handleWitAnimeCatalogRequest,
  handleWitAnimeSourcesRequest,
} from './server/witanimeProxy.ts';

interface FetcherBinding {
  fetch: (request: Request) => Promise<Response>;
}

interface WorkerEnv extends ProxySubtitleEnv {
  ASSETS: FetcherBinding;
  WITANIME_RELAY_URL?: string;
}

interface ExecutionContextLike {
  waitUntil?: (promise: Promise<unknown>) => void;
}

async function fetchFromWitAnimeRelayOrLocal(
  url: URL,
  env: WorkerEnv,
  localHandler: () => Promise<Response>,
  validator: (bodyText: string) => boolean
): Promise<Response> {
  const selfOrigin = url.protocol === 'https:' ? url.origin : undefined;
  const relays = resolveRelayOrigins(env.WITANIME_RELAY_URL || DEFAULT_WITANIME_RELAY_ORIGINS, selfOrigin);
  for (const relayOrigin of relays) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), resolveRelayTimeoutMs(relayOrigin));
    try {
      const target = `${relayOrigin}${url.pathname}${url.search}`;
      const relayed = await fetch(target, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!relayed.ok) continue;
      const bodyText = await relayed.text();
      if (validator(bodyText)) {
        return new Response(bodyText, {
          status: relayed.status,
          headers: {
            'Content-Type': relayed.headers.get('Content-Type') || 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
    } catch {
      // try next relay or local Worker execution
    } finally {
      clearTimeout(timer);
    }
  }
  return localHandler();
}

async function fetchJsonRelayFallback(
  url: URL,
  env: WorkerEnv,
  localRes: Response,
  validator: (bodyText: string) => boolean
): Promise<Response> {
  const localBody = await localRes.clone().text().catch(() => '');
  if (localRes.ok && validator(localBody)) {
    return localRes;
  }

  const selfOrigin = url.protocol === 'https:' ? url.origin : undefined;
  const relays = resolveRelayOrigins(env.WITANIME_RELAY_URL || DEFAULT_WITANIME_RELAY_ORIGINS, selfOrigin);
  for (const relayOrigin of relays) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), resolveRelayTimeoutMs(relayOrigin));
    try {
      const target = `${relayOrigin}${url.pathname}${url.search}`;
      const relayed = await fetch(target, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!relayed.ok) continue;
      const bodyText = await relayed.text();
      if (validator(bodyText)) {
        return new Response(bodyText, {
          status: relayed.status,
          headers: {
            'Content-Type': relayed.headers.get('Content-Type') || 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
    } catch {
      // try next relay
    } finally {
      clearTimeout(timer);
    }
  }

  return localRes;
}

async function fetchMediaProxyWithRelayFallback(
  request: Request,
  url: URL,
  env: WorkerEnv
): Promise<Response> {
  const range = request.headers.get('Range');
  const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
  const localRes = await handleMediaProxyRequest(url, { range, method });

  if (localRes.ok || localRes.status === 206 || (localRes.status !== 403 && localRes.status < 500)) {
    return localRes;
  }

  const selfOrigin = url.protocol === 'https:' ? url.origin : undefined;
  const relays = resolveRelayOrigins(env.WITANIME_RELAY_URL || DEFAULT_WITANIME_RELAY_ORIGINS, selfOrigin);
  for (const relayOrigin of relays) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(15000, resolveRelayTimeoutMs(relayOrigin)));
    try {
      const headers: Record<string, string> = { Accept: '*/*' };
      if (range) headers.Range = range;
      const relayed = await fetch(`${relayOrigin}${url.pathname}${url.search}`, {
        method,
        headers,
        signal: controller.signal,
      });
      if (!relayed.ok && relayed.status !== 206) {
        void relayed.body?.cancel().catch(() => {});
        continue;
      }
      const outHeaders = new Headers(relayed.headers);
      outHeaders.set('Access-Control-Allow-Origin', '*');
      outHeaders.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      outHeaders.set('Access-Control-Allow-Headers', 'Range');
      outHeaders.set(
        'Access-Control-Expose-Headers',
        'Content-Length, Content-Range, Content-Type, Accept-Ranges, Content-Disposition'
      );
      void localRes.body?.cancel().catch(() => {});
      return new Response(method === 'HEAD' ? null : relayed.body, {
        status: relayed.status,
        headers: outHeaders,
      });
    } catch {
      // try next relay
    } finally {
      clearTimeout(timer);
    }
  }

  return localRes;
}

function isAvailableStreamsBody(bodyText: string): boolean {
  try {
    const parsed = JSON.parse(bodyText);
    return Boolean(parsed?.available && Array.isArray(parsed?.sources) && parsed.sources.length > 0);
  } catch {
    return false;
  }
}

function getEdgeCache(): { match: (req: Request) => Promise<Response | undefined>; put: (req: Request, res: Response) => Promise<void> } | null {
  try {
    const cacheStorage = (globalThis as any).caches;
    return cacheStorage && cacheStorage.default ? cacheStorage.default : null;
  } catch {
    return null;
  }
}

async function handleWithEdgeCache(
  request: Request,
  url: URL,
  ctx: ExecutionContextLike | undefined,
  fetcher: () => Promise<Response>,
  shouldPersist: (res: Response, bodyText: string) => boolean,
  edgeMaxAgeSec: number
): Promise<Response> {
  const bypass = url.searchParams.get('refresh') === '1';
  const cacheUrl = new URL(url.href);
  cacheUrl.searchParams.delete('refresh');
  const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
  const cache = getEdgeCache();

  const cached = cache && !bypass ? await cache.match(cacheKey).catch(() => undefined) : undefined;
  if (cached) {
    const cachedBody = await cached.clone().text().catch(() => '');
    if (shouldPersist(cached, cachedBody)) {
      return cached;
    }
  }

  const liveRes = await fetcher();
  const bodyText = await liveRes.clone().text().catch(() => '');

  if (cache && liveRes.ok && shouldPersist(liveRes, bodyText)) {
    const headers = new Headers(liveRes.headers);
    headers.set('Cache-Control', `public, max-age=${edgeMaxAgeSec}, s-maxage=${edgeMaxAgeSec}`);
    const persistRes = new Response(bodyText, {
      status: liveRes.status,
      headers,
    });
    const putPromise = cache.put(cacheKey, persistRes).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(putPromise);
    else await putPromise;
    return new Response(bodyText, { status: liveRes.status, headers });
  }

  // On transient upstream failure during an explicit refresh, return stale edge-cached entry if present
  if (cache && bypass) {
    const stale = await cache.match(cacheKey).catch(() => undefined);
    if (stale) return stale;
  }

  return liveRes;
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx?: ExecutionContextLike): Promise<Response> {
    const url = new URL(request.url);
    const effectiveRelayUrl = env.WITANIME_RELAY_URL || DEFAULT_WITANIME_RELAY_ORIGINS;
    const subtitleEnv: ProxySubtitleEnv = {
      ...env,
      WITANIME_RELAY_URL: effectiveRelayUrl,
      requestOrigin: url.protocol === 'https:' ? url.origin : undefined,
    };

    if (url.pathname === '/api/health') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
      if (request.method === 'GET') {
        return Response.json(
          { ok: true, service: 'diynosk-worker' },
          {
            headers: {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Methods': 'GET, OPTIONS',
              'Cache-Control': 'no-store',
            },
          }
        );
      }
    }

    if (url.pathname === '/api/subtitles') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
      if (request.method === 'GET') {
        return handleSubtitleSearchRequest(url, subtitleEnv);
      }
    }

    if (url.pathname === '/api/subtitles/file') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
      if (request.method === 'GET') {
        return handleSubtitleFileRequest(url, subtitleEnv);
      }
    }

    if (url.pathname === '/api/streams/direct') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
      if (request.method === 'GET') {
        return handleWithEdgeCache(
          request,
          url,
          ctx,
          async () => {
            const localRes = await handleDirectStreamsRequest(url);
            return fetchJsonRelayFallback(url, env, localRes, isAvailableStreamsBody);
          },
          (res, body) => res.ok && isAvailableStreamsBody(body),
          300
        );
      }
    }

    if (url.pathname === '/api/media/proxy') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': 'Range',
          },
        });
      }
      if (request.method === 'GET' || request.method === 'HEAD') {
        return fetchMediaProxyWithRelayFallback(request, url, env);
      }
    }

    if (url.pathname === '/api/witanime/catalog') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
      if (request.method === 'GET') {
        return handleWithEdgeCache(
          request,
          url,
          ctx,
          () =>
            fetchFromWitAnimeRelayOrLocal(
              url,
              env,
              () => handleWitAnimeCatalogRequest(url),
              isValidWitCatalogBody
            ),
          (res, body) => res.ok && isValidWitCatalogBody(body),
          1800
        );
      }
    }

    if (url.pathname === '/api/witanime/anime') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
      if (request.method === 'GET') {
        return handleWithEdgeCache(
          request,
          url,
          ctx,
          () =>
            fetchFromWitAnimeRelayOrLocal(
              url,
              env,
              () => handleWitAnimeAnimeRequest(url),
              isValidWitAnimeDetailBody
            ),
          (res, body) => res.ok && isValidWitAnimeDetailBody(body),
          21600
        );
      }
    }

    if (url.pathname === '/api/witanime/sources') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
      if (request.method === 'GET') {
        return handleWithEdgeCache(
          request,
          url,
          ctx,
          () =>
            resolveEdgeWitSourcesWithRelayAndSharedCache({
              url,
              relayEnv: effectiveRelayUrl,
              localHandler: (effectiveUrl) => handleWitAnimeSourcesRequest(effectiveUrl),
            }),
          (res, body) => res.ok && isValidWitSourcesBody(body),
          604800
        );
      }
    }

    if (url.pathname === '/api/arabic/sources') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
      if (request.method === 'GET') {
        return handleWithEdgeCache(
          request,
          url,
          ctx,
          async () => {
            const localRes = await handleArabicAnimeSourcesRequest(url);
            return fetchJsonRelayFallback(url, env, localRes, isAvailableStreamsBody);
          },
          (res, body) => {
            if (!res.ok) return false;
            try {
              const parsed = JSON.parse(body);
              const slug = String(parsed?.slug || '');
              return Boolean(
                parsed?.available &&
                  (slug.startsWith('a4u--') || slug.startsWith('risto--')) &&
                  !slug.startsWith('myseed--') &&
                  !slug.startsWith('aflaam--') &&
                  !slug.startsWith('cimaclub--') &&
                  Array.isArray(parsed?.sources) &&
                  parsed.sources.length > 0
              );
            } catch {
              return false;
            }
          },
          1800
        );
      }
    }

    if (url.pathname.startsWith('/api/')) {
      return Response.json(
        { error: 'Method or API endpoint not supported.' },
        {
          status: request.method === 'GET' || request.method === 'OPTIONS' ? 404 : 405,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
          },
        }
      );
    }

    return env.ASSETS.fetch(request);
  },
};
