const CACHE_NAME = 'gongkaotong-cache-v187';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './practice.html',
  './study.html',
  './radar.html',
  './manage.html',
  './profile.html',
  './review.html',
  './css/desktop.css?v=65',
  './css/mobile.css',
  './css/unified-v2.css?v=58',
  './js/ui-common.js?v=13',
  './js/store.js?v=18',
  './js/local-fs.js?v=5',
  './js/app.js?v=26',
  './js/print-export.js?v=5',
  './js/answer-sheet.js?v=7',
  './js/ai-tutor.js?v=9',
  './js/quant-drill.js?v=2',
  './js/radar.js?v=46',
  './js/hub.js?v=43',
  './js/manage.js?v=22',
  './js/profile.js?v=15',
  './js/study.js?v=7',
  './js/review-dashboard.js?v=1',
  './manifest.json',
  './icons/logo.png',
  './icons/favicon.png',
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

  const isSameOrigin = reqUrl.origin === self.location.origin;
  const isCoreAsset = isSameOrigin && (event.request.mode === 'navigate' || /\.(html|js|css|json)$/.test(reqUrl.pathname) || reqUrl.pathname === '/');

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
