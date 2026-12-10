import { handleSubtitleFileRequest, handleSubtitleSearchRequest, type ProxySubtitleEnv } from './server/subtitleProxy.ts';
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
}

interface ExecutionContextLike {
  waitUntil?: (promise: Promise<unknown>) => void;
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
    return cached;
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

    if (url.pathname === '/api/subtitles' && request.method === 'GET') {
      return handleSubtitleSearchRequest(url, env);
    }

    if (url.pathname === '/api/subtitles/file') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
          },
        });
      }
      if (request.method === 'GET') {
        return handleSubtitleFileRequest(url, env);
      }
    }

    if (url.pathname === '/api/witanime/catalog' && request.method === 'GET') {
      return handleWithEdgeCache(
        request,
        url,
        ctx,
        () => handleWitAnimeCatalogRequest(url),
        (res, body) => {
          if (!res.ok) return false;
          try {
            const parsed = JSON.parse(body);
            return Array.isArray(parsed?.items) && parsed.items.length > 0 && !parsed.rateLimited;
          } catch {
            return false;
          }
        },
        1800
      );
    }

    if (url.pathname === '/api/witanime/anime' && request.method === 'GET') {
      return handleWithEdgeCache(
        request,
        url,
        ctx,
        () => handleWitAnimeAnimeRequest(url),
        (res, body) => {
          if (!res.ok) return false;
          try {
            const parsed = JSON.parse(body);
            return Boolean(parsed?.slug);
          } catch {
            return false;
          }
        },
        21600
      );
    }

    if (url.pathname === '/api/witanime/sources' && request.method === 'GET') {
      return handleWithEdgeCache(
        request,
        url,
        ctx,
        () => handleWitAnimeSourcesRequest(url),
        (res, body) => {
          if (!res.ok) return false;
          try {
            const parsed = JSON.parse(body);
            return Boolean(parsed?.available && Array.isArray(parsed?.sources) && parsed.sources.length > 0);
          } catch {
            return false;
          }
        },
        604800
      );
    }

    return env.ASSETS.fetch(request);
  },
};
