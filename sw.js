// ==========================================
// SERVICE WORKER - GRADEBOX MONITORING V2
// ==========================================
const APP_VERSION = 'v2.2.1';
const NAV_TIMEOUT_MS = 4000;
const SHELL_CACHE = `gbx-shell-${APP_VERSION}`;
const ASSET_CACHE = `gbx-assets-${APP_VERSION}`;
const CACHE_NAME_PREFIXES = /^(gbx-|gradebox)/i;

const APP_SHELL_URLS = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

const CDN_ASSET_URLS = [
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Roboto+Mono:wght@400;500;600&display=swap',
  'https://cdn.tailwindcss.com',
  'https://unpkg.com/@phosphor-icons/web',
  'https://cdn.jsdelivr.net/npm/chart.js',
  'https://cdn.jsdelivr.net/npm/sweetalert2@11',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
];

const STATIC_CDN_HOSTS = new Set([
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdn.tailwindcss.com',
  'unpkg.com',
  'cdn.jsdelivr.net'
]);

const BYPASS_HOSTS = [
  'script.google.com',
  'script.googleusercontent.com',
  'dropboxusercontent.com',
  'dropbox.com',
  'api.maptiler.com',
  'server.arcgisonline.com'
];

function shouldBypassHost(hostname) {
  const h = hostname.toLowerCase();
  return BYPASS_HOSTS.some((domain) => h === domain || h.endsWith('.' + domain));
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shellCache = await caches.open(SHELL_CACHE);
    await shellCache.addAll(
      APP_SHELL_URLS.map((url) => new Request(url, { cache: 'reload' }))
    );

    const assetCache = await caches.open(ASSET_CACHE);
    await Promise.allSettled(
      CDN_ASSET_URLS.map(async (url) => {
        const res = await fetch(new Request(url, { mode: 'cors', credentials: 'omit' }));
        if (res.ok) await assetCache.put(url, res);
      })
    );

    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => CACHE_NAME_PREFIXES.test(key) && key !== SHELL_CACHE && key !== ASSET_CACHE)
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (!event.data || !event.data.type) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (event.data.type === 'CLEAR_APP_CACHE') {
    event.waitUntil(
      caches.keys().then((keys) =>
        Promise.all(
          keys
            .filter((key) => CACHE_NAME_PREFIXES.test(key))
            .map((key) => caches.delete(key))
        )
      )
    );
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;

  let url;
  try { url = new URL(request.url); } catch (err) { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (shouldBypassHost(url.hostname)) return;

  const isSameOrigin = url.origin === self.location.origin;
  if (isSameOrigin && url.pathname.endsWith('/sw.js')) return;

  if (isSameOrigin && request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request, url));
    return;
  }

  if (isSameOrigin) {
    event.respondWith(staleWhileRevalidate(event, request, SHELL_CACHE));
    return;
  }

  if (STATIC_CDN_HOSTS.has(url.hostname.toLowerCase())) {
    event.respondWith(staleWhileRevalidate(event, request, ASSET_CACHE));
  }
});

async function networkFirstNavigation(request, url) {
  const cache = await caches.open(SHELL_CACHE);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NAV_TIMEOUT_MS);

  try {
    const networkRes = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);
    if (networkRes && networkRes.ok && networkRes.type === 'basic') {
      try {
        await cache.put('./index.html', networkRes.clone());
        if (!url.search) await cache.put(request, networkRes.clone());
      } catch (e) {}
    }
    return networkRes;
  } catch (err) {
    clearTimeout(timer);
    const cached =
      (await cache.match(request)) ||
      (await cache.match('./index.html')) ||
      (await cache.match('./'));

    if (cached) return cached;

    return new Response(
      '<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline - Gradebox v2</title></head><body style="font-family:sans-serif;text-align:center;padding:40px;color:#22577a;"><h2>Anda Sedang Offline</h2><p>Halaman belum tersimpan di cache perangkat. Hubungkan ke internet lalu muat ulang.</p></body></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

async function staleWhileRevalidate(event, request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const networkPromise = fetch(request)
    .then(async (networkRes) => {
      if (networkRes && (networkRes.ok || networkRes.type === 'opaque')) {
        try { await cache.put(request, networkRes.clone()); } catch (e) {}
      }
      return networkRes;
    })
    .catch(() => null);

  if (cached) {
    event.waitUntil(networkPromise);
    return cached;
  }

  const networkRes = await networkPromise;
  return networkRes || new Response('', { status: 503, statusText: 'Offline' });
}
