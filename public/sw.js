// NAKORN TRANG MAHOS — PWA Service Worker v5.5.1
const CACHE_NAME = 'mahos-pwa-v5.5.1';
const CORE_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/manifest.json',
  '/icon.svg',
  '/mahos-core.js',
  '/js/state.js',
  '/js/audio.js',
  '/js/qr.js',
  '/js/board.js',
  '/js/ws.js',
  '/js/modals.js',
  '/js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/')) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          const cacheKey = url.pathname === '/' ? '/index.html' : url.pathname;
          caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const cacheKey = url.pathname === '/' ? '/index.html' : url.pathname;
        const cached = await caches.match(cacheKey) || await caches.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') return caches.match('/index.html');
        return new Response('Offline', { status: 503 });
      })
  );
});
