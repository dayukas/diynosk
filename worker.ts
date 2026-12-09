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

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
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
      return handleWitAnimeCatalogRequest(url);
    }

    if (url.pathname === '/api/witanime/anime' && request.method === 'GET') {
      return handleWitAnimeAnimeRequest(url);
    }

    if (url.pathname === '/api/witanime/sources' && request.method === 'GET') {
      return handleWitAnimeSourcesRequest(url);
    }

    return env.ASSETS.fetch(request);
  },
};
