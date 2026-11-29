/* Busy Brewing service worker. Template: the build (vite.config.ts) fills in
   the version and the list of app files, and writes it to dist/sw.js.

   It keeps the app itself on the device so the counter opens with no internet.
   It never handles data: orders and the menu are stored by the app in
   IndexedDB, and Supabase requests always go straight to the network. */
const VERSION = "__VERSION__";
const PRECACHE = self.__PRECACHE__;
const FONT_CSS = self.__FONT_CSS__;
const SHELL = `bb-shell-${VERSION}`;
const FONTS = "bb-fonts-v1";
const INDEX = "/index.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all([
      // All or nothing: a half-downloaded version is never used.
      caches
        .open(SHELL)
        .then((cache) =>
          cache.addAll(
            PRECACHE.map((url) => new Request(url, { cache: "reload" })),
          ),
        ),
      // Best effort: without fonts the counter still works, in fallback fonts.
      warmFonts().catch(() => {}),
    ]),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith("bb-shell-") && key !== SHELL)
          await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

// The page asks for this when staff tap "Update" (see src/pwa.ts).
self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com"
  ) {
    event.respondWith(font(req));
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (req.mode === "navigate" && !/\.[a-z0-9]+$/i.test(url.pathname)) {
    // Every page is the same single-page app: open it from the device at once.
    event.respondWith(
      caches
        .match(INDEX, { cacheName: SHELL })
        .then((hit) => hit || fetch(req)),
    );
    return;
  }
  if (PRECACHE.includes(url.pathname))
    event.respondWith(
      caches
        .match(url.pathname, { cacheName: SHELL })
        .then((hit) => hit || fetch(req)),
    );
});

// Fonts are versioned by URL: keep the first copy so the counter looks right
// offline. (Google varies them by Sec-Fetch-* headers, hence ignoreVary.)
async function font(req) {
  const cache = await caches.open(FONTS);
  const hit = await cache.match(req, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  // The stylesheet comes from a CSS @import, so the page's copy is opaque (no-cors).
  if (res.ok || res.type === "opaque") await cache.put(req, res.clone());
  return res;
}

// On the first visit the page loads its fonts before this worker is in
// control, so fetch them here: the stylesheets plus their Latin font files.
async function warmFonts() {
  const cache = await caches.open(FONTS);
  const keep = async (url) => {
    if (await cache.match(url, { ignoreVary: true })) return null;
    const res = await fetch(url, { mode: "cors" });
    if (!res.ok) return null;
    await cache.put(url, res.clone());
    return res;
  };
  await Promise.all(
    FONT_CSS.map(async (url) => {
      const res = await keep(url);
      if (!res) return;
      const css = await res.text();
      const files = [
        ...css.matchAll(
          /\/\* latin \*\/[^}]*?url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g,
        ),
      ].map((m) => m[1]);
      await Promise.all([...new Set(files)].map(keep));
    }),
  );
}
