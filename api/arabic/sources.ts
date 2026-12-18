import { handleArabicAnimeSourcesRequest } from '../../server/anime4upFallback.ts';

export async function GET(request: Request): Promise<Response> {
  return handleArabicAnimeSourcesRequest(new URL(request.url));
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
