import { handleSubtitleFileRequest, handleSubtitleSearchRequest, type ProxySubtitleEnv } from './server/subtitleProxy.ts';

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

    if (url.pathname === '/api/subtitles/file' && request.method === 'GET') {
      return handleSubtitleFileRequest(url, env);
    }

    return env.ASSETS.fetch(request);
  },
};
