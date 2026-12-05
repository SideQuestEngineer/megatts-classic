// App-shell cache only. Model files are cached by Transformers.js / the browser — never by this worker.
const CACHE = "megatts-classic-shell-v1";
const SHELL = ["./", "./index.html", "./style.css", "./app.js", "./text.js", "./audio.js", "./manifest.webmanifest"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => { if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return; e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request))); });
