// Service Worker: hält die Dateien der App auf dem Gerät, damit sie auch im Funkloch startet.
// API-Antworten werden hier bewusst NICHT gespeichert (keine personenbezogenen Daten im Cache).
const VERSION = 'lokbuch-v3';
const FILES = [
  '/',
  '/index.html',
  '/css/app.css',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/js/app.js',
  '/js/api.js',
  '/js/dom.js',
  '/js/store.js',
  '/js/ui.js',
  '/js/icons.js',
  '/js/views/login.js',
  '/js/views/home.js',
  '/js/views/entry.js',
  '/js/views/admin.js',
  '/js/views/settings.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Netz zuerst (immer aktuelle Version), bei Funkloch die gespeicherte Datei.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok && FILES.includes(url.pathname)) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(async () => (await caches.match(event.request)) ?? (await caches.match('/index.html'))),
  );
});
