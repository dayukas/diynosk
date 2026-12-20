import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import dotenv from 'dotenv';
import { handleArabicAnimeSourcesRequest } from './server/anime4upFallback.ts';
import { handleDirectStreamsRequest } from './server/directProviders.ts';
import { handleMediaProxyRequest } from './server/mediaProxy.ts';
import { handleSubtitleFileRequest, handleSubtitleSearchRequest } from './server/subtitleProxy.ts';
import { DEFAULT_WITANIME_RELAY_ORIGINS } from './server/witanimeEdgeHelper.ts';
import {
  handleWitAnimeAnimeRequest,
  handleWitAnimeCatalogRequest,
  handleWitAnimeSourcesRequest,
} from './server/witanimeProxy.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const app = express();
const httpServer = http.createServer(app);

async function sendWebResponse(res: express.Response, webRes: Response) {
  res.status(webRes.status);
  webRes.headers.forEach((value, key) => {
    // Strip hop-by-hop headers when re-streaming via Node/Express
    const lower = key.toLowerCase();
    if (lower === 'transfer-encoding' || lower === 'connection') return;
    res.setHeader(key, value);
  });
  if (!webRes.body) {
    res.end();
    return;
  }
  const nodeStream = Readable.fromWeb(webRes.body as unknown as NodeWebReadableStream);
  const cleanup = () => {
    if (!res.writableEnded) {
      nodeStream.destroy();
      void webRes.body?.cancel().catch(() => {});
    }
  };
  res.once('close', cleanup);
  nodeStream.once('error', () => {
    if (!res.headersSent) {
      res.status(502);
    }
    res.end();
  });
  res.flushHeaders();
  nodeStream.pipe(res);
}

function parseLocalRequestUrl(req: express.Request): URL | null {
  const raw = req.originalUrl || req.url || '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  try {
    return new URL(raw, `http://127.0.0.1:${PORT}`);
  } catch {
    return null;
  }
}

function getIncomingExternalOrigin(req: express.Request): string | undefined {
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0]?.trim();
  if (!rawHost) return undefined;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0]?.trim().toLowerCase();
  return `${proto === 'http' ? 'http' : 'https'}://${rawHost}`;
}

app.use((req, res, next) => {
  const raw = req.originalUrl || req.url || '/';
  if (raw.startsWith('//api/') || raw === '//api') {
    res.status(400).json({ error: 'Malformed API request URL.' });
    return;
  }
  if (raw.startsWith('/api/')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader(
      'Access-Control-Allow-Methods',
      raw.startsWith('/api/media/proxy') ? 'GET, HEAD, OPTIONS' : 'GET, OPTIONS'
    );
    if (req.method === 'OPTIONS') {
      res.setHeader(
        'Access-Control-Allow-Headers',
        raw.startsWith('/api/media/proxy') ? 'Range, If-Range, Content-Type' : 'Content-Type'
      );
      if (raw.startsWith('/api/media/proxy')) {
        res.setHeader(
          'Access-Control-Expose-Headers',
          'Content-Length, Content-Range, Content-Type, Accept-Ranges, Content-Disposition, ETag, Last-Modified, X-Diynosk-Proxy-Reason'
        );
      }
      res.status(204).end();
      return;
    }
  }
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'diynosk-server' });
});

app.get('/api/subtitles', async (req, res) => {
  const url = parseLocalRequestUrl(req);
  if (!url) {
    res.status(400).json({ error: 'Malformed request URL.' });
    return;
  }
  try {
    const webRes = await handleSubtitleSearchRequest(url, {
      SUBDL_API_KEY: process.env.SUBDL_API_KEY,
      WYZIE_API_KEY: process.env.WYZIE_API_KEY,
      WITANIME_RELAY_URL: process.env.WITANIME_RELAY_URL || DEFAULT_WITANIME_RELAY_ORIGINS,
      requestOrigin: getIncomingExternalOrigin(req),
    });
    await sendWebResponse(res, webRes);
  } catch {
    res.status(500).json({ error: 'Failed to search subtitles.' });
  }
});

