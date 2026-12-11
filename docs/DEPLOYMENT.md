# Nattafiq — Controlled Deployment Workflow

- **Status:** Governing. Amends ADR-001 (`docs/ADR-001-vercel-deployment.md`).
- **Date:** 2026-11-29
- **Scope:** All batches (B01 onwards). Vercel project `nattafiq`, team
  `ammar-and-asia`, Git-linked to `geekammar/nattafiq`.

This document exists because of a real incident on 2026-11-29 (see §1).
Its rules are mandatory: they protect the Hobby plan's deployment quota,
keep every staging deployment a complete, tested tree, and keep
production unreachable by any automatic path.

## 1. Root cause — the 131 deployments of 2026-11-29

Verified facts (established by the coordinator from git history and the
Vercel dashboard; dashboard list is authoritative):

- **Git CLI push does not work in this environment.** There is no
  credential helper, `gh` is unauthenticated, and the connected GitHub
  App's `push_files` returns 403. All code therefore reached GitHub via
  **web upload**.
- The upload mechanism committed files in **tiny groups of 2–5 files per
  commit**: **61 commits** in the B01 upload window alone
  (**16:01–16:46 EET** 2026-11-29), and **75 commits** on branch
  `batch00/foundation` the same day — **136 triggering pushes** vs
  **131 deployment records** observed on the Vercel dashboard at
  **~16:51 EET** (39 Ready, 92 Error). The gap of 5 is likely pushes
  predating the Git link or batched pushes; the coordinator confirms the
  exact mapping via browser.
- Vercel's Git integration triggers **one preview deployment per push**.
  Each intermediate commit is an **incomplete source tree** (e.g. an API
  route committed before its service module), so its build fails —
  hence **92 Error deployments**.
- Each deployment, failed or not, consumes the Hobby plan's
  **100-deployments-per-day quota**. The quota is what rate-limited the
  PR #2 head: `Deployment rate limited — retry in 24 hours`, code
  `api-deployments-young-hobby-team`, first seen **~16:51 EET
  2026-11-29**, likely clearing **~16:51 EET 2026-11-30**.
- The live preview that resulted is commit **`d56b689`** (Ready
  16:44 EET), the last complete-tree commit of upload batch 4. It is
  B01-complete: it differs from the PR head `9f84312` only by
  docs/reports/screenshots and test-config-only changes — no runtime
  code.

Conclusion: the failure was not code. It was the upload pattern
multiplied by one-deployment-per-push. The workflow below removes the
multiplier.

## 2. Principles

1. **Nothing uploads untested.** Local verification first, always.
2. **One coherent change = one commit.** Never upload individual files
   in separate commits.
3. **Code upload and deployment trigger are separate decisions.**
   A push must not deploy unless a human tagged that exact commit.
4. **Production never builds.** The production prohibition is absolute
   and is checked first in the gate script (§4).
5. **The workflow must work without any new credential.** A GitHub
   personal access token would remove the web-upload constraint, but it
   is a founder decision, not a requirement (§7).

## 3. Workflow

### Step 1 — Develop and test locally first

Before any upload, on the feature branch, all of these pass locally:

```bash
pnpm lint && pnpm typecheck && pnpm test        # lint, typecheck, unit
pnpm db:migrate && pnpm test:db                  # real-Postgres migration + integration
pnpm build                                       # production build
pnpm test:e2e                                    # Playwright (desktop + mobile)
```

A check that did not run is not a pass. Nothing uploads untested.

### Step 2 — Coherent local commits

Group the work into coherent local commits (one logical change each).
The commit that will be deployed must contain the **complete, tested
tree** — every file the change needs, and nothing half-applied.

### Step 3 — One web-upload batch per coherent change

Upload each coherent change in **one web-upload batch — all files at
once, one atomic commit on the branch**. Never upload individual files
in separate commits.

- If a change genuinely cannot fit in a single web-upload batch, split
  it into coherent `[vercel skip]` batches (below) and put `[deploy]`
  **only** on the final batch — the one that completes the tree.
