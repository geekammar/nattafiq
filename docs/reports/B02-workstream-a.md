# B02 Workstream A — Final confirmation + group execution

- **Branch:** `b02/workstream-a`, base `7e87c3e1236dc1d887fb4419d8c15ae3969547b2` (merged main, PR #2)
- **Scope:** §1a endpoints + services + UI + tests. No production touch, no push, no merge.
- **Status:** implemented, all gates green (see Evidence).

## What was built

### Endpoints (all `Idempotency-Key` required, `withGroupLock`, session auth, suspension checks, audit + product events in the same transaction)

| Route | Behaviour |
|---|---|
| `POST /api/v1/groups/:id/confirmation-rounds` | Organizer opens one OPEN round. FINAL offer, minimum reached, supplier acceptance source (public), deadline future and ≤ collection deadline. Group → CONFIRMING. |
| `POST /api/v1/participations/:id/confirm` | Self only. Exact snapshot (same round/offer/quantity as the reservation); server-computed total; same-snapshot re-confirm returns the stored confirmation. |
| `POST /api/v1/groups/:id/reopen` | Organizer, CONFIRMING only. Round → CANCELLED, CONFIRMED → RESERVED, optional new collection deadline must be future. Group → COLLECTING, `confirmation_deadline` NULL. |
| `POST /api/v1/groups/:id/execute` | Organizer, once. Open valid round, exact offer version, eligibility re-derived under the lock from live confirmations, confirmed units ≥ min. Exactly one `fulfillment_orders` row + one `fulfillment_items` row per eligible participant; other RESERVED/CONFIRMED → NOT_SELECTED; INTERESTED/WAITLISTED/PENDING_APPROVAL untouched (transition table). Confirmations stay live as the executed agreement record. |

### Services

- `src/modules/commitment/service.ts` (new): `openConfirmationRound`, `confirmParticipation`, `reopenGroup`, `getConfirmationStatus`.
- `src/modules/fulfillment/service.ts` (new): `executeGroup`, `getOrderForGroup`.
- `src/modules/groups/service.ts`: `fetchOpenRound`, `fetchRoundRow`, `invalidateRound`, `confirmedUnits`; `expireGroupIfDue` rewritten — round expiry settles CONFIRMING → COLLECTING (round EXPIRED, CONFIRMED → RESERVED, confirmations invalidated); group expiry (both deadlines passed) closes the round as EXPIRED and expires CONFIRMED participations too. The open round's deadline is authoritative.
- `src/shared/transitions.ts`: `effectiveLifecycle` CONFIRMING corrected — the group expires only once BOTH the collection deadline and the round deadline have passed (later of the two is operative); a passed round deadline alone returns the group to COLLECTING.
- `src/modules/offers/service.ts`: `publishOffer` allows CONFIRMING; a material offer change supersedes the open round (SUPERSEDED), invalidates its confirmations, returns participants to INTERESTED.
- `src/modules/participation/service.ts`: withdrawing a CONFIRMED participation invalidates its live confirmation (history preserved).
- `src/infra/rate-limit.ts`: added `confirmPerAccount` 30/10min, `roundOpenPerAccount` 10/60min, `reopenPerAccount` 10/60min, `executePerAccount` 10/10min.
- UI: organizer confirmation section (open round, confirmed-vs-reserved, execute, reopen, recorded-order summary, `data-round-id` on the section for testability) in `organizer-actions.tsx` + dashboard page; participant confirm UI (quantity frozen, server total preview, terms + external-transfer risk checkboxes) in `participation-actions.tsx` + reservation page. Arabic RTL, 44px targets, `router.refresh()` after every mutation, zero `window.location.reload()` in `src/`.

## Evidence (all in this worktree, local only)

- `pnpm lint` — clean.
- `pnpm typecheck` — clean.
- `pnpm test` — **153/153 pass, 17 files** (78 unit incl. new `tests/unit/b02-commitment.test.ts`; 75 integration incl. new `tests/integration/b02-commitment.test.ts` 15/15: open-round validation, confirm + replay, expiry settle, reopen, execute-once + replay, below-minimum/stale-round/suspension, status read, offer-change supersede, parallel confirms, parallel executes, confirm-vs-withdraw race, confirm-vs-offer-change race, last-unit join race with maxUnits 2 / 3 parallel joins → exactly 2 RESERVED + 1 CAPACITY_FULL).
- `pnpm build` — pass (dev server stopped first).
- E2E `tests/e2e/b02-confirmation.spec.ts` (filename required by CI e2e-c):
  - **mobile-390: 6/6 pass** in 3.1m (Journey A 36s, C 20s, D1 11.6s, D2 1.5m, D3 12s, D4 11.9s) — final spec except the D2 timing change below.
  - **desktop: 6/6 pass** across runs on the final spec: A 1.2m, C, D1, D3, D4, D2 re-run 1.9m after the timing fix.
  - D2 uses a 90s round deadline + 95s wait (was 45s/50s): on the throttled sandbox the first confirm POST can take >41s to land, expiring a 45s round before it arrives. Expiry itself is covered deterministically by integration tests.
  - E2E per-test cap is 300s (was 120s): cold route compiles take 10–75s on the shared 1.5-CPU sandbox; CI is unaffected (same journeys finish far faster there).
  - Spec uses `fillStable`/`checkStable` helpers: React hydration can lag `networkidle` by seconds on this box, wiping a fill/check that lands before React attaches (this caused the lost `SUP-A-1` reference and the stuck-disabled accept button in earlier runs).

## Integrator needs (coordinator: merge first, then reconcile)

- **`src/shared/contracts.ts` is integrator-owned and MUST NOT be committed from this branch.** The integrator's version (branch `b02/integrator`, commit `00d2b3a`) lacks my 4 DTO schemas, which I appended locally only for testing: `confirmationRoundDtoSchema`, `confirmationDtoSchema`, `executionOrderDtoSchema`, `confirmationStatusDtoSchema`. My services/routes/UI/tests will not compile against the merged tree until those are added (by the integrator or at merge). My open/reopen command schemas are already the integrator's identical versions.
- `rate-limit.ts` overlap: the integrator has `confirmPerAccount` + `executePerAccount` (aligned); mine additionally adds `roundOpenPerAccount` and `reopenPerAccount` — merge those in.
- Shared-helper changes for coordinator review: `effectiveLifecycle` CONFIRMING correction, `expireGroupIfDue` round-expiry handling, `publishOffer` CONFIRMING supersede, `withdrawParticipation` confirmation invalidation.
- No missing columns: migration 0004 adds no commerce columns; nothing needed from it.
- "Others → NOT_SELECTED" on execute is constrained by `transitions.ts`: only RESERVED/CONFIRMED can transition to NOT_SELECTED; INTERESTED/WAITLISTED/PENDING_APPROVAL stay as-is.

## Environment findings (local sandbox, for the record)

- **Do NOT run e2e with the dummy Clerk keys from the task brief.** They are fake (`not-grizaly-4.clerk.accounts.dev` returns 400 `host_invalid`), and with any Clerk key set the middleware 307-redirects every browser navigation to the Clerk handshake, which the sandboxed browser cannot complete (no internet; the egress proxy refuses its CONNECT). CI sets NO Clerk keys, so the middleware is not installed and fixture auth works. Local runs must likewise set no Clerk keys.
- The sandbox browser cannot use the egress proxy at all (`ERR_TUNNEL_CONNECTION_FAILED` even for example.com); `NO_PROXY` bypass for localhost only works when the proxy is passed explicitly with separate credentials — irrelevant once Clerk keys are omitted.
- The VM repeatedly OOM-killed browser runs (4 Next dev servers share 1.5 CPUs / ~6GB). Mitigations that worked: `--workers=1`, `NODE_OPTIONS=--max-old-space-size=1024` on the dev server, pre-warming routes with invalid-body POSTs (400, no side effects, no budget), running one heavy command at a time, stopping the dev server before `pnpm build`. Two runtime restarts interrupted runs; the dev server had to be restarted after each.
- The disposable DB `nattafiq_b02_a` was reset (drop/create/migrate/seed) three times during the session: once after the DB was found dropped with `root` stripped of CREATEDB/CREATEROLE (restored via the postgres superuser), and twice to refresh the persistent per-database rate-limit budgets (group creation 5/organizer/24h) after failed e2e attempts consumed them — mirroring CI, where each e2e job gets a fresh disposable DB. Final e2e budgets on the last DB: ORG_A 3, ORG_B 1, ORG_3 2, ORG_4 2 (all ≤ 5). No new fixture organizers were added.
- No production, staging, or unrelated-project state was touched.
