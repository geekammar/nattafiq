# B00 Foundation Report — Nattafiq (نتفق)

- **Status: PARTIAL** — the foundation is implemented and fully green
  locally (lint, typecheck, unit, real-Postgres integration, build,
  Playwright smoke). It is **BLOCKED** on accounts: no GitHub repository,
  no Vercel project, no Neon database, and no verified auth provider
  could be created or verified from this environment. Nothing was pushed,
  deployed, or paid for.
- **Date:** 2026-11-29
- **Branch:** `batch00/foundation` (local only — no remote configured)
- **Base SHA (main):** `cfca019a71a6131de1a96e85be33778530432931`
- **Head SHA (code):** `e8157c6c31a00a5dd696c8d1ed1edc19a2d5c231`
  (`batch00/foundation`; this report is committed on top of it — see
  `git log` for the report commit hash)
- **Repo:** local only at `~/workspace/nattafiq`. No GitHub repo URL exists
  yet — see Blockers.
- **Draft PR:** none — cannot be opened until the founder creates the
  repository (see Blockers).

## Verdict per area

| Area | Result | Evidence |
|---|---|---|
| App shell / landing (RTL, Tajawal, tokens) | PASS | `pnpm build` green; Playwright 8/8; screenshots below |
| Health endpoint `/api/v1/healthz` | PASS | Returns `{"status":"ok","buildSha":"dev-local","db":"connected"}` against local Postgres; `db:"not_configured"` without `DATABASE_URL`; 503 fail-closed in production without DB |
| Schema + migration | PASS | `drizzle/0001_b00_foundation.sql` (367 lines) applies cleanly to empty Postgres 16.15; re-run safe; `pnpm db:check` green |
| Unit tests | PASS | 36/36 (`pnpm test:unit`) |
| Integration tests (real Postgres) | PASS | 9/9 (`pnpm test:db`) incl. concurrent last-unit reservation, cross-group FK rejection, idempotency PK, partial unique OPEN round, rate-limit buckets |
| Lint / typecheck | PASS | `pnpm lint`, `pnpm typecheck` clean (strict TS) |
| Build | PASS | `pnpm build` — 5 routes, First Load JS 102 kB |
| Playwright smoke (desktop 1280 + mobile 390) | PASS | 8/8, screenshots saved |
| Secret scan | PASS | gitleaks-style grep scan: no matches (see Commands). CI also runs gitleaks action |
| Dependency audit | NOT RUN | `pnpm audit` is blocked by the sandbox registry policy (`403 policy_denied` on the audit endpoint). Must run in GitHub Actions CI |
| GitHub repo / draft PR | BLOCKED | GitHub App cannot create repos (403); founder must create the repo |
| Vercel staging / production | BLOCKED | Connected as zaidadamy/Hobby; team scope `ammar-and-asia` returns 403; no project created |
| Neon staging / production | BLOCKED | No connector/account exists |
| Clerk / auth verification | BLOCKED | No connector/keys; Clerk remains an unverified candidate |
| Real-device testing | NOT RUN | Reported as not run |

## What was built

### Repo hygiene

- `.gitignore` (node_modules, `.next`, `.env*`, test artifacts, `*.tsbuildinfo`),
  `.env.example` (placeholders only), `.nvmrc` (24.22.1), `package.json`
  scripts (`dev`, `build`, `start`, `lint`, `typecheck`, `test`,
  `test:db`, `test:e2e`, `db:generate`, `db:migrate`, `db:check`,
  `seed:test-fixtures`), `README.md`, `AGENTS.md`, `SECURITY.md`.
- **No license file** (founder decides).
- `pnpm-workspace.yaml` was not needed (single package).

### Pinned versions (all verified with `npm view` before pinning)

| Package | Version |
|---|---|
| Node / pnpm | 24.22.1 / 10.18.3 |
| next / react / react-dom | 15.5.29 / 19.1.10 / 19.1.10 |
| typescript | 5.9.3 |
| tailwindcss / @tailwindcss/postcss | 4.3.5 / 4.3.5 |
| @fontsource/tajawal | 5.3.0 |
| zod | 3.25.76 |
| drizzle-orm / drizzle-kit | 0.45.4 / 0.31.11 |
| pg / @types/pg | 8.23.1 / 8.23.1 |
| vitest | 3.2.7 |
| @playwright/test | 1.65.1 |
| eslint / @next/eslint-plugin-next / typescript-eslint | 9.39.5 / 15.5.29 / 8.47.0 |
| tsx | 4.23.15 |

### Source preservation

- All 9 handoff `.md` files copied verbatim to `docs/source/` (152 KB).
- Whole brand kit copied to `docs/brand-kit/` (README, docs, code,
  assets incl. brand-board PNG, 1.8 MB). Brand SVGs also in
  `public/brand/` for the app shell.
