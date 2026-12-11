# ADR-004 — Quantity Amendment (explicit single-step amendment)

**Status:** Accepted (founder decision 2026-12-02 ~00:26 EET — B02 integrated
repair, "fix defects first"; implemented on branch `b02r/qty-amendment`).
**Date:** 2026-12-02.
**Context:** Live B01 acceptance on the B02 staging deployment (2026-12-01)
found Defect 1: changing a reservation quantity silently revoked the
offer acceptance and dropped the reservation's units from group progress
until the participant re-accepted. The behaviour was intentional in B01
(`updateQuantity` cleared acceptance; `reservedUnits()` counts only
accepted current-offer reservations) and pinned by tests, but the
founder decided it is the wrong product behaviour: a quantity change
must NOT silently invalidate acceptance or remove valid reserved units
from group progress. See `docs/reports/B01-repair-report.md` §9.2, §9.5.

## Decision

A quantity change is a **single explicit amendment step**:

- The UI shows the existing quantity, the new quantity, the unit price,
  and the exact new total **including all applicable fees**
  (`qty × (unitPrice + extraPerUnit) + extraPerParticipant`, bigint
  minor units, EGP — the same `computeTotal` the server uses).
- The participant gives **explicit consent** to the amended quantity AND
  the new total (checkbox + confirmation action). The server contract
  requires it: `PATCH /api/v1/participations/:id/quantity` takes
  `offerVersionId` (must equal the group's current offer version) and
  `amendmentConsent: true`. A changed offer version or changed
  commercial terms are never silently accepted — a stale version is
  `STALE_OFFER`, and a missing/false consent is `VALIDATION`, enforced
  by the route schema AND re-checked in the service (never UI-only).
- With consent, a `RESERVED` participation **keeps (renews) its
  acceptance** on the current offer at the amended quantity
  (`accepted_offer_version_id = current`, `accepted_at = now`), and its
  units keep counting in group progress. Money is recalculated
  server-side; the returned DTO carries the server total.
- The amendment is atomic under the group lock: capacity is re-checked
  (whole-quantity rule) and quantity + acceptance update in the same
  transaction. A failed amendment (exhausted capacity, stale offer,
  missing consent, suspended group) changes nothing — the previous
  valid reservation is untouched (validation precedes every `UPDATE`).
- `INTERESTED` and `WAITLISTED` quantities are stored only; they never
  become confirmed reservations implicitly, and no acceptance is created
  for them. An unaccepted offer is never restored without explicit
  consent.
- Amendment is allowed only while the group is `COLLECTING` (quantity is
  frozen during a confirmation round — `CONFIRMING` — as before). If a
  live final confirmation exists anyway, the amendment invalidates it
  (`invalidated_at`, history preserved) and demotes the participation to
  `RESERVED`: an obsolete final confirmation is never preserved after a
  quantity or agreement change.
- Every amendment is recorded in the existing `audit_events` table
  (action `participation_quantity_amended`, before/after quantity,
  acceptance, and server total, plus `amendmentConsent: true` and
  whether a confirmation was invalidated). No new table was needed, so
  no new migration was created.
- Idempotency reuses the existing mechanism (`Idempotency-Key` header,
  command `participations.quantity:<id>`, canonical-body hash, 7-day
  TTL): a duplicate request replays the stored result without a second
  effect or a second audit row; a key reused with a different payload is
  `CONFLICT`.

## What changed (supersedes B01)

- `src/shared/contracts.ts`: `quantityPatchSchema` now requires
  `amendmentConsent: z.literal(true)`.
- `src/modules/participation/service.ts`: `updateQuantity` preserves /
  renews acceptance with consent (was: clears it); the `joinGroup`
  re-join path for an existing `RESERVED` participation does the same
  (its body already carries `acceptedTerms: true` as explicit consent).
  `reservedUnits()` is unchanged — it already counted accepted
  current-offer reservations; the fix is that amendments no longer
  un-accept them.
- `src/components/participation-actions.tsx`: the quantity form shows
  current quantity, unit price, and new total, and requires the
  amendment-consent checkbox before submitting.
- `docs/API_CONTRACTS.md` and `src/shared/endpoint-manifest.ts`: the
  `PATCH /participations/:id/quantity` entry describes the amendment
  contract.
- Tests updated to the new behaviour (coverage kept, not deleted):
  `tests/integration/b01-commerce.test.ts` (12) and
  `tests/e2e/b01.spec.ts` (public join flow); new coverage in
  `tests/integration/b02r-quantity-amendment.test.ts` and
  `tests/e2e/b02r-quantity-amendment.spec.ts`.

## What this does NOT change

- A new offer version still resets `RESERVED`/`CONFIRMED` participants
  to `INTERESTED` (they must accept the new offer explicitly).
- The separate `accept-offer` step still exists for accepting an offer
  without changing quantity.
- Withdrawal, waitlist FIFO, promotion, confirmation, and execution
  semantics are unchanged.
- No new endpoint was added: the amendment is the same
  `PATCH /participations/:id/quantity` route with a stricter contract.