- **Never** tag an intermediate or incomplete commit `[deploy]`.

### Step 4 — Tag commits explicitly

Every upload commit carries exactly one of these markers in its
commit message:

| Marker | Meaning |
|---|---|
| `[vercel skip]` | Intermediate upload. Must not deploy. Belt-and-braces marker; the gate script (§4) is what enforces the skip. |
| `[deploy]` | Complete, tested candidate. The **only** commits the gate allows to build. Use on exactly one commit per candidate. |

Examples:

```text
chore(b01): upload part 1 of 3 — auth pages [vercel skip]
feat(b01): complete candidate — all B01 files, CI green [deploy]
```

### Step 5 — Staging deployment only after CI passes

A `[deploy]` commit deploys to staging only when:

- CI on that exact SHA is green (all jobs, including the audit job), and
- any required migration has been applied to Neon staging via the
  controlled `staging-migrate` workflow (never from the app, never
  from the runtime role), and
- the SHA is the approved candidate for that staging round.

Staging deployments target the **one canonical staging environment**:

- URL: `https://nattafiq-git-batch01-core-product-ammar-and-asia.vercel.app`
- Database: the separate **Neon "Nattafiq Staging"** project only.
  Production `neondb` is never used for staging or testing.

After deployment, verify the deployed SHA before calling it done:

```text
GET https://nattafiq-git-batch01-core-product-ammar-and-asia.vercel.app/api/v1/healthz
→ {"status":"ok","buildSha":"<candidate SHA>","db":"connected"} (HTTP 200)
```

The `buildSha` must equal the candidate SHA. If it does not, the
deployment is not the candidate — report it as such.

## 4. The gate — Ignored Build Step (dashboard change)

Vercel builds run only when the Ignored Build Step exits non-zero
(exit 0 = skip the build, exit 1 = proceed). The gate below replaces
the current script. **The change itself is made on the Vercel
dashboard** — the Vercel MCP team scope returns 403, so it cannot be
set via the connector.

**Exact values for the coordinator (browser step):**

- Project: **`nattafiq`** (team `ammar-and-asia`)
- Setting path: **Settings → Git → Ignored Build Step** → select
  **Custom** → paste the script below

**Exact script:**

```bash
if [ "$VERCEL_ENV" = "production" ]; then
  echo "Skipping build: production builds are disabled (ADR-001)."
  exit 0
fi

case "$VERCEL_GIT_COMMIT_MESSAGE" in
  *"[deploy]"*)
    echo "Building: commit is tagged [deploy]."
    exit 1
    ;;
  *)
    echo "Skipping build: commit is not tagged [deploy]."
    exit 0
    ;;
esac
```

Rules the script encodes, in order:

1. **Production first, always.** If `$VERCEL_ENV` is `production`,
   skip — no build, no deployment, regardless of any tag. This
   preserves the existing production prohibition (ADR-001) and is
   load-bearing: it must stay the first check. A `[deploy]` tag on a
   merge to `main` still cannot produce a production deployment.
2. **Only `[deploy]` builds.** A commit whose message contains
   `[deploy]` proceeds to build. Any other commit — including every
   `[vercel skip]` intermediate upload — is skipped.
3. **Fail-closed.** If the commit message is empty or unreadable, the
   build is skipped. A skipped legitimate candidate is recoverable
   (see §6); an unwanted deployment is not.

Current script being replaced (for the record):

```bash
if [ "$VERCEL_ENV" = "production" ]; then exit 0; else exit 1; fi
```

**Verify the gate after setting it** (two pushes, both cheap in CI
terms and free of Vercel quota once the gate holds):

1. Push a `[vercel skip]` commit and confirm **no** Vercel deployment
   is created for it.
2. Push a `[deploy]` commit and confirm exactly **one** preview
   deployment is created for it.

Until both checks pass, treat the gate as unproven and do not rely on
it to protect the quota.

## 5. Rate limits — do not retry, do not substitute

