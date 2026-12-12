const CACHE_NAME = 'global-weather-3d-v1.5';
const RUNTIME_CACHE = 'global-weather-3d-runtime-v1.5';
const MAX_RUNTIME_ENTRIES = 200;
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon.png',
  'https://unpkg.com/maplibre-gl@5.1.0/dist/maplibre-gl.css',
  'https://unpkg.com/maplibre-gl@5.1.0/dist/maplibre-gl.js'
];

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length > maxEntries) {
      await Promise.all(keys.slice(0, keys.length - maxEntries).map((k) => cache.delete(k)));
    }
  } catch (e) { /* cache trimming is best-effort */ }
}

self.addEventListener('install', (event) => {
  // One missing asset (e.g. icon.png) must not fail the whole install:
  // cache each asset independently and keep going on failure.
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          SHELL_ASSETS.map(async (url) => {
            try {
              const res = await fetch(url);
              if (res.ok) await cache.put(url, res);
              else console.warn('[sw] precache skipped (HTTP ' + res.status + '):', url);
            } catch (e) {
              console.warn('[sw] precache failed:', url, e);
            }
          })
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== RUNTIME_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Network-first for live weather APIs, map tiles & Himawari scenes,
  // but actually cache
  // successful responses so the offline fallback below can work.
  if (
    url.hostname.includes('open-meteo.com') ||
    url.hostname.includes('nasa.gov') ||
    url.hostname.includes('arcgisonline.com') ||
    url.hostname.includes('exptech.dev')
  ) {
    event.respondWith(
      fetch(event.request)
        .then(async (res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(RUNTIME_CACHE).then((cache) => {
              cache.put(event.request, clone).then(() => trimCache(RUNTIME_CACHE, MAX_RUNTIME_ENTRIES));
            });
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(event.request);
          if (cached) return cached;
          throw new Error('Offline and no cached tile/data for ' + url.pathname);
        })
    );
    return;
  }

  // Stale-while-revalidate for app shell & CDN library: serve the cached
  // copy instantly, refresh it in the background so updates still land.
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const network = fetch(event.request)
        .then(async (res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return res;
        })
        .catch(() => undefined);
      return cached || network.then((res) => {
        if (!res) throw new Error('Offline and no cached copy for ' + url.pathname);
        return res;
      });
    })
  );
});
