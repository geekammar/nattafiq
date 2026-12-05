# B02 Closure §8 — Frictionless Authentication Completion

**Branch:** `b02c/auth` (base `6020f9d2` — reviewer patch, preserved intact)
**Scope:** founder-approved frictionless-auth decision
(`~/workspace/nattafiq-frictionless-auth-decision.md`), §8 of the B02
final-closure message. Builds on the B02-repair focused slice
(guest quantity preview + intent preservation) and the reviewer
patch (guest exact-total preview incl. fees, Cairo deadlines).
No endpoint contract, migration, or Clerk configuration changed
beyond the one additive analytics endpoint below (C21).

## What was completed

### Acceptance tests 1–9 (decision record) — local status

| # | Requirement | Status (local) |
|---|---|---|
| 1 | Guest opens a public group, full details, no auth wall | ✅ Already held; re-verified by e2e (guest load, no sign-in) |
| 2 | Guest selects quantity, views total | ✅ Exact total incl. itemized fees (reviewer patch) — re-verified by e2e (3 × (150+5) + 10 = 475 EGP) |
| 3 | Guest initiates joining and authenticates | ✅ Auth sheet (bottom sheet / dialog) with embedded Clerk `<SignIn>` (`routing="hash"`, `forceRedirectUrl` to the group) + reliable full-page fallback link carrying the same `redirect_url`. Real-Clerk round-trip is live-only (see below) |
| 4 | Return to the same group, quantity preserved | ✅ Intent (group / offer version / quantity, sessionStorage, 24h, one-shot) + `redirect_url`; e2e-verified (qty 3 restored). Sign-up/sign-in cross-links now preserve `redirect_url` too (`withRedirectUrl`) |
| 5 | Explicit confirmation vs current server terms, then reservation | ✅ Unchanged: terms checkbox gates submit; server revalidates capacity / price / offer version / deadlines / authorization (`STALE_OFFER` etc.); e2e-verified join success |
| 6 | Changed offers / exhausted capacity handled safely | ✅ Stale intent is now SURFACED, not silent: a stored intent naming another group/offer (or expired) shows "تغيّر العرض أو انتهت صلاحية اختيارك السابق…" and resets to qty 1. E2E: foreign-intent rejection + live new-offer-published-mid-auth test. Capacity: server `CAPACITY_FULL` / amendment rules unchanged (integration-covered) |
| 7 | Private groups remain protected | ✅ Unchanged: membership-aware route; funnel endpoint returns neutral `NOT_FOUND` for private/suspended/unknown groups (integration-tested) |
| 8 | Returning users join without unnecessary steps | ✅ Intent restore + no profile completion, no phone, no install prompt on first visit |
| 9 | Mobile + PWA journeys functional | ✅ E2E desktop + mobile-390 both green; no install/notification prompts added; auth works from shared links (redirect fallback is a plain link) |

### Funnel events (privacy-preserving)

- `POST /api/v1/groups/:id/funnel-event` (new, C21 — additive
  analytics endpoint, C14 precedent; manifest 51 → 52, B02 23 → 24).
  Body is the event name only; the actor is stored as a sha256
  pseudonym (or null for guests); dedupe per event + group + actor +
  UTC day. Public ACTIVE groups only.
- Client: `group_viewed` (beacon on public group pages),
  `join_intent` + `auth_started` (guest CTA), `auth_completed`
  (intent consumed on authenticated return).
- Reservation completion reuses the EXISTING server-side
  `reservation_created` product event from the join transaction
  (plus `interest_created` for unknown-price interest) — it can
  never be faked, duplicated, or lost by a closing tab, so no
  client call was added for it.
- Founder summary (`getFounderSummary`, `/admin`) now shows the
  five funnel counts (counts only, no per-user data).

### Files changed

- New: `src/components/auth-sheet.tsx`, `src/components/funnel-beacon.tsx`,
  `src/lib/funnel.ts`, `src/app/api/v1/groups/[id]/funnel-event/route.ts`,
  `tests/integration/b02c-funnel.test.ts`, `docs/B02C_AUTH_COMPLETION.md` (this file).
- Edited: `src/components/join-form.tsx` (sheet CTA, stale-intent
  notice, `auth_completed` emission, fixed stale header comment),
  `src/app/g/[slug]/page.tsx` (beacon mount, public views only),
  `src/app/sign-in/[[...sign-in]]/page.tsx` + `src/app/sign-up/[[...sign-up]]/page.tsx`
  (cross-link preserves `redirect_url`), `src/lib/safe-redirect.ts`
  (`withRedirectUrl`), `src/lib/join-intent.ts`
  (`hasStoredJoinIntent`), `src/shared/contracts.ts`
  (`funnelEventSchema`, funnel fields in founder summary DTO),
  `src/modules/analytics/service.ts` (`recordFunnelEvent`, funnel
  counts), `src/shared/endpoint-manifest.ts`,
  `src/app/admin/page.tsx` (funnel counts),
  `docs/API_CONTRACTS.md`, `docs/CONTRADICTIONS.md` (C21),
  unit tests, `tests/e2e/b02r-frictionless-auth.spec.ts`.

