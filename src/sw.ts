/// <reference lib="es2022" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, StaleWhileRevalidate } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { handleYoruOfflineRequest } from './services/yoruOffline/rangeServer';
import { YORU_OFFLINE_ROUTE_PREFIX } from './services/yoruOffline/types';

interface SwGlobalScope {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
  location: Location;
  skipWaiting: () => Promise<void>;
  addEventListener: (
    type: string,
    listener: (event: any) => void
  ) => void;
}

const sw = self as unknown as SwGlobalScope;

// Immediately activate updates so offline playback routes work on first reload
void sw.skipWaiting();
clientsClaim();

// Intercept YORU-ENC encrypted offline media routes BEFORE Workbox
sw.addEventListener('fetch', (event: any) => {
  const req: Request = event.request;
  if (!req || (req.method !== 'GET' && req.method !== 'HEAD')) return;
  let parsed: URL;
  try {
    parsed = new URL(req.url);
  } catch {
    return;
  }
  if (parsed.origin !== sw.location.origin) return;
  if (!parsed.pathname.startsWith(YORU_OFFLINE_ROUTE_PREFIX)) return;

  event.respondWith(handleYoruOfflineRequest(req));
});

// Existing DIYNOSK Workbox precaching & runtime caching rules
cleanupOutdatedCaches();
precacheAndRoute((self as unknown as SwGlobalScope).__WB_MANIFEST || []);

registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [
      /^\/api\//,
      /^\/offline-media\//,
      /^\/__yoru_offline__\//,
      /^\/robots\.txt$/,
      /^\/sitemap\.xml$/,
      /^\/google[a-z0-9]+\.html$/i,
    ],
  })
);

registerRoute(
  /^https:\/\/fonts\.googleapis\.com\/.*/i,
  new CacheFirst({
    cacheName: 'google-fonts-cache',
    plugins: [
      new ExpirationPlugin({ maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  })
);

registerRoute(
  /^https:\/\/fonts\.gstatic\.com\/.*/i,
  new CacheFirst({
    cacheName: 'gstatic-fonts-cache',
    plugins: [
      new ExpirationPlugin({ maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  })
);

registerRoute(
  /^https:\/\/(?:image\.tmdb\.org|s4\.anilist\.co|cdn\.myanimelist\.net|images\.witanime\.site|artworks\.thetvdb\.com)\/.*/i,
  new CacheFirst({
    cacheName: 'media-artwork-cache',
    plugins: [
      new ExpirationPlugin({ maxEntries: 350, maxAgeSeconds: 60 * 60 * 24 * 14 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  })
);

registerRoute(
  /^https:\/\/api\.themoviedb\.org\/3\/.*/i,
  new StaleWhileRevalidate({
    cacheName: 'tmdb-api-cache',
    plugins: [
      new ExpirationPlugin({ maxEntries: 60, maxAgeSeconds: 60 * 15 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  })
);
