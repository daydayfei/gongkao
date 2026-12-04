const CACHE_NAME = 'gongkaotong-cache-v51';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './review.html',
  './css/desktop.css?v=51',
  './css/mobile.css',
  './js/papers-data.js?v=50',
  './js/app.js?v=51',
  './manifest.json',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS_TO_CACHE))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.map((key) => (key !== CACHE_NAME ? caches.delete(key) : null))
    ))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const reqUrl = new URL(event.request.url);
  // 严禁拦截或缓存 /api/ 云同步接口以及任何非 GET 请求
  if (event.request.method !== 'GET' || reqUrl.pathname.startsWith('/api/')) {
    return;
  }

  const isCoreAsset = event.request.mode === 'navigate' || /\.(html|js|css)$/.test(reqUrl.pathname) || reqUrl.pathname === '/';

  event.respondWith(
    fetch(isCoreAsset ? new Request(event.request, { cache: 'no-cache' }) : event.request)
      .then((response) => {
        if (response && response.status === 200) {
          const responseToCache = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return response;
      })
      .catch(() => {
        return caches.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
          if (cachedResponse) return cachedResponse;
          if (event.request.mode === 'navigate') {
            return caches.match('./index.html');
          }
        });
      })
  );
});
