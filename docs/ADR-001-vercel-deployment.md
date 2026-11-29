# ADR-001 — Vercel replaces Render for deployment

- **Status:** Accepted as an explicit override by the founder (mission prompt §0).
- **Date:** 2026-11-29
- **Scope:** B00 foundation and all later batches.

## Context

All supplied source documents were written against **Render** as the hosting
platform (Render web services, Render Blueprint, Render deploys, Render
preDeploy). The founder's implementation mission explicitly overrides this:
**Vercel replaces Render throughout the deployment instructions.** All other
domain and security decisions in the source documents remain in force.

## Decision

- **Hosting:** Vercel (Next.js, Node runtime) for staging and production.
- **Database:** Neon PostgreSQL (unchanged from the source docs), with
  isolated staging and production projects, distinct credentials/roles, TLS
  with certificate verification, least-privilege runtime role, and a
  separate migration role used only from protected CI.
- **Staging:** a Vercel Preview deployment or a dedicated staging project
  with a stable alias. Staging is the only target that may auto-deploy
  (after CI + migration gate).
- **Production:** manual promotion of the **exact accepted SHA** only.
  Automatic production deployments are OFF. Production stays unpublished /
  disconnected until the founder explicitly approves a release.
- **Promotion rule:** never promote a staging artifact that was built with
  staging-bound build-time environment variables into production. Production
  is built from the identical accepted SHA with the correct production
  configuration, and the deployed SHA is verified via `/api/v1/healthz`
  before any release is considered complete.
- **Migrations** run in protected CI with `MIGRATION_DATABASE_URL`, an
  advisory lock, and the exact SHA — never on app startup or build, never
  from the runtime role (no DDL for the runtime role).

## What stays in force (unchanged)

- Modular monolith, Next.js App Router, Node runtime only for transactional
  writes (no edge runtime for `pg` Pool transactions).
- CI: frozen install, lint, typecheck, unit tests, real-Postgres migration
  and integration tests, build, Playwright smoke, secret/dependency scans.
- Health endpoint reports build SHA + DB readiness; production fails closed
  without required configuration.
- Rollback: previous accepted artifact only if the schema is compatible;
  otherwise forward fix or controlled restore with explicit approval.
- No use of existing Nokmel / Rabet / Yakfi resources or databases.

## What changes vs. the source docs

| Source doc says (Render) | Vercel equivalent |
|---|---|
| Render web service (staging + production) | Vercel project(s); prefer isolated staging and production projects if that is what it takes to prevent automatic production releases |
| Render auto-deploy staging "After CI Checks Pass" | Vercel Preview / staging auto-deploy after CI + migration gate |
| Render manual production promotion of exact SHA (auto-deploy off) | Vercel manual promotion of exact SHA; automatic production deployments disabled |
| Render native Node build `pnpm install --frozen-lockfile && pnpm build`; start `pnpm start` with `PORT` | Vercel Node build with the same frozen install + build; `next start` equivalent via Vercel's Node runtime |
| Render preDeploy (paid, verify availability) | Not used; protected CI migration job instead (already the documented default) |
| Render Blueprint | Not used; Vercel project configuration + this ADR |

## Verification still required — BLOCKED

Actual Vercel plan support has **not** been verified in B00. The
connection check found:

- Vercel is connected under a **different identity, zaidadamy, on the
  Hobby plan**, and its team scope (`ammar-and-asia`) returns **403**.
  No Vercel project was created, and production remains deliberately
  disconnected until the founder grants Muse access to that team or
  confirms the correct Vercel account/team.
- Deployment protection, stable aliases, Git integration behaviour,
  manual exact-SHA promotion, and disabling automatic production
  deployments must be verified against the real plan **before `main` is
  connected to Vercel**.
- Neon and Clerk connectors/accounts are likewise unavailable in B00
  (no connector exists in this environment).
- If isolation or gating is unsupported on the available plan, that is a
  **blocker**: report it and keep production disconnected. Do not bypass
  account restrictions.
- No plan purchase and no new charges without founder approval.

GitHub is connected as **geekammar (Ammar Jaber)**; no existing
`nattafiq` repository was found, and creating private
`geekammar/nattafiq` returned **403** because the connected GitHub App
cannot create repositories. The founder must create the empty private
repository and add it to the Muse GitHub App installation before the
B00 branch can be pushed.

## Consequences

- `docs/API_CONTRACTS.md`, CI, and runbooks reference Vercel, not Render.
- The source documents in `docs/source/` are preserved verbatim and are
  **not** edited to match this ADR; this ADR is the override record.
- Any future change to hosting must be recorded as a new ADR, not by
  editing this one silently.
