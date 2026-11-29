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

## Verification completed — 2026-11-29

The items listed as BLOCKED above were verified against the real
project on 2026-11-29 (founder-created Vercel project `nattafiq`,
team `ammar-and-asia`, Git-linked to `geekammar/nattafiq`):

- **Node.js runtime:** 24.x (Settings → Build and Deployment), matching CI.
- **No automatic production release:** Ignored Build Step is set to
  Custom with `if [ "$VERCEL_ENV" = "production" ]; then exit 0; else exit 1; fi`
  — production builds are skipped (exit 0), previews build (exit 1).
  Production branch is `main`; a merge to `main` therefore cannot
  auto-release production. No production deployment has been created.
- **Framework Preset:** Next.js (was "Other", which caused a platform 404
  on every route until corrected; see the B00 completion report).
- **Deployment Protection:** OFF (Vercel Authentication disabled) per
  founder instruction; Password Protection was already off. Staging is
  public but **not indexed**: `robots: { index: false }` in the root
  layout metadata (no `robots.txt` is served; the noindex meta tag is the
  mechanism).
- **Canonical staging URL:**
  `https://nattafiq-git-batch00-foundation-ammar-and-asia.vercel.app`
  (branch preview). Live health verified:
  `GET /api/v1/healthz` → HTTP 200
  `{"status":"ok","buildSha":"3f00e95...","db":"connected"}`.
- **Environment variables** (Preview scope only): `DATABASE_URL`
  (Neon staging, runtime role, `sslmode=verify-full`),
  `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`,
  `ADMIN_ALLOWLIST`. See `docs/ENVIRONMENT.md`.
- **Still true:** the Vercel MCP connector's team scope
  (`ammar-and-asia`) returns 403; project settings are managed through
  the Vercel dashboard in the browser (signed in as zaidadamy-9296).
  This does not affect runtime behaviour.

## Amendment — controlled deployment workflow (2026-11-29)

This section amends the decision above; the original text is preserved
unchanged (amend, don't rewrite history).

**What happened.** On 2026-11-29 the Git integration produced **131
deployments in one day (39 Ready, 92 Error)** and exhausted the Hobby
plan's 100-deployments-per-day quota, rate-limiting the PR #2 head
(`api-deployments-young-hobby-team`, first seen ~16:51 EET, likely
clearing ~16:51 EET 2026-11-30). Root cause: Git CLI push does not work
in this environment (no credential helper; `gh` unauthenticated; GitHub
App `push_files` returns 403), so all code reached GitHub via web
upload in tiny groups of 2–5 files per commit — 61 commits in the B01
upload window 16:01–16:46 EET alone, 75 commits on
`batch00/foundation` the same day — and Vercel triggers one preview
deployment per push, each intermediate commit being an incomplete tree
whose build fails. Full record: `docs/DEPLOYMENT.md` §1.

**Decision change.** The "Staging" rule above ("the only target that
may auto-deploy, after CI + migration gate") is tightened: staging
deploys **only** for complete, tested candidate SHAs tagged `[deploy]`
in the commit message, after CI passes. All other pushes are skipped
by the Ignored Build Step. The governing workflow is
**`docs/DEPLOYMENT.md`** (local-first testing, one web-upload batch
per coherent change, `[vercel skip]` intermediates, `[deploy]`-only
builds, rate-limit recovery). The production prohibition is unchanged
and remains the first check in the gate script.

**Dashboard step (pending).** The Ignored Build Step must be replaced
on the Vercel dashboard (project `nattafiq`, Settings → Git → Ignored
Build Step → Custom) with the exact script in `docs/DEPLOYMENT.md`
§4 — MCP team scope returns 403, so this cannot be done via the
connector. Until the gate is verified (a `[vercel skip]` push creating
no deployment, a `[deploy]` push creating exactly one), it is unproven.

**Canonical staging URL update.** The staging URL recorded above
(`...-batch00-foundation-...`) is superseded for B01: the canonical
staging environment is now
`https://nattafiq-git-batch01-core-product-ammar-and-asia.vercel.app`
(live SHA `d56b689`, Ready 16:44 EET 2026-11-29, verified via
`/api/v1/healthz`).

**Founder decision (not a requirement).** A GitHub personal access
token with `contents:write` would enable atomic `git push` and remove
the web-upload constraint; the workflow must work without it. See
`docs/DEPLOYMENT.md` §8.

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
