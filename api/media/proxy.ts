import { handleMediaProxyRequest } from '../../server/mediaProxy.ts';

export async function GET(request: Request): Promise<Response> {
  return handleMediaProxyRequest(new URL(request.url), {
    range: request.headers.get('Range'),
    ifRange: request.headers.get('If-Range'),
    method: 'GET',
  });
}

export async function HEAD(request: Request): Promise<Response> {
  return handleMediaProxyRequest(new URL(request.url), {
    range: request.headers.get('Range'),
    ifRange: request.headers.get('If-Range'),
    method: 'HEAD',
  });
}

export function OPTIONS(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, If-Range, Content-Type',
      'Access-Control-Expose-Headers':
        'Content-Length, Content-Range, Content-Type, Accept-Ranges, Content-Disposition, ETag, Last-Modified, X-Diynosk-Proxy-Reason',
    },
  });
}