- Originals were not edited.

### Docs

- `docs/ADR-001-vercel-deployment.md` — Render→Vercel override, what
  changes, what stays, and the honest BLOCKED verification status.
- `docs/CONTRADICTIONS.md` — 11 contradictions with resolutions (C1
  Render→Vercel; C2 brand-board marketplace/SAR vs strategy EGP;
  C3 logo white-on-coral ≈2.8:1 contrast — SVG preserved, UI uses
  logo-icon + ink-navy text; C4 private payment instructions note vs
  required versioned encrypted table; C5 email-OTP suggestion vs
  no-homemade-OTP; C6 paid-resources vs authorized provisioning;
  C7 sessions table vs Clerk adapter; C8 money/rate-limit/TTL are
  proposed defaults; C9 brand name; C10 Render mentions; C11 colours).
- `docs/API_CONTRACTS.md` — 42 endpoints (1 implemented, 41
  manifest-only) derived from Technical Design §5; mirrored in code at
  `src/shared/endpoint-manifest.ts`.
- `docs/START_HERE.md` — status, links, blockers, next action.

### App shell

- `src/app/layout.tsx` — `lang="ar" dir="rtl"`, Tajawal via
  `@fontsource`, metadata with logo/favicon, `noindex` pilot, neutral OG.
- `src/app/globals.css` — Tailwind v4 `@theme` from the supplied tokens
  (primary `#0B5ED7`, accent `#FF6B6B`, warm `#FDEEE7`, ink `#17324D`,
  text `#334155`, muted `#66758A`, success/warning/danger, radii,
  shadows); logical properties; 44px min touch targets; focus-visible.
- `src/app/page.tsx` — real Arabic landing: hero
  "نتفق — مع بعض، أرخص", what it is, 3 steps, trust section (no
  prepayment in public groups, no platform custody, organizer-reported
  supplier acceptance is NOT platform verification, report suspicious
  group), honest "B00 — no real groups/prices yet" status. No fake
  groups, prices, testimonials, or marketplace listing.
- `src/app/privacy/page.tsx`, `src/app/terms/page.tsx` — honest
  placeholders stating the legal text is under review and NOT final.
- Routes: `/`, `/privacy`, `/terms`, `/api/v1/healthz` only. No `/g/[slug]`
  or fake group pages in B00.

### Health endpoint

`src/app/api/v1/healthz/route.ts` (Node runtime, `force-dynamic`):
`{status, buildSha, db, time}`. `buildSha` from `DEPLOY_SHA` or
`VERCEL_GIT_COMMIT_SHA` or `"dev-local"` — never a secret. With
`DATABASE_URL` set it runs `SELECT 1` (2s timeout) via the pg Pool
(TLS `rejectUnauthorized: true` for non-local DBs). Production without
a database returns 503 fail-closed. `src/lib/env.ts` validates env
with Zod; production requires `DATABASE_URL` and refuses
`ALLOW_DEV_AUTH_FIXTURES=true`; missing Clerk keys do not stop the
public app/healthz — the auth adapter fails closed on authenticated
routes instead.

### Database

`src/infra/db/schema.ts` — all tables from Database Design §2 with
Technical Design §6 corrections: `users` (UNIQUE(issuer, auth_subject)),
`admin_allowlist`, `admin_sessions`, `groups`, `supplier_references`,
`offer_versions` (UNIQUE(group_id, version_no), immutable by
convention), `group_memberships` (separate private membership),
`invitations` (token_hash unique), `participations`
(UNIQUE(group_id, user_id)), `confirmation_rounds` (partial unique
index: one OPEN per group), `confirmations`
(UNIQUE(round_id, participation_id)), `external_payment_records`,
`private_payment_instructions` (key_version, nonce, ciphertext, tag,
fingerprint — **no plaintext column**), `fulfillment_orders`
(UNIQUE(group_id)), `fulfillment_items`
(UNIQUE(order_id, participation_id)), `abuse_reports`, `audit_events`
(append-only), `product_events` (dedupe_key unique),
`idempotency_records` (PK actor_id, command, key),
`rate_limit_buckets`. All money `bigint` (minor units, EGP). Composite
UNIQUE(group_id, id) + composite FKs throughout; indexes per
Database §8.

Migration: `drizzle/0001_b00_foundation.sql` (367 lines, generated by
`drizzle-kit generate`, renamed from `0000_*`; journal updated;
`pnpm db:check` green). Contains **one manual addition**: the circular
`groups.current_offer_version_id → offer_versions(group_id, id)` FK,
added as SQL with a comment (Database Design §2 itself says to add it
after the tables are created). It is asserted by the integration test.

`scripts/migrate.ts` — `drizzle-kit migrate` with
`MIGRATION_DATABASE_URL` only, `pg_advisory_lock`, refuses production
without `MIGRATION_APPROVED=true`. Never runs on startup/build.
`scripts/seed-test-fixtures.ts` — synthetic users only; refuses
production and any non-local-looking database.

