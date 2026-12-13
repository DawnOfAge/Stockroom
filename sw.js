// Offline cache for the app shell. Bump VERSION when any file changes.
const VERSION = "stockroom-v221";
const VERSION = "stockroom-v221";
const FILES = ["./", "./index.html", "./manifest.webmanifest", "./icon-180.png", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png", "./vendor/html5-qrcode.min.js", "./app.js", "./i18n.js", "./lang/fr.js", "./lang/es.js", "./config.js", "./vendor/firebase.js", "./brand/procore-logo-white.png", "./brand/procore-logo-dark.png", "./sds/library.js", "./manuals/library.js", "./newfeature.js", "./music.js", "./brand/procore-mark.png", "./brand.js", "./manifest-alt.webmanifest", "./brand/alt-logo-dark.png", "./brand/alt-logo-white.png", "./brand/alt-mark.png", "./brand/alt-icon-180.png", "./brand/alt-icon-192.png", "./brand/alt-icon-512.png", "./vendor/leaflet/leaflet.js", "./vendor/leaflet/leaflet.css"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first (so updates arrive when online), cache as fallback (so it works offline).
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  if (new URL(e.request.url).pathname.endsWith("/version.json")) return; // always straight from the server
  // cache: "no-cache" asks the server every time (cheap when nothing changed), so a phone never
  // keeps running an old copy of the app while it has signal.
  e.respondWith(
    fetch(e.request, { cache: "no-cache" }).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || (/\.(pdf|js)$/.test(new URL(e.request.url).pathname) ? new Response("Not saved on this device", { status: 504 }) : caches.match("./index.html"))))
  );
});
