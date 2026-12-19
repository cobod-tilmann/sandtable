// Service worker: caches the whole game so it runs offline.
// Bump CACHE when you deploy a new version.
const CACHE = 'sandtable-v0.6.0-dev';
const FILES = [
  './', 'index.html', 'editor.html', 'manifest.webmanifest', 'css/style.css', 'css/editor.css',
  'js/main.js', 'js/tutorial.js', 'js/flowmap.js', 'js/config.js', 'js/economy.js', 'js/roads.js', 'js/stats.js', 'js/sites.js', 'js/walls.js', 'js/mapfile.js', 'js/editor.js', 'js/map.js', 'js/path.js', 'js/sim.js', 'js/ai.js', 'js/render.js', 'js/input.js', 'js/ui.js', 'js/det.js', 'js/commands.js', 'js/net.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', e => {
  // cache: 'reload' bypasses the browser's HTTP cache so a new version never mixes with old files
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Cache first, fall back to network (and cache what we fetch).
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(res => {
      if (res.ok && new URL(e.request.url).origin === location.origin) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match('index.html')))
  );
});