### Domain + infra (pure, tested)

- `src/shared/money.ts` — bigint totals, 10,000,000,000-minor cap,
  decimal-string JSON conversion, EGP formatting. No floats.
- `src/shared/errors.ts` — stable codes + `ApiError` + envelope.
- `src/shared/policy.ts` — MVP allowlist matrix; future policies fail
  closed; `validatePublication/validateJoin/validateExecution`.
- `src/shared/transitions.ts` — group/participation/round/item/payment
  transition tables.
- `src/shared/contracts.ts` — strict Zod schemas (unknown keys rejected;
  money as decimal string; FINAL requires a price).
- `src/infra/db/client.ts` — pg Pool max 5, statement_timeout 5s,
  lock_timeout 3s, TLS verified.
- `src/infra/db/transactions.ts` — `withGroupLock`: `SELECT ... FOR UPDATE`
  on the group row first, `clock_timestamp()` after the lock, ordered
  access, retry on 40P01/40001 (max 3).
- `src/infra/crypto/payment-instructions.ts` — AES-256-GCM, random
  12-byte nonce, AAD = group + offer version + field, key from
  `PAYMENT_INSTRUCTIONS_KEY_V1` (base64, 32 bytes), fingerprint
  SHA-256 of ciphertext; missing key disables the mode, never plaintext.
- `src/infra/rate-limit.ts` — persistent DB buckets; limits from
  Security §8 (5 groups/24h/account, 15 joins/10min/account, 5
  reports/h/account, …); fails closed on DB error.
- `src/infra/auth/` — `AuthAdapter` interface + `ClerkAdapter` stub
  (fails closed; **no `@clerk/nextjs` installed** — Clerk is a candidate,
  not verified) + `DevFixtureAdapter` (only when
  `NODE_ENV !== "production"` and `ALLOW_DEV_AUTH_FIXTURES === "true"`).
- `src/modules/{groups,offers,participation,commitment,payment,fulfillment,trust,analytics,identity}/`
  — thin index files with real pure functions only (capacity decisions,
  completion derivation, offer confirmability, etc.).

### CI

`.github/workflows/ci.yml` — on PR/push to `main` and
`batch00/foundation`: frozen install, lint, typecheck, unit tests,
real Postgres 16 service (migrate empty DB, re-run migration,
integration tests), build, Playwright smoke (desktop + mobile, with
its own Postgres service + migration), gitleaks secret scan + grep
fallback, `pnpm audit --audit-level=critical`. No production secrets
in any job. `.github/pull_request_template.md` (SHA, checks, risks,
no self-merge note).

## Commands and results (run locally, 2026-11-29)

All commands run in `~/workspace/nattafiq` unless noted. Postgres is
local 16.15 (`PostgreSQL 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)`),
role/db `nattafiq_test` (trust/local only, never committed).

```
pnpm install
# Done in 48.8s using pnpm v10.18.3 (lockfile created)

pnpm lint        # clean (0 errors, 0 warnings)
pnpm typecheck   # clean (strict)
pnpm test:unit   # Test Files 6 passed (6); Tests 36 passed (36)
pnpm db:migrate  # Migrations applied successfully. (re-run: same — idempotent)
pnpm seed:test-fixtures  # Seeded 3 synthetic fixture users (dev-fixture issuer).
pnpm test:db     # Test Files 1 passed (1); Tests 9 passed (9)
pnpm build       # ✓ Compiled successfully; 5 routes; First Load JS 102 kB
pnpm test:e2e    # 8 passed (desktop 1280 + mobile 390)
curl localhost:3100/api/v1/healthz
# {"status":"ok","buildSha":"dev-local","db":"connected","time":"2026-11-29T00:17:14.329Z"}

# secret scan (grep fallback, same patterns as CI):
grep -RInE -e 'AKIA[0-9A-Z]{16}' -e 'ghp_[A-Za-z0-9]{20,}' -e 'sk-[A-Za-z0-9]{20,}' \
  -e 'xox[baprs]-[A-Za-z0-9-]{10,}' -e '-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----' .
# no matches (exit 1 = no match found)

pnpm audit --audit-level=critical
# ERR_PNPM_AUDIT_BAD_RESPONSE — 403 policy_denied on the audit endpoint
# (sandbox registry policy). NOT RUN locally; CI must run it.
```

## Screenshots

- `docs/reports/B00-screenshots/landing-390.png` (mobile 390px, full page)
- `docs/reports/B00-screenshots/landing-1280.png` (desktop 1280px, full page)

