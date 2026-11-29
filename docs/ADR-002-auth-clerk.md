# ADR-002 — Clerk as the authentication provider for staging

- **Status:** Accepted for B00 staging (development instance only).
  Production instance and plan are a separate founder decision, not made.
- **Date:** 2026-11-29
- **Scope:** B00 foundation auth; B01+ will build on the same provider.

## Context

The source docs (Security §2, Technical Design §2) name Clerk as the
authentication candidate, with requirements: Next.js compatibility,
Google sign-in, email verification, session management, MFA and recent
re-verification for administrators, production pricing and limitations.
The B00 reviewer ordered verification of those capabilities and real
authentication on staging if within the approved budget, with no
subscription purchase without founder approval.

## Decision

- **Provider:** Clerk (`@clerk/nextjs` 7.10.10, `@clerk/localizations`
  4.28.0 with the Arabic `arSA` locale — community-maintained,
  experimental; RTL behaviour of the prebuilt components is undocumented).
- **Staging instance:** a free Clerk **development** application
  "Nattafiq" (app id `app_3MmMk3WZbXdnLL692Y1vT8tC5XS`, instance
  `ins_3MmMk2iNiuuQXlz7SBD67zkq59R`). Development instances include
  paid features, so MFA and step-up re-verification can be fully tested
  on staging for free.
- **Sign-in methods enabled (staging):** Google SSO (Clerk's shared
  credentials — no Google Cloud client created), email verification code,
  and password (minimum length 15). **SMS is off** (phone sign-up/sign-in
  off). Device Trust ("new device sign-ins require extra verification")
  is on.
- **Keys:** publishable + secret keys stored as Preview-scoped Vercel
  environment variables (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` as a Config
  variable, `CLERK_SECRET_KEY` as a Secret variable). Never in chat, git,
  logs, or reports.
- **Identity mapping:** the Clerk user id is the identity. Server-side
  resolution (`src/infra/auth/clerk.ts`) maps `(issuer "clerk",
  auth_subject = Clerk user id)` to an internal `users` row, created on
  first sign-in inside the app. **Email is never the identity key.**
- **Protected routes:** middleware (`src/middleware.ts`, edge-safe)
  protects `/account(.*)` and `/admin(.*)`; unauthenticated requests are
  redirected to sign-in. Without Clerk keys the middleware passes through
  and the protected pages fail closed server-side (`AuthNotConfigured`).
- **Admin:** membership is a local allowlist (`ADMIN_ALLOWLIST`,
  comma-separated Clerk user ids, Preview scope; empty = nobody is admin).
  `/admin` additionally requires Clerk step-up re-verification
  (`auth.protect(has => has({ reverification: "strict" }))`, default
  10-minute window) and real MFA in the session
  (`twoFactorEnabled` + session claim `plv === "second_factor"`).
  A "sign out everywhere" action revokes all Clerk sessions.
- **Dev fixtures** (`DevFixtureAdapter`, `x-dev-fixture` header) remain
  test-only: enabled only when `NODE_ENV !== "production"` AND
  `ALLOW_DEV_AUTH_FIXTURES === "true"`. They never work on staging or
  production (staging runs `NODE_ENV=production`).
- **Safe return URLs:** `src/lib/safe-redirect.ts` allows only
  same-origin relative paths (no `//`, no scheme, no backslash) for
  `redirect_url`; anything else falls back to `/account`. Unit-tested.

## Verification results (2026-11-29, from clerk.com/pricing + docs)

| Requirement | Verdict |
|---|---|
| Next.js 15 App Router | PASS (`@clerk/nextjs` v7: `clerkMiddleware`, `ClerkProvider`, `await auth()`, `auth.protect()`) |
| Google OAuth | PASS (free, within the 3-social cap; dev uses Clerk shared credentials) |
| Email verification | PASS (verification code on by default) |
| Sessions | PASS (short-lived JWT, auto-refreshed; revoke via Backend API) |
| MFA (TOTP/SMS/backup codes) | **FAIL on free** — Pro-only. Pro $25/mo ($20/mo annual); SMS $0.01/msg US/CA, international at market rate |
| Admin re-verification | PARTIAL (`has({reverification:'strict'})`, 10-min default window 1–10 min; second-factor step-up needs MFA = Pro) |
| Pricing (Hobby) | PASS ($0, hard limit 50,000 Monthly Retained Users/app, one-month grace) |
| Arabic / Egypt | PARTIAL (`arSA` locale exists but community-maintained/experimental; Egypt SMS allowlist status unstated) |

## Consequences

- **Production blocker (founder decision):** admin MFA requires a
  Clerk **Pro** plan ($25/mo, $20/mo annual). No production instance
  exists, nothing was purchased, and no Pro subscription may be bought
  without the founder's explicit approval. The development instance must
  never be used as production.
- **Core 3 breaking change (found the hard way):** `@clerk/nextjs` 7
  (Clerk Core 3, released 2026-03-03) **removed** `<SignedIn>`,
  `<SignedOut>` and `<Protect>`; rendering them throws at prerender time
  and broke the first Vercel preview build (`/_not-found`). The
  replacement is `<Show when="signed-in" | "signed-out">`. See
  `docs/CONTRADICTIONS.md` C12. The header uses `<Show>`; the fix was
  verified with a keyed local build (all 9 routes prerender).
- **Middleware redirect note:** unauthenticated requests to `/account`
  and `/admin` currently redirect to Clerk's **hosted** sign-in page,
  not to the app's own `/sign-in` page, because the middleware uses
  Clerk's default URL unless `NEXT_PUBLIC_CLERK_SIGN_IN_URL` /
  `NEXT_PUBLIC_CLERK_SIGN_UP_URL` are set. Setting those (Preview scope)
  + a redeploy is a documented follow-up, not a blocker.
- **Test user (staging only):** "Staging Test",
  `zaidadamy+staging-test@gmail.com`, Clerk id
  `user_3MmR8IdnWWcXjqOVVVFdwcGsA8C` (verified; password set in-browser
  only, never recorded). It is the `ADMIN_ALLOWLIST` member for staging
  acceptance. It is not a real user and must never be used outside
  staging tests.
- Any future change to the auth provider must be recorded as a new ADR,
  not by editing this one silently.
