// NEXO Maps service worker v2: red primero para no mezclar versiones.
const CACHE = "nexo-maps-v4";
const ASSETS = ["./", "index.html", "css/app.css?v=4", "js/app.js?v=4", "js/store.js", "js/transit.js", "js/firebase-config.js", "data/stations.json", "assets/icon.png", "assets/logo.png", "manifest.json", "lib/maplibre-gl.js", "lib/maplibre-gl.css"];
self.addEventListener("install", e => e.waitUntil(
  caches.open(CACHE)
    .then(c => Promise.allSettled(ASSETS.map(a => c.add(a))))
    .then(() => self.skipWaiting())
));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())
));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  // Solo mismo origen: CDN, tiles y APIs siempre van a la red.
  if (url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: "no-cache" }).then(r => {
      if (r.ok) {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return r;
    }).catch(async () => {
      const hit = await caches.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      if (e.request.mode === "navigate") return caches.match("index.html", { ignoreSearch: true });
      return Response.error();
    })
  );
});
