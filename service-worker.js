const CACHE_NAME = "mirr-dict-v1";
const APP_ASSETS = [
  "./",
  "./index.html",
  "./service-worker.js",
  "./js/app.js",
  "./css/style.css",
  "./data/dictionary.csv",
  "./data/language.csv",
  "./data/message.csv",
  "./manifest.webmanifest",
  "./image/icon-64.png",
  "./image/icon-192.png",
  "./image/icon-512.png",
  "./image/rq-inn-logo.png",
  "./font/GloranthaCoreRunes1.5.woff2"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (!response || response.status !== 200 || response.type !== "basic") return response;
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        return response;
      });
    })
  );
});
