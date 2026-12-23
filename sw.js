/* Service worker : l'appli s'ouvre même sans réseau (gymnase). Les données, elles, vivent dans IndexedDB, pas ici. */
var CACHE = 'volants-v23';
var FILES = ['./', 'index.html', 'style.css', 'fonts/figtree.woff2', 'ui.js', 'app.js', 'core.js', 'compta.js', 'compta-core.js', 'lock.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

/* « reload » : fichiers pris sur le site et non dans le cache du navigateur, pour ne jamais mélanger deux versions. */
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES.map(function (f) { return new Request(f, { cache: 'reload' }); })); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return; // les appels vers Google ne sont jamais interceptés
  // Réseau d'abord (pour recevoir les mises à jour), cache en secours hors-ligne.
  e.respondWith(
    fetch(req).then(function (res) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(req, copy); });
      return res;
    }).catch(function () { return caches.match(req).then(function (m) { return m || caches.match('index.html'); }); })
  );
});
