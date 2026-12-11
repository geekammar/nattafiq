# ADR-003 — PWA First (mobile-first Progressive Web App)

**Status:** Accepted (founder decision 2026-11-29 ~23:28 EET; implemented in B02 workstream C).
**Date:** 2026-11-30.
**Context:** Nattafiq is an Arabic RTL, mobile-first, link-first group-buying product. The
founder approved making it a Progressive Web App as part of the MVP launch scope, with
installation optional and the link-first model preserved. This record is the B02 checkpoint
for that decision (the source strategy/UX/architecture docs are preserved verbatim and are
not edited here).

## Decision

Nattafiq ships as a PWA: a valid Web App Manifest, generated PNG icons, a minimal secure
service worker with a branded offline fallback, mobile bottom navigation, contextual install
UI, and the native Web Share API. Links, offers, authentication and joining work fully
WITHOUT installation.

This does NOT change the MVP guardrail "no native mobile app": a PWA is a web app with
optional installation, not a native app.

## Manifest identity

- `public/manifest.webmanifest`: `id: "/"`, `start_url: "/"`, `scope: "/"` (stable identity),
  `name: "نتفق — Nattafiq"`, `short_name: "نتفق"`, `display: "standalone"`, `dir: "rtl"`,
  `lang: "ar"`, `orientation: "portrait"`.
- Colours from the Brand Kit v1.0 tokens: `theme_color: #0B5ED7` (primary),
  `background_color: #F7F9FC` (surface).
- Icons generated from the Brand Kit SVG (`public/brand/app-icon.svg`, logo never redrawn)
  by `scripts/generate-pwa-icons.mjs` (sharp): 192×192, 512×512, maskable 512×512 (brand mark
  at 80% safe zone over a full-bleed primary background), Apple touch icon 180×180.
- Linked from `src/app/layout.tsx` (`manifest` metadata + `theme-color` viewport export +
  Apple touch icon). The middleware matcher already excludes `webmanifest` and static
  extensions, so the manifest is never intercepted.

## Caching policy (allowlist only)

The service worker (`public/sw.js`, hand-written, no Workbox) caches ONLY explicitly
approved static assets — see `docs/PWA-SECURITY.md` and `src/lib/pwa-cache-policy.ts`
(single source of truth; a unit test asserts the worker text mirrors it):

- Precached: the offline page, the manifest, brand SVGs, PWA icons.
- Cacheable on demand: same-origin `/_next/static/` JS/CSS/fonts, `/brand/`, `/icons/`
  files with an approved extension.
- NEVER cached: `/api/*`, `/account`, `/admin`, `/g/*`, `/invite/*`, `/my-groups`,
  `/my-reservations`, `/groups`, `/sign-in`, `/sign-up`, `/_next/data`, any cross-origin
  request. Navigations are network-only; offline they fall back to the branded `/offline`
  page — never a cached group page, never stale commercial information.
- Responses with `Cache-Control: no-store` are never stored. Commercial mutations are
  never queued for offline replay (there is no sync/queue code in the worker at all).

## Service-worker update policy

- A new worker NEVER calls `skipWaiting()` on install. It activates only on an explicit
  `SKIP_WAITING` message from the page, sent after the user accepts the update prompt.
- The prompt is non-destructive and non-blocking. While any tracked form has unsaved
  changes it is deferred; it appears automatically once the form is saved or discarded
  (`src/lib/pwa-form-dirty.ts`: pristine-value tracking, form-agnostic — the create
  wizard has no `<form>` element). The page reloads only on `controllerchange` after
  the user accepted. Dismissing ("لاحقًا") never reloads and never loses form state.

## Install policy

- NEVER on initial page load, NEVER blocking. Contextual moments only: after a
  successful join, or from the install button on the account page
  (`nattafiq:request-install` event).
- Android: the `beforeinstallprompt` event is captured and held for the contextual
  moment; the native prompt is shown only on user confirmation.
- iOS: Safari "Add to Home Screen" steps in Arabic, shown only on iOS browsers where
  installation is possible.
- Dismissal is remembered for 30 days (localStorage). Installation is optional:
  links, offers, auth and joining work without it.

## Web Share

The native Web Share API is used where supported, with the existing
`src/components/share-buttons.tsx` pattern (clipboard + WhatsApp/Telegram fallbacks,
fire-and-forget share-intent analytics). Verified from group pages.

## Logout / account-change isolation

On sign-out (Clerk session end, observed by `PwaSignOutWatcher`, or an explicit
`nattafiq:signed-out` event) every service-worker cache is deleted and PWA-stored
sensitive state is cleared (`src/lib/pwa-logout.ts`). The worker itself stays
registered (offline shell only). Unit- and e2e-tested.

## What is NOT cached, and why

Authenticated HTML, private group data, session responses, admin pages, financial data,
dynamic group prices and reservation APIs are never cached because serving any of them
from cache could show one user another user's private data, or show stale commercial
information (price, availability, reservation state) as current. The pilot's rule is
that public reads are `no-store` server-side; the worker extends that guarantee to
the client. See `docs/PWA-SECURITY.md`.

## Verification status (2026-11-30, local)

- Unit: manifest validity, icon dimensions (PNG headers), SW allowlist (every forbidden
  category), dirty-form deferral, logout isolation, install decisions — 87 tests.
- E2E (Playwright, local dev server, Chromium desktop + Pixel 5 + WebKit/iPhone 15):
  manifest serving/link, bottom navigation, offline fallback, logout isolation, invite
  deep link, iOS guidance (WebKit), SW update deferral — 9 tests.
- Emulation only. Real-device acceptance (installed PWA on Android/iOS, true standalone
  display mode) is still separate and has not been done. Standalone `display-mode`
  could not be emulated in headless/headed Chromium in this environment (verified:
  `emulateMedia`, CDP `Emulation.setEmulatedMedia`, and `--app` under Xvfb all leave
  `matchMedia("(display-mode: standalone)")` false); it needs an installed PWA on a
  real device.
- CI note: the e2e-c job must set `NEXT_PUBLIC_PWA_DEV_SW=true` for the dev server,
  otherwise the SW registers only in production builds and the SW e2e tests fail
  loudly naming the flag.
