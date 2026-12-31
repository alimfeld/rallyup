const CACHE = 'rallyup';
const ASSETS = [
  './', './index.html', './src/style.css',
  './src/main.js', './src/app.js', './src/ui.js', './src/model.js', './src/storage.js',
  './src/rules.js', './src/schedule.js', './src/derive.js', './src/standings.js', './src/history.js',
  './vendor/preact/dist/preact.module.js', './vendor/preact/hooks/dist/hooks.module.js', './vendor/htm/dist/htm.module.js',
  './manifest.webmanifest', './icons/icon.svg', './icons/apple-touch-icon.png', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});
// Network-first, so every successful load refreshes the cache and no version bump is needed.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return res;
    }).catch(() =>
      caches.match(e.request).then(hit =>
        hit || (e.request.mode === 'navigate' ? caches.match('./index.html') : Response.error())
      )
    )
  );
});
