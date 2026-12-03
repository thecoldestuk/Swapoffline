// Saves the app and its AI models on the phone so it works with no internet after the first visit.
const CACHE = "genjutsu-offline-v1";
const SHELL = ["./", "index.html", "app.js", "manifest.json", "icon.svg"];
const CDN_HOSTS = ["cdn.jsdelivr.net", "storage.googleapis.com"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.method !== "GET") return;
  const u = new URL(r.url);
  const same = u.origin === location.origin;
  if (!same && !CDN_HOSTS.includes(u.hostname)) return;
  const save = (res) => {
    if (res && (res.ok || res.type === "opaque")) { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(r, cp)); }
    return res;
  };
  if (same) { // our own files: try network first so updates arrive, fall back to the saved copy offline
    e.respondWith(fetch(r).then(save).catch(() => caches.match(r, { ignoreSearch: true })));
  } else {    // big library + model files: saved copy first
    e.respondWith(caches.match(r).then((hit) => hit || fetch(r).then(save)));
  }
});
