const CACHE = "chkt-v22";
const ASSETS = ["./", "index.html", "app.css", "app.js", "fonts.css", "telegram-web-app.js", "schedule.json", "exams.json", "changelog.json",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon-180.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;

  // запросы с ?t= и ?g= не кэшируем, иначе кэш растёт на каждый запуск
  if (url.search) {
    e.respondWith(
      fetch(e.request).catch(() => caches.match(url.pathname, { ignoreSearch: true }))
    );
    return;
  }

  e.respondWith(
    (async () => {
      try {
        const fresh = await fetch(e.request);
        if (fresh.ok) {
          const cache = await caches.open(CACHE);
          cache.put(e.request, fresh.clone());
        }
        return fresh;
      } catch (err) {
        const cached = await caches.match(e.request, { ignoreSearch: true });
        if (cached) return cached;
        if (e.request.mode === "navigate") {
          const shell = await caches.match("./");
          if (shell) return shell;
        }
        throw err;
      }
    })()
  );
});
