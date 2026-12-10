import { handleSubtitleSearchRequest } from '../server/subtitleProxy.ts';

export async function GET(request: Request): Promise<Response> {
  return handleSubtitleSearchRequest(new URL(request.url), {
    SUBDL_API_KEY: process.env.SUBDL_API_KEY,
    WYZIE_API_KEY: process.env.WYZIE_API_KEY,
  });
}

export function OPTIONS(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
    },
  });
}