app.get('/api/subtitles/file', async (req, res) => {
  const url = parseLocalRequestUrl(req);
  if (!url) {
    res.status(400).json({ error: 'Malformed request URL.' });
    return;
  }
  try {
    const webRes = await handleSubtitleFileRequest(url, {
      SUBDL_API_KEY: process.env.SUBDL_API_KEY,
      WYZIE_API_KEY: process.env.WYZIE_API_KEY,
      WITANIME_RELAY_URL: process.env.WITANIME_RELAY_URL || DEFAULT_WITANIME_RELAY_ORIGINS,
      requestOrigin: getIncomingExternalOrigin(req),
    });
    await sendWebResponse(res, webRes);
  } catch {
    res.status(500).json({ error: 'Failed to fetch subtitle file.' });
  }
});

app.get('/api/witanime/catalog', async (req, res) => {
  const url = parseLocalRequestUrl(req);
  if (!url) {
    res.status(400).json({ error: 'Malformed request URL.' });
    return;
  }
  try {
    const webRes = await handleWitAnimeCatalogRequest(url);
    await sendWebResponse(res, webRes);
  } catch {
    res.status(500).json({ items: [], source: 'WitAnime', error: 'Failed to load WitAnime catalog.' });
  }
});

app.get('/api/witanime/anime', async (req, res) => {
  const url = parseLocalRequestUrl(req);
  if (!url) {
    res.status(400).json({ error: 'Malformed request URL.' });
    return;
  }
  try {
    const webRes = await handleWitAnimeAnimeRequest(url);
    await sendWebResponse(res, webRes);
  } catch {
    res.status(500).json({ error: 'Failed to load WitAnime anime details.' });
  }
});

app.get('/api/witanime/sources', async (req, res) => {
  const url = parseLocalRequestUrl(req);
  if (!url) {
    res.status(400).json({ error: 'Malformed request URL.' });
    return;
  }
  try {
    const webRes = await handleWitAnimeSourcesRequest(url);
    await sendWebResponse(res, webRes);
  } catch {
    res.status(500).json({ available: false, reason: 'Failed to resolve WitAnime sources.' });
  }
});

app.get('/api/arabic/sources', async (req, res) => {
  const url = parseLocalRequestUrl(req);
  if (!url) {
    res.status(400).json({ error: 'Malformed request URL.' });
    return;
  }
  try {
    const webRes = await handleArabicAnimeSourcesRequest(url);
    await sendWebResponse(res, webRes);
  } catch {
    res.status(500).json({ available: false, reason: 'Failed to resolve Arabic sources.' });
  }
});

app.get('/api/streams/direct', async (req, res) => {
  const url = parseLocalRequestUrl(req);
  if (!url) {
    res.status(400).json({ error: 'Malformed request URL.' });
    return;
  }
  try {
    const webRes = await handleDirectStreamsRequest(url);
    await sendWebResponse(res, webRes);
  } catch {
    res.status(500).json({ available: false, reason: 'Failed to resolve direct streams.' });
  }
});

app.all('/api/media/proxy', async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, If-Range, Content-Type');
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Content-Type, Accept-Ranges, Content-Disposition, ETag, Last-Modified, X-Diynosk-Proxy-Reason'
    );
    res.status(204).end();
    return;
  }
  const url = parseLocalRequestUrl(req);
  if (!url) {
    res.status(400).json({ error: 'Malformed request URL.' });
    return;
  }
  try {
    const webRes = await handleMediaProxyRequest(url, {
      range: typeof req.headers.range === 'string' ? req.headers.range : null,
      ifRange: typeof req.headers['if-range'] === 'string' ? req.headers['if-range'] : null,
      method: req.method,
    });
    await sendWebResponse(res, webRes);
  } catch {
    res.status(502).json({ error: 'Failed to proxy stream.' });
  }
});

app.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

async function startServer() {
  const distDir = path.resolve(import.meta.dirname, 'dist');
  const indexHtml = path.join(distDir, 'index.html');
  const isDevCommand =
    process.env.npm_lifecycle_event === 'dev' ||
    process.execArgv.some((arg) => arg.includes('tsx'));
  const useProdStatic =
    process.env.NODE_ENV === 'production' || (!isDevCommand && fs.existsSync(indexHtml));

  if (!useProdStatic) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output missing.');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`DIYNOSK server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
