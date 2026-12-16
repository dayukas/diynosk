import { handleSubtitleFileRequest } from '../../server/subtitleProxy.ts';
import { DEFAULT_WITANIME_RELAY_ORIGINS } from '../../server/witanimeEdgeHelper.ts';

export async function GET(request: Request): Promise<Response> {
  const reqUrl = new URL(request.url);
  return handleSubtitleFileRequest(reqUrl, {
    SUBDL_API_KEY: process.env.SUBDL_API_KEY,
    WYZIE_API_KEY: process.env.WYZIE_API_KEY,
    WITANIME_RELAY_URL: process.env.WITANIME_RELAY_URL || DEFAULT_WITANIME_RELAY_ORIGINS,
    requestOrigin: reqUrl.protocol === 'https:' ? reqUrl.origin : undefined,
  });
}

export function OPTIONS(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}
