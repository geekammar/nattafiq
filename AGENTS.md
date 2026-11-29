# AGENTS.md — Nattafiq working rules

## Source precedence (read before writing code)

1. **Product strategy** (`docs/source/Group_Buying_Product_Strategy_v1.0_AR.md`)
   controls scope. The brand board is visual inspiration only.
2. **Latest security + technical corrections** supersede earlier schema details:
   `docs/source/Nattafiq_Security_Trust_Architecture_v1.0_AR.md` and
   `docs/source/Nattafiq_Technical_Design_API_Contracts_v1.0_AR.md` win over
   `docs/source/Nattafiq_Database_State_Design_v1.0_AR.md` where they conflict.
3. **Deployment override:** Vercel replaces Render everywhere.
   See `docs/ADR-001-vercel-deployment.md`. All other domain/security
   decisions in the source docs remain in force.
4. **Contradictions log:** `docs/CONTRADICTIONS.md` — record every conflict
   found, with resolution and source. Do not silently resolve.
5. **Endpoint manifest:** `docs/API_CONTRACTS.md` / `src/shared/endpoint-manifest.ts`.
   B01/B02 endpoints are manifest-only in B00 — NOT IMPLEMENTED.

## Scope — what Nattafiq is NOT (MVP)

No marketplace, no prepayment / escrow / deposit, no payment gateway, no
platform custody of money, no native mobile apps, no AI, no password
sharing, no subscription-account trading. Currency is EGP only (the brand
board's SAR and marketplace hints are out of scope). Public groups: COD
only, supplier acceptance is organizer-reported, never platform-verified.
Private external transfer: authorized members only, after an approved
order, with an explicit risk warning. Future payment policies fail closed
server-side — never UI-only.

## Workflow rules

- Work on feature branches (`batch00/foundation`, `batch01/...`, ...).
  Draft PRs; **never self-merge**, never force-push, never push to a remote
  without explicit instruction.
- No production deploy, no paid subscription, no custom domain/DNS change
  without explicit founder approval.
- Migrations: owned by one integrator per batch; generated with
  `pnpm db:generate`, applied only via `scripts/migrate.ts` with
  `MIGRATION_DATABASE_URL` in protected CI. **Never run migrations on app
  startup or build.** Expand-compatible migrations only; no destructive
  down-migrations.
- Money is always integer minor units (bigint, EGP piasters). No floats.
- All sensitive writes: group row locked first (`SELECT ... FOR UPDATE`),
  then `clock_timestamp()` after the lock, ordered access
  group → participation → round → records. Retry serialization/deadlock
  (40P01/40001) at most 3 times.
- Secrets: provider secret stores / protected CI only. Never in git, logs,
  screenshots, or preview URLs. Never request passwords/OTPs/recovery codes
  in chat. Never echo credentials in reports.
- Auth: Clerk is **verified for B00 staging** (development instance
  "Nattafiq", Google + email code; see docs/ADR-002-auth-clerk.md).
  Production Clerk (and Pro for admin MFA) needs a separate founder
  decision. No homemade OTP/password system, ever.
  Test fixtures are isolated from production and refuse to run there.
- Fail closed in production when required configuration is absent.
- No fabricated data anywhere: no fake users, groups, prices, testimonials,
  or marketplace listings. Deferred work is marked NOT IMPLEMENTED with its
  owner batch — never a TODO pretending to be done.
- Arabic copy: simple, direct, brand voice (`docs/brand-kit/docs/BRAND_VOICE_AR.md`).
  RTL everywhere; logical CSS properties; 44px minimum touch targets;
  focus-visible styles; keyboard accessible.
- Strict TypeScript: no `any` without a justification comment next to it.
- Tests before claiming green: `pnpm lint`, `pnpm typecheck`, `pnpm test`
  (unit + real-Postgres integration), `pnpm build`, `pnpm test:e2e`.
  A check that did not run is NOT a pass — report it as not run.
