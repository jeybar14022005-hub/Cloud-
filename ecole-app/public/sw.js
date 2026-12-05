// Service worker : coque de l'application en cache, API toujours réseau d'abord.
const CACHE = 'ecole-v2';
const SHELL = ['/', '/css/app.css', '/js/app.js', '/icons/icon.svg', '/manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/api/') || u.pathname === '/healthz') return;   // jamais de cache pour les données ni la sonde
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); } return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('/'))));
});
self.addEventListener('push', e => { const d = e.data ? e.data.json() : { titre: 'École', corps: '' }; e.waitUntil(self.registration.showNotification(d.titre, { body: d.corps, icon: '/icons/icon.svg' })); });
