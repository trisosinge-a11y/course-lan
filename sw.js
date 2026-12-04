// Service worker de Course 3D : permet l'installation, accélère le démarrage et garde la page en cache.
// (Le jeu a besoin d'Internet pour jouer : solo et multijoueur passent par le serveur.)
const CACHE = 'course3d-v2.01.17', SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.pathname === '/ping') return;                      // jamais de cache pour le test de réveil
  if (u.origin === location.origin) {
    // page et icônes : le réseau d'abord (toujours la dernière version) ; si le serveur met > 4 s à répondre
    // (réveil de Render gratuit) ou est injoignable, on affiche la copie en cache
    e.respondWith(new Promise(resolve => {
      const timer = setTimeout(() => caches.match(r).then(c => c && resolve(c)), 4000);
      fetch(r).then(n => {
        clearTimeout(timer); const copy = n.clone(); caches.open(CACHE).then(c => c.put(r, copy)); resolve(n);
      }).catch(() => { clearTimeout(timer); caches.match(r).then(c => resolve(c || Response.error())); });
    }));
  } else if (u.hostname === 'cdnjs.cloudflare.com') {      // three.js : cache d'abord
    e.respondWith(caches.match(r).then(c => c || fetch(r).then(n => { const copy = n.clone(); caches.open(CACHE).then(k => k.put(r, copy)); return n; })));
  }
});
