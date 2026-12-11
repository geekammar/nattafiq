/**
 * Nattafiq service worker — minimal, secure, hand-written (no Workbox,
 * no background sync, no offline queue).
 *
 * CACHING POLICY (mirrors src/lib/pwa-cache-policy.ts — a unit test
 * asserts the two lists agree; if you change one, change both):
 * - Cache ONLY explicitly approved static assets (precache list below
 *   + same-origin /_next/static, /brand/, /icons/ files with an
 *   approved extension).
 * - NEVER cache: /api/*, /account, /admin, /g/*, /invite/*,
 *   /my-groups, /my-reservations, /groups, /sign-in, /sign-up,
 *   /_next/data, or any cross-origin request. Navigations are always
 *   network-only; offline they fall back to the branded /offline page —
 *   NEVER a cached group page, NEVER stale commercial information.
 * - Responses with `Cache-Control: no-store` are never stored.
 * - Commercial mutations are NEVER queued for offline replay: there is
 *   no sync/queue code in this file at all.
 * - Updates: this worker NEVER calls skipWaiting() on its own. It only
 *   activates on an explicit SKIP_WAITING message from the page, which
 *   the page sends only after the user accepts the update prompt AND no
 *   form on the page is dirty (see src/components/pwa-register.tsx).
 */
const CACHE_VERSION = "v1";
const CACHE_NAME = `nattafiq-static-${CACHE_VERSION}`;
const OFFLINE_URL = "/offline";

const PRECACHE_URLS = [
  "/offline",
  "/manifest.webmanifest",
  "/brand/logo-icon.svg",
  "/brand/logo-wordmark.svg",
  "/brand/favicon.svg",
  "/brand/app-icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon-180.png",
];

const NEVER_CACHE_PREFIXES = [
  "/api/",
  "/account",
  "/admin",
  "/g/",
  "/invite/",
  "/my-groups",
  "/my-reservations",
  "/groups",
  "/sign-in",
  "/sign-up",
  "/_next/data",
];

const CACHEABLE_EXTENSIONS = [".js", ".css", ".woff", ".woff2", ".ttf", ".svg", ".png", ".webmanifest"];

function isNeverCached(url) {
  if (url.origin !== self.location.origin) return true;
  if (url.pathname === OFFLINE_URL) return false;
  return NEVER_CACHE_PREFIXES.some(
    (prefix) => url.pathname === prefix || url.pathname.startsWith(prefix),
  );
}

function isCacheableStatic(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.includes("..")) return false;
  if (PRECACHE_URLS.includes(url.pathname)) return true;
  const ext = url.pathname.slice(url.pathname.lastIndexOf(".")).toLowerCase();
  if (!CACHEABLE_EXTENSIONS.includes(ext)) return false;
  if (url.pathname.startsWith("/_next/static/")) return true;
  if (url.pathname.startsWith("/brand/") || url.pathname.startsWith("/icons/")) return true;
  return false;
}

function isStorableResponse(response) {
  if (!response || response.status !== 200) return false;
  const cacheControl = response.headers.get("Cache-Control");
  if (!cacheControl) return true;
  return !/(?:^|,)\s*no-store(?:\s|,|$)/i.test(cacheControl);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => undefined),
  );
  // NOTE: no skipWaiting() here — a new version waits until the page
  // explicitly asks for it (user-accepted update, no dirty form).
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith("nattafiq-static-") && name !== CACHE_NAME)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (!event.data) return;
  if (event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
  if (event.data.type === "GET_VERSION" && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ type: "VERSION", version: CACHE_VERSION });
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return; // Mutations are never intercepted.
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Navigations: network-only. Offline -> branded fallback, never a
  // cached commercial page.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const offline = await cache.match(OFFLINE_URL);
        return offline || Response.error();
      }),
    );
    return;
  }

  if (isNeverCached(url)) return; // Network-only, nothing stored.
  if (!isCacheableStatic(url)) return; // Not on the allowlist: pass through.

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (isStorableResponse(response)) {
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return Response.error();
      }
    })(),
  );
});
