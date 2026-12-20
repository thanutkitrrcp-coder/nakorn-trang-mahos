// NAKORN TRANG MAHOS — PWA Service Worker (v5.6)
// L11: the cache version comes from the registration URL (/sw.js?v=<Core.APP_VERSION>), so the
//      app version lives in one place only (public/mahos-core.js → APP_VERSION).
// L10: the page and its files are served from cache first and refreshed in the background
//      (stale-while-revalidate), so the app opens instantly on slow school Wi-Fi. Page + JS always come
//      from the same cache generation; a new deploy is picked up on the next open (the app shows a
//      "new version" notice when the server reports a newer version). Without a cached copy the
//      network is used, with a 3-second timeout for pages.
// M9:  missing optional files (e.g. icon.svg) no longer break the offline install.
const VERSION = new URL(self.location.href).searchParams.get('v') || 'dev';
const CACHE_NAME = 'mahos-pwa-' + VERSION;
// v5.7 fix: '/index.html' is NOT fetched separately any more. Cloudflare answers /index.html with a
// redirect to '/', and a redirected response stored as the page makes the browser refuse to open the
// app (ERR_FAILED) on the next visit. '/' is fetched once and stored under the '/index.html' key.
const CORE_ASSETS = [
  '/',
  '/styles.css',
  '/manifest.json',
  '/mahos-core.js',
  '/js/report.js',
  '/js/state.js',
  '/js/audio.js',
  '/js/qr.js',
  '/js/board.js',
  '/js/ws.js',
  '/js/modals.js',
  '/js/hub.js',
  '/js/app.js',
  '/js/ai.js',
  '/js/ai-play.js',
  '/js/ai-worker.js',
  '/js/ai-strong.js',
  '/js/ext-analysis.js',
  '/js/ext-match.js',
  '/js/puzzle.js',
  '/js/puzzle-play.js',
  '/js/puzzles-builtin.js',
  '/js/review.js',
  '/js/review-ui.js',
  '/js/journal.js',
  '/js/journal-ui.js',
  '/js/srs.js',
  '/js/homework.js',
  '/js/homework-ui.js',
  '/js/club.js',
  '/js/club-ui.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png'
];
const OPTIONAL_ASSETS = ['/icon.svg', '/icons/icon-192-maskable.png', '/icons/icon-512-maskable.png'];
const NAV_TIMEOUT_MS = 3000;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Fetch each file separately so one 404 does not abort the whole install
    await Promise.all([...CORE_ASSETS, ...OPTIONAL_ASSETS].map(async (path) => {
      try {
        const res = await fetch(path, { cache: 'reload' });
        if (res.ok && !res.redirected) await cache.put(path === '/' ? '/index.html' : path, res);
      } catch (_) {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter(k => k.startsWith('mahos-pwa-') && k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function cacheKeyFor(url) {
  return url.pathname === '/' ? '/index.html' : url.pathname;
}

async function putIfOk(cache, key, res) {
  if (res && res.status === 200 && res.type === 'basic' && !res.redirected) {
    try { await cache.put(key, res.clone()); } catch (_) {}
  }
  return res;
}

// A redirected response can never be used to answer a page navigation; old caches (v5.6.x) may hold one.
function usable(res) {
  if (!res || !res.redirected) return res;
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function staleWhileRevalidate(event, url) {
  const cache = await caches.open(CACHE_NAME);
  const key = cacheKeyFor(url);
  const cached = usable(await cache.match(key));
  const network = fetch(event.request).then(res => putIfOk(cache, key, res)).then(usable).catch(() => null);
  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  const res = await network;
  return res || new Response('Offline', { status: 503 });
}

async function networkFirstWithTimeout(event, url) {
  const cache = await caches.open(CACHE_NAME);
  const key = cacheKeyFor(url);
  const network = fetch(event.request).then(res => putIfOk(cache, key, res));
  const timeout = new Promise(resolve => setTimeout(() => resolve(null), NAV_TIMEOUT_MS));
  try {
    const res = await Promise.race([network, timeout]);
    if (res) return res;
  } catch (_) {}
  const cached = usable(await cache.match(key) || await cache.match('/index.html'));
  if (cached) {
    event.waitUntil(network.catch(() => {}));
    return cached;
  }
  try { return await network; } catch (_) { return new Response('Offline', { status: 503 }); }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/')) return;

  const isPage = req.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html');
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(cacheKeyFor(url));
    if (hit) return staleWhileRevalidate(event, url);
    return isPage ? networkFirstWithTimeout(event, url) : staleWhileRevalidate(event, url);
  })());
});
