# Nattafiq — PWA Security Policy (B02 workstream C)

The service worker is the only client-side code that can persist app data. This policy
is binding for it. The executable source of truth is `src/lib/pwa-cache-policy.ts`
(mirrored in plain JS in `public/sw.js`; a unit test fails the suite if the two drift).

## 1. Cache only explicitly approved static assets

Allowlist (exact paths + patterns):

- Precached on install: `/offline`, `/manifest.webmanifest`, `/brand/logo-icon.svg`,
  `/brand/logo-wordmark.svg`, `/brand/favicon.svg`, `/brand/app-icon.svg`,
  `/icons/icon-192.png`, `/icons/icon-512.png`, `/icons/icon-maskable-512.png`,
  `/icons/apple-touch-icon-180.png`.
- Cacheable on demand (same-origin only, approved extensions `.js/.css/.woff/.woff2/
  .ttf/.svg/.png/.webmanifest`): `/_next/static/**`, `/brand/**`, `/icons/**`.

Everything else passes through to the network untouched.

## 2. Never cache (checked first, before any allowlist)

`/api/*`, `/account`, `/admin`, `/g/*`, `/invite/*`, `/my-groups`, `/my-reservations`,
`/groups`, `/sign-in`, `/sign-up`, `/_next/data/*`, and any cross-origin request.
Unparseable URLs fail closed (treated as never-cache). Navigations are always
network-only.

Rationale: authenticated HTML, private group data, session responses, admin pages,
financial data, dynamic group prices and reservation APIs must never be served from
cache — a cached copy could leak one user's private data to another session, or
present stale commercial information (price, availability, reservation state) as
current. The server already sends `no-store` for private data; the worker extends
that guarantee to the client.

## 3. Respect `no-store`

A fetched response is stored only when its status is 200 AND its `Cache-Control`
does not contain `no-store`. A `no-store` response is never stored, even for an
otherwise cacheable URL. Unit-tested (`isStorableResponse`).

## 4. Never queue commercial mutations for offline replay

There is no Background Sync, no sync event listener, and no offline queue anywhere
in the worker. Non-GET requests are never intercepted. A failed navigation while
offline shows the branded `/offline` page, which states explicitly that no
transaction was executed while offline ("لم يتم تنفيذ أي عملية أثناء انقطاع
الاتصال — لا حجز ولا دفع ولا تأكيد").

## 5. Offline fallback is the only cached document

`/offline` is the ONE document the worker may cache or serve from cache. It is a
static public page with no group data, no prices and no reservation state, offering
a retry and a link home. It is precached at install so it is available exactly when
the network is not.

## 6. Safe updates — no lost form state

- The worker NEVER calls `skipWaiting()` on install. It activates only on an
  explicit `SKIP_WAITING` message from the page.
- The page sends it only after the user accepts the update prompt, and the prompt
  is shown only when no tracked form is dirty (`src/lib/pwa-form-dirty.ts`).
- The page reloads only on `controllerchange` after the user accepted. Dismissal
  never reloads. Old caches (`nattafiq-static-*` except the current version) are
  deleted on activation.

## 7. Logout / account-change isolation

On sign-out (Clerk session end via `PwaSignOutWatcher`, or an explicit
`nattafiq:signed-out` event) the client deletes EVERY cache the worker owns
(`caches.keys()` + `caches.delete()` for each) and clears PWA-stored sensitive
state (`nattafiq-pwa-*` localStorage keys). The install-dismissal preference
(`nattafiq-install-dismissed-at`) is non-sensitive and is deliberately kept.
The worker itself is NOT unregistered — the offline shell stays available.
Unit-tested with a fake CacheStorage; e2e-tested (dispatch sign-out → caches empty,
registration still present).

## 8. Service-worker script freshness

`/sw.js` is served with `Cache-Control: no-cache` (see `next.config.ts`) so update
checks always revalidate and a stale worker script can never delay updates
indefinitely. Registration happens only in production builds, or on a dev server
explicitly started with `NEXT_PUBLIC_PWA_DEV_SW=true`; registration failure is
caught and never breaks the app.

## 9. What the PWA does not do

- No push-notification subscription or payload handling (workstream D owns Web Push;
  no VAPID keys, no subscription storage in the PWA code).
- No credential, token or session storage in the worker or in PWA localStorage.
- No analytics beyond the existing share-intent endpoint (intent, not proof of
  delivery).
- No caching of fonts from third-party origins (Tajawal is bundled via
  `@fontsource/tajawal` and served same-origin).