## Local verification (disposable DB `nattafiq_b02c_auth`, migrations 0001–0005)

- `pnpm lint`: pass. `pnpm typecheck`: pass.
- `pnpm test:unit`: **172/172** (167 baseline + 5 new:
  `withRedirectUrl` ×2, `hasStoredJoinIntent` ×2, funnel schema ×1).
- `DATABASE_URL=… pnpm test:db`: **153/153** on a fresh disposable
  DB (147 baseline + 6 new funnel integration tests).
- `pnpm playwright test --config playwright.b02.config.ts
  tests/e2e/b02r-frictionless-auth.spec.ts`:
  **desktop 3/3 + mobile-390 3/3 (6/6)** — guest preview + exact
  total, sheet open + fallback `redirect_url`, funnel events
  (`group_viewed` / `join_intent` / `auth_started` /
  `auth_completed`) observed over the wire, authenticated return
  with qty 3 preserved, join success, foreign-intent rejection +
  notice, new-offer-published-mid-auth → qty reset + notice.
- `pnpm build`: pass (see final report for the exact run).
- The funnel endpoint was also verified directly: `POST
  /api/v1/groups/:id/funnel-event` → `200 {"recorded":true}`,
  row in `product_events` with the expected dedupe key.

## What local tests CANNOT verify — live acceptance MUST verify (staging, real Clerk)

Nothing below is claimed as verified. Each item needs a
founder-assisted browser session on the staging candidate:

1. **Google-first:** open `/sign-in` as a guest — "Continue with
   Google" must be the first / primary option, per the Clerk
   dashboard order. (Code cannot control Clerk's method order;
   ADR-002 records Google SSO enabled with Clerk shared
   credentials.)
2. **Passwordless email OTP as the primary path:** a NEW user must
   be able to complete sign-up AND sign-in with an email code
   alone — no password creation, no username, no phone. ADR-002
   records email verification code AND password (min 15) enabled;
   whether code-alone works is a Clerk dashboard configuration
   question. Also verify the email code arrives and works on a
   mobile browser.
3. **Auth sheet round-trip with real Clerk:** from a public group,
   tap "تسجيل الدخول للانضمام" → the sheet's embedded Clerk form
   must render (Google + email code) and, after sign-in, return to
   the SAME group with the quantity preserved. If the embedded form
   fails for any reason, the fallback link
   ("فتح صفحة تسجيل الدخول الكاملة") must still return to the
   group. Verify on desktop AND mobile viewport.
4. **Sign-up cross-link preserves intent:** on `/sign-in`, tap
   "create an account" inside Clerk → sign up → must return to
   the same group (not `/account`). And vice versa (`/sign-up` →
   "sign in").
5. **Changed offer / exhausted capacity live:** with two sessions
   (needs the second Participant account), change the offer or
   exhaust capacity while the guest is signing in — the return
   must show the stale notice and must NOT silently book against
   changed terms.
6. **Middleware deep links:** an unauthenticated visit to
   `/account` (and `/admin`) must land on the app's `/sign-in`
   page (requires `NEXT_PUBLIC_CLERK_SIGN_IN_URL` /
   `NEXT_PUBLIC_CLERK_SIGN_UP_URL` Preview vars — ADR-002 notes
   the middleware otherwise redirects to Clerk's hosted sign-in).
7. **Standalone PWA:** install the staging PWA, open a shared
   group link in standalone mode, sign in from the sheet, and
   confirm the session + return work; no install/notification
   prompt may appear for a first-time visitor.
8. **Funnel counts:** after the live journeys, `/admin` (founder)
   shows non-zero funnel counts moving in the right order
   (views ≥ intents ≥ auth starts ≥ auth completions ≥
   reservations).

## Open items / observations (not blockers)

- **Hydration mismatch on `/g/[slug]` (pre-existing, observed):**
  the browser console reports "Hydration failed because the server
  rendered text didn't match the client" on the group page, forcing
  a full client re-render that makes hydration slow under load.
  The §8 components cannot cause it (the beacon renders `null`,
  the sheet is not mounted until opened, the join form renders
  identically on server and client). Needs a follow-up look, not
  fixed here.
- **E2E environment note:** the shared sandbox is heavily
  contended (sibling workstreams run dev servers concurrently);
  cold route compiles took ~50s and one run OOM-killed. The spec
  carries generous timeouts (600s test, 180s navigation, 120–180s
  funnel polls) and a bounded `networkidle` wait for that reason.
  On CI hardware the same suite runs in ~1–3 min.
- **Test-only race found and fixed:** injecting an intent via
  `evaluate` and reloading immediately could let the first page's
  still-pending JoinForm effect consume the intent during the
  reload navigation. The spec now waits for the `group_viewed`
  beacon (proof the first page hydrated) before injecting. Real
  users cannot hit this — intents are only saved by the hydrated
  CTA click.
- **Clerk Pro / admin MFA and production Clerk instance** remain
  founder decisions (ADR-002); untouched by this workstream.
