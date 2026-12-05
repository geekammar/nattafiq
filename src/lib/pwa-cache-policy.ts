/**
 * PWA service-worker caching policy — the single source of truth for what
 * the service worker may cache. The hand-written worker in `public/sw.js`
 * mirrors these rules in plain JS; the unit test in
 * `tests/unit/b02-pwa.test.ts` asserts the two lists agree, so a drift
 * between them fails the suite.
 *
 * Rule: cache ONLY explicitly approved static assets. NEVER cache
 * authenticated HTML, private group data, session responses, admin
 * pages, financial data, dynamic group prices, or reservation APIs.
 * Responses carrying `Cache-Control: no-store` are never stored, and
 * commercial mutations are never queued for offline replay (there is
 * no background-sync / queue code anywhere in the worker).
 */

/** Cache name prefix — the worker appends its version. */
export const PWA_CACHE_NAME_PREFIX = "nattafiq-static";

/** The branded offline fallback route (the ONE document the SW may serve). */
export const PWA_OFFLINE_URL = "/offline";

/**
 * Exact static paths the SW may precache and serve from cache.
 * Brand images, PWA icons, and the manifest only.
 */
export const PWA_PRECACHE_URLS: readonly string[] = [
  PWA_OFFLINE_URL,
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

/**
 * URL prefixes that are NEVER cached and NEVER served from cache.
 * Every commercial, authenticated, or dynamic surface lives here:
 * API (incl. reservations/prices), account, admin, group pages,
 * invitation deep links, the create flow, and auth pages.
 */
export const PWA_NEVER_CACHE_PREFIXES: readonly string[] = [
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

/**
 * Static file extensions the SW may cache when served from an approved
 * location (Next.js hashed build assets + brand assets).
 */
export const PWA_CACHEABLE_EXTENSIONS: readonly string[] = [
  ".js",
  ".css",
  ".woff",
  ".woff2",
  ".ttf",
  ".svg",
  ".png",
  ".webmanifest",
];

/** Approved origins for cacheable static assets (same-origin only). */
function isSameOrigin(url: URL, origin: string): boolean {
  return url.origin === origin;
}

/**
 * True when this request URL must NEVER be cached or served from cache,
 * whatever the method. Checked FIRST, before any allowlist.
 */
export function isNeverCachedUrl(rawUrl: string, origin: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl, origin);
  } catch {
    return true; // Unparseable — fail closed.
  }
  if (!isSameOrigin(url, origin)) return true; // Cross-origin: never cache.
  if (url.pathname === PWA_OFFLINE_URL) return false; // The fallback itself is precached.
  return PWA_NEVER_CACHE_PREFIXES.some((prefix) => url.pathname === prefix || url.pathname.startsWith(prefix));
}

/**
 * True when a same-origin GET request is an explicitly approved static
 * asset: an exact precache path, a Next.js hashed build asset
 * (`/_next/static/...` with a cacheable extension), or a brand/icon
 * asset under `/brand/` or `/icons/`.
 */
export function isCacheableStaticUrl(rawUrl: string, origin: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl, origin);
  } catch {
    return false;
  }
  if (!isSameOrigin(url, origin)) return false;
  if (url.pathname.includes("..")) return false;
  if (PWA_PRECACHE_URLS.includes(url.pathname)) return true;
  const ext = url.pathname.slice(url.pathname.lastIndexOf(".")).toLowerCase();
  if (!PWA_CACHEABLE_EXTENSIONS.includes(ext)) return false;
  if (url.pathname.startsWith("/_next/static/")) return true;
  if (url.pathname.startsWith("/brand/") || url.pathname.startsWith("/icons/")) return true;
  return false;
}

/**
 * True when a fetched response may be stored: HTTP 200, and its
 * `Cache-Control` must NOT contain `no-store` (a `no-store` response is
 * never stored, even for an otherwise cacheable URL).
 */
export function isStorableResponse(status: number, cacheControl: string | null): boolean {
  if (status !== 200) return false;
  if (!cacheControl) return true;
  return !/(?:^|,)\s*no-store(?:\s|,|$)/i.test(cacheControl);
}