Verified visually: RTL layout, Tajawal rendering, logo icon + ink-navy
wordmark in the header, no horizontal overflow, hero + cards + trust
section + honest launch status. (Step numbers use Western digits 1/2/3:
Arabic-Indic ١/٢ rendered ambiguously in the fallback stack at small sizes.)

## Changes / deviations from the task brief

1. **ESLint:** `eslint-config-next` 15.5.29 cannot load under ESLint
   9.34+/9.39.5 with pnpm — its bundled `@rushstack/eslint-patch`
   throws "Failed to patch ESLint because the calling module was not
   recognized". Replaced with `@next/eslint-plugin-next` 15.5.29
   (`flatConfig.recommended` + `flatConfig.coreWebVitals`) plus
   `typescript-eslint` 8.47.0 — same Next rules, no patch. Documented in
   `eslint.config.mjs`.
2. **ESLint version:** 9.39.5 (newest verified 9.x patch), not 9.34.0.
3. **bigint defaults:** drizzle-kit 0.31.11 cannot serialize a `0n`
   default (`Do not know how to serialize a BigInt`). Defaults are
   `sql`'0'`` — generated SQL is identical (`DEFAULT '0'`).
4. **Composite UNIQUE(group_id, id):** declared with `unique()` (table
   constraint) instead of `uniqueIndex()` for the five FK-target tables.
   drizzle-kit emits indexes after FKs, so PostgreSQL rejected the
   composite FKs (error 42830). Regenerated migration; documented in
   the schema header. This was caught by the first real migration run,
   not by code review.
5. **Zod money refine:** guarded `BigInt(v)` with a regex check — the
   refine ran even after a regex failure and threw `SyntaxError` instead
   of a validation error. Caught by unit tests.
6. **Idempotency on reports:** `POST /groups/:id/reports` marked
   `idempotency: required` in the manifest (Technical Design §4 requires
   it for sensitive business mutations; a report is a write and
   double-submit creates duplicates). Docs + manifest updated together.
7. **Production env:** missing Clerk keys do not 503 the whole app —
   `loadEnv` throws only for a missing production `DATABASE_URL`; the
   auth adapter fails closed on authenticated routes. Otherwise the
   health endpoint could never be green in CI/production before the
   auth provider is approved.
8. **CI e2e job:** given its own Postgres 16 service + migration step,
   because the production server fails closed without a database.
9. **Playwright `webServer`:** no longer forces `NODE_ENV=production`
   (Next sets it for `next start`); it inherits `DATABASE_URL`.
10. **Logo usage:** full `logo.svg` (white 28px tagline on coral,
    ≈2.8:1) is preserved but NOT used as the header mark; the header
    uses `logo-icon.svg` + ink-navy text. See CONTRADICTIONS.md C3.
11. **Endpoint count:** the `feat(b00)` commit message says "40
    endpoints"; the manifest actually has 42 entries (1 implemented +
    41 manifest-only). This report and the manifest are the correct count.

## Outstanding risks

- **No repository, no staging, no production DB, no auth provider.**
  B00 cannot be reviewed as a PR or smoke-tested on staging until the
  founder acts (see next decisions).
- **Clerk is unverified.** Cost, Arabic UX, Google/email sign-in, MFA,
  step-up re-verification, revocation, and OAuth setup are all
  unverified. No Clerk SDK is installed; nothing in B00 depends on it.
- **Terms/privacy are placeholders.** No public pilot before final
  legal review.
- **Money/rate-limit/TTL figures are proposed defaults**, not approved
  market/legal decisions (CONTRADICTIONS.md C8).
- **Offer-version immutability** is a convention enforced by
  application code + audit, not a DB trigger, in B00.
- **Real-device testing not run.**

## Exact next decisions needed from the founder

1. **Create the empty private GitHub repository** (preferred owner:
   `geekammar`, name `nattafiq`) and **add it to the Muse GitHub App
   installation**. Then the branch `batch00/foundation` (base
   `cfca019`, head `e8157c6`) can be pushed and a draft PR opened.
   (Creating it via the connected GitHub App returned 403 — the App
   cannot create repositories.)
2. **Confirm the correct Vercel account/team** (connected identity is
   `zaidadamy` on Hobby; team scope `ammar-and-asia` returns 403) or
   grant Muse access to that team. Then verify plan support for
   deployment protection, aliases, Git integration, manual exact-SHA
   promotion, and disabling automatic production deployments — before
   `main` is connected.
3. **Connect/provision Neon** (staging + production, isolated) or
   approve an alternative for staging/production databases.
4. **Decide the auth provider**: approve Clerk (then provision keys and
   verify Google/email sign-in, MFA, step-up, revocation, Arabic UX,
   and cost) or name an alternative. No paid auth subscription without
   approval.
5. **Review and approve B00** (this report + the diff on
   `batch00/foundation`). After explicit approval: B01, then B02, then
   B03. No self-merge, no production deploy, no paid subscription
   without explicit approval.
