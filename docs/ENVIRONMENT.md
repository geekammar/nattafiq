# ENVIRONMENT — Nattafiq environment variables, roles, and secrets

> **Rule:** secrets live only in provider secret stores (Vercel, GitHub
> Actions) or local `.env.local` (never committed). Never in chat, git,
> logs, screenshots, reports, or preview URLs. Never request passwords,
> recovery codes, or OTPs in chat.

## Staging topology (verified 2026-11-29)

| Piece | Where it lives |
|---|---|
| App (Preview) | Vercel project `nattafiq`, team `ammar-and-asia` — canonical staging URL `https://nattafiq-git-batch00-foundation-ammar-and-asia.vercel.app` (branch `batch00/foundation`) |
| Staging database | Neon project **"Nattafiq Staging"** (`weathered-wind-90566599`), Postgres 18, AWS US East 2 — database `nattafiq_staging`. Separate project from production; production `neondb` is never touched for testing. |
| Production database | Neon project **"Nattafiq"** (`super-tree-68749319`), branch `production`, database `neondb`. **Do not touch.** No migration, no test, no connection from staging. |
| Auth | Clerk development application "Nattafiq" (`app_3MmMk3WZbXdnLL692Y1vT8tC5XS`). See `docs/ADR-002-auth-clerk.md`. |
| CI migrations | GitHub Actions, `.github/workflows/ci.yml` (real Postgres 16) + `.github/workflows/staging-migrate.yml` (manual dispatch; only registers after the workflow reaches `main`). |

## Variables

| Variable | Scope / store | Purpose |
|---|---|---|
| `DATABASE_URL` | Vercel, **Preview only** | Runtime DB connection for the staging app. Pooled connection string for role `nattafiq_app`, `sslmode=verify-full`. |
| `STAGING_MIGRATION_DATABASE_URL` | GitHub Actions secret | Migration connection for `staging-migrate.yml`. Direct (non-pooled) string for role `nattafiq_migrator`. |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Vercel, **Preview only** (Config variable — Vercel requires this type for the `NEXT_PUBLIC_` prefix) | Clerk publishable key (development instance). |
| `CLERK_SECRET_KEY` | Vercel, **Preview only** (Secret variable) | Clerk secret key (development instance). |
| `ADMIN_ALLOWLIST` | Vercel, **Preview only** (Config variable) | Comma-separated Clerk user ids allowed as admins. Empty = nobody is admin (fail closed). Staging test user: `user_3MmR8IdnWWcXjqOVVVFdwcGsA8C`. |
| `PAYMENT_INSTRUCTIONS_KEY_V1` | Vercel, **Preview only** (Secret variable) | AES-256-GCM key (base64, 32 bytes) for private payment instructions. If absent, private external organizer payment mode is DISABLED — never plaintext. |
| `CONTACT_ENCRYPTION_KEY_V1` | Vercel, **Preview only** (Secret variable) | AES-256-GCM key (base64, 32 bytes) for private contact data (`users.contact_private`, `supplier_references.private_contact`). Separate key from payment instructions. If absent, private contacts cannot be stored at all — never plaintext. |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL` / `NEXT_PUBLIC_CLERK_SIGN_UP_URL` | Vercel, **Preview only** (follow-up, not yet set) | Make the middleware redirect unauthenticated users to the app's own `/sign-in` / `/sign-up` pages instead of Clerk's hosted sign-in. **B01: set to `/sign-in` and `/sign-up` respectively, then redeploy (a push to the branch triggers a Preview build automatically).** |
| `ALLOW_DEV_AUTH_FIXTURES` | Local/CI only, never Preview/Production | Enables the synthetic `DevFixtureAdapter` (`x-dev-fixture` header). Production refuses it; `src/lib/env.ts` throws if it is `true` in production. |
| `APP_URL` | Vercel Preview / local | Canonical base URL used for metadata links. |
| `MIGRATION_DATABASE_URL` | CI only | Used by `scripts/migrate.ts` (advisory lock; refuses production without `MIGRATION_APPROVED=true`). |

## Neon roles (staging project only)

| Role | Permissions |
|---|---|
| `nattafiq_app` | `LOGIN`, no superuser, no DDL. `CONNECT` + `USAGE` on `public`; `SELECT/INSERT/UPDATE/DELETE` on all tables, `USAGE/SELECT` on all sequences. Runtime only. |
| `nattafiq_migrator` | `LOGIN`, no superuser. `CONNECT` + `USAGE` + `CREATE` on `public` and on schema `drizzle` (owns the migration journal `drizzle.__drizzle_migrations`). Migrations only. |

TLS: the app pool uses `ssl: { rejectUnauthorized: true }` for any
non-local database (`src/infra/db/client.ts`); verification is never
disabled. `DATABASE_URL` must carry `sslmode=verify-full`.

## Changing a variable

1. Set it in the provider store with the **Preview** scope only
   (production scope stays empty until a production release is approved).
2. **A redeploy is required** for the change to take effect — Vercel
   snapshots environment variables at build time.
3. Manual redeploys of a Preview deployment ask Vercel for an emailed
   identity-verification code (to `zaidadamy@gmail.com`); the founder
   supplies the code. A new push to the branch triggers a Preview build
   automatically instead, with no code needed.
4. Verify after the redeploy: `GET /api/v1/healthz` must return
   HTTP 200 with `db: "connected"` and `buildSha` equal to the deployed
   commit SHA.

## Local development

Copy `.env.example` to `.env.local` and fill only what you need.
Local development uses a local/CI disposable PostgreSQL, never the
Neon staging or production databases. `pnpm db:migrate` runs
`scripts/migrate.ts` against `MIGRATION_DATABASE_URL` only.
