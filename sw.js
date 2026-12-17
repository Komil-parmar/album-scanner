// Offline support. The big scanner engine (opencv.js) is served from the cache; the app's own
// small files are fetched fresh when online (falling back to the cache offline), so updates
// reach the phone on the next open instead of being stuck on the first version forever.
const V = 'albumscan-v4';
const FILES = ['./', 'index.html', 'app.js', 'detect.js', 'opencv.js', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png'];
const CACHE_FIRST = /opencv\.js$|\.png$|\.svg$/;
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (/\/api\/|\/laptop\//.test(new URL(req.url).pathname)) return; // laptop server: always live
  if (CACHE_FIRST.test(new URL(req.url).pathname)) {
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((r) => r || fetch(req)));
    return;
  }
  e.respondWith(
    fetch(req).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(V).then((c) => c.put(req, copy)); }
      return r;
    }).catch(() => caches.match(req, { ignoreSearch: true }))
  );
});