- **Never retry a rate-limited deployment repeatedly.** Retries do not
  clear a quota window; they only burn the next one.
- If limited, complete all independent code and testing work, and
  report the exact remaining blocker: the limit code, the time first
  seen, and the expected clearing time.
- **Current status (2026-11-29 ~16:51 EET):** Hobby quota exhausted
  (`api-deployments-young-hobby-team`, "retry in 24 hours"), likely
  clearing **~16:51 EET 2026-11-30**. PR #2 head `9f84312` has no
  deployment until then. The live staging preview remains `d56b689`
  (Ready 16:44 EET).

## 6. Recovery path if the limit is still active at deploy time

1. **Wait for the 24-hour window to clear.** Do not force, retry, or
   work around the limit.
2. When the window clears, deploy the approved candidate SHA once,
   with a single `[deploy]` commit (or a manual dashboard deployment
   of that exact SHA — see fallback below).
3. **Do not report an older SHA as the deployed candidate.** If the
   candidate SHA has no deployment, say so: the candidate is
   "awaiting deployment (rate limit until ~<time>)", not "deployed".
   The live staging SHA stays `d56b689` until a newer candidate
   deployment is verified via `/api/v1/healthz`.
4. **Fallback if the gate ever blocks a legitimate `[deploy]` build**
   (e.g. the commit-message variable is unavailable): deploy that
   exact SHA manually from the Vercel dashboard
   (Deployments → create a deployment from the branch/commit), verify
   via `healthz`, and record the manual deployment in the batch
   report. Do not edit the gate script to "fix" it in the moment —
   report the gate failure and fix it deliberately.

## 7. What is forbidden

- No production build or deployment without explicit founder approval
  (the gate enforces this; the approval is still required).
- No Vercel subscription purchase and no additional Vercel projects
  without founder approval.
- No pushing to a remote, no force-push, no self-merge (repo rules in
  `AGENTS.md`).
- No migration on app startup or build, and never from the runtime
  role (see `docs/ADR-001-vercel-deployment.md` and
  `.github/workflows/staging-migrate.yml`).

## 7a. PWA assets — no deployment change

- The service worker (`public/sw.js`), the manifest
  (`public/manifest.webmanifest`), the PWA icons (`public/icons/`) and
  the offline page (`src/app/offline/`) are ordinary static/app assets:
  they ship with the normal build and need no deployment change, no new
  Vercel project, no domain, and no environment variable.
- The `[deploy]` gate is unaffected: PWA commits are `[vercel skip]`
  intermediates like any other workstream commit; only a `[deploy]`
  commit builds.
- `/sw.js` is served with `Cache-Control: no-cache` (see
  `next.config.ts`) so worker updates always revalidate; the worker
  itself never caches commercial or private content (policy:
  `docs/PWA-SECURITY.md`).
- The worker registers only in production builds. The CI e2e-c job
  runs a dev server, so it must set `NEXT_PUBLIC_PWA_DEV_SW=true`
  for the service-worker e2e tests (otherwise they fail loudly naming
  the flag — by design, never vacuously green).

## 8. Founder decision (not a requirement)

A **GitHub personal access token with `contents:write`** would enable
atomic `git push` from this environment and remove the web-upload
constraint entirely (one push = one commit = one deployment, with no
intermediate incomplete trees). This is a founder decision: it has
not been requested or granted, and **this workflow must work without
it**. If the founder grants it later, update this document and keep
the `[deploy]` gate — the gate protects the quota even with `git push`.

## 9. References

- `docs/ADR-001-vercel-deployment.md` — governing decision (amended
  2026-11-29 to adopt this workflow).
- `docs/START_HERE.md` — current status, live staging SHA, rate-limit
  status.
- `docs/reports/B01-implementation.md` §1, §5 — the incident record
  and the staging-migration record.
- `.github/workflows/staging-migrate.yml` — controlled staging
  migrations (manual dispatch, migrator role, journal verification).
- `.github/workflows/ci.yml` — CI jobs, including the dependency audit
  (`pnpm audit --audit-level=critical`).
