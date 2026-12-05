# ADR-005 — Membership authorization policy (B02c §5)

Status: **Accepted** (B02c final closure, 2026-12-05).
Scope: resolves the second MEDIUM FAIL of the focused security review
(2026-12-05): *membership suspension does not exist* —
`membership_status` is PENDING/APPROVED/REVOKED only, and no
membership-suspension check existed in any read path. Account
suspension (`isActorEligible`) and group suspension
(`moderation === "ACTIVE"` on the public branch) already worked;
membership suspension was a missing feature, not a leak.

## Decision 1 — No membership-level SUSPENDED state

**We do NOT add a suspension state.** A fourth enum value would be
redundant, and every gate would have to treat it exactly like REVOKED
for current-offer access anyway. Every legitimate temporary-removal
case is already covered by the combination of:

- **Revocation + re-admission** (this ADR): revoke ends access now;
  a fresh invitation (private groups, via `redeemInvitation`, which
  accepts a CANCELLED participation row) or a re-join (public groups,
  via `joinGroup`, which restores APPROVED) restores it. Revocation
  is therefore reversible, which is what a suspension state would
  have been for.
- **Account suspension** (`users.suspended_at` + `isActorEligible`):
  the temporary axis at account level — a suspended account gets the
  public view of a public group at most, and not-found for private
  groups, even if it owns the group or is an approved member.
- **Group suspension** (`groups.moderation`): the temporary axis at
  group level — commercial writes blocked, historical access
  preserved.

What was actually missing was not the enum value but three things,
all implemented in this batch: (a) an explicit, authorized revoke
operation with a post-execution guard, (b) a read rule that does not
grant current-offer access on membership alone, and (c) membership
rechecks on protected writes. No migration was needed: the change is
code-only over the existing `group_memberships` / `participations` /
`confirmations` / `audit_events` / `notifications` tables.

## Decision 2 — Current-offer access requires membership AND an active participation

A member view (owner projection minus owner extras) is granted only
when **all** of these hold:

1. the actor is eligible (verified, non-suspended, has a user id);
2. the actor is not the owner (owners have their own branch);
3. `group_memberships.status = 'APPROVED'`;
4. the actor's participation state is **active**:
   INTERESTED, RESERVED, WAITLISTED, CONFIRMED, or ORDERED;
5. the group lifecycle is not DRAFT (drafts are owner-only, rule 8).

Before this change, condition (4) did not exist: a WITHDRAWN member
kept APPROVED membership and therefore kept full current-offer access
indefinitely — including to offer versions published *after* they
withdrew. That is now closed. The single source of truth is
`resolveGroupView` (`src/modules/groups/access.ts`); `getGroupDetail`
delegates to it, and the `/g/[slug]` page and
`GET /api/v1/groups/:id` render exactly the view it returns.

### Role × lifecycle matrix (private groups)

| Role / lifecycle | DRAFT | COLLECTING | CONFIRMING | ORDERED | FULFILLING | terminal* |
|---|---|---|---|---|---|---|
| Owner | owner | owner | owner | owner | owner | owner |
| Approved + active participation | 404 | member | member | member | member | member |
| Approved + terminal participation (WITHDRAWN/REJECTED/EXPIRED/CANCELLED/NOT_SELECTED) | 404 | 404 | 404 | 404 | 404 | 404 |
| Pending applicant (PENDING_APPROVAL) | 404 | pending† | pending† | pending† | pending† | pending† |
| Revoked member | 404 | 404 | 404 | 404 | 404 | 404 |
| Stranger / guest | 404 | 404 | 404 | 404 | 404 | 404 |
| Suspended account (any of the above) | 404 | 404 | 404 | 404 | 404 | 404 |
| Unverified account | 404 | 404 | 404 | 404 | 404 | 404 |

\* Terminal = COMPLETED, CLOSED_WITH_ISSUES, CANCELLED, EXPIRED.
† Pending view = minimal shape only: id, slug, lifecycle,
moderation, own participation state. No title, no offer, no member
data, no payment instructions. It is lifecycle-independent by
design: execution leaves PENDING_APPROVAL rows untouched (they hold
no reservation), and the minimal shape reveals no offer data, so a
pending applicant keeps exactly the status view in later lifecycles.
DRAFT is the only exception — owner-only, since no join path exists
while DRAFT.

### Public groups

Same matrix, except the `404` cells for a non-owner become the
**public projection** when the group is published (`PUBLIC_LINK` +
`moderation = ACTIVE` + lifecycle ≠ DRAFT), across COLLECTING,
CONFIRMING, ORDERED, FULFILLING and terminal states. Public content
is public: a withdrawn, revoked, suspended or guest actor sees
exactly the public projection and nothing more. A suspended public
group shows nothing to anyone except owner / approved members with
active participations. `GET /api/v1/groups/public/:slug` is the same
public projection, actor-less.

### What "terminal" does NOT lose

A member whose participation is terminal keeps **their own history**,
through reads keyed on the participation row rather than on
membership — revocation/withdrawal never breaks them:

- `getMyParticipation` / `getMyParticipationForGroup` — own
  participation row, any state (incl. CANCELLED/WITHDRAWN);
- `listMyParticipations` — own participations, newest first;
- the §4 history read model (read-only own-history of agreements) —
  out of scope here; this batch only guarantees revocation does not
  break it, which the tests pin;
- payment records, confirmations, fulfillment items and audit rows
  are never deleted (see Decision 3).

What a terminal member loses is the **group** and its **current and
future offers**: no member view, no confirmation status
(`getConfirmationStatus` requires APPROVED membership + an active
participation), and no listing in `listMyGroups` (WITHDRAWN groups
drop out of "my groups"; the group stays reachable through
"my reservations" instead).

## Decision 3 — The authorized revoke operation

`POST /groups/:id/members/:userId/revoke` (owner-only, idempotency
required, body `{ expectedRevision, reason }`) → `revokeMembership`
(`src/modules/participation/service.ts`). New endpoint, additive
contract entry (CONTRADICTIONS.md C20, manifest + API_CONTRACTS.md).

- **Owner-only**, under the group lock, with optimistic concurrency
  (`expectedRevision`). Non-owners get neutral NOT_FOUND. The
  organizer cannot revoke their own membership (CONFLICT).
- **Reason required** and stored in the audit trail
  (`membership_revoked`, `safe_before`/`safe_after` + reason). The
  member is notified (`MEMBERSHIP_REVOKED`, deep link to their own
  reservations) — revocation is never silent.
- **Effect:** membership → REVOKED (`revoked_at` stamped; the row is
  never deleted). A live participation (PENDING_APPROVAL /
  INTERESTED / RESERVED / WAITLISTED / CONFIRMED) is cancelled with
  it — otherwise a revoked member's reservation would keep consuming
  capacity and could be executed into an order they can no longer
  see. Live confirmations are invalidated (`invalidated_at` set,
  history preserved), exactly as a withdrawal does. A revoked PENDING
  applicant's participation becomes CANCELLED (not REJECTED —
  REJECTED stays the `rejectParticipation` outcome).
- **Idempotent** by key and by outcome: a same-key replay returns the
  stored result; a fresh key on an already-REVOKED membership
  returns 200 with the current REVOKED state.
- **Not a commercial write:** no `assertGroupWritable` — revocation
  stays available while the group is suspended, and in any lifecycle.
- **Re-admission:** a fresh invitation (private) or re-join (public)
  restores the member through the normal approval path
  (PENDING → APPROVED). This reversibility is why no suspension state
  is needed (Decision 1).

### Post-execution guard (rules 4–5)

Revocation is **refused** (CONFLICT, nothing changes) while **any**
of these hold for the target member — all re-read live under the
group lock:

1. participation state ORDERED;
2. any `fulfillment_items` row for the member;
3. any `external_payment_records` row in a non-VOIDED state
   (REPORTED / ACKNOWLEDGED / DISPUTED) — a live payment obligation
   or an open receipt dispute;
4. a live confirmation (`invalidated_at IS NULL`) in an EXECUTED
   round;
5. an OPEN or REVIEWING `abuse_reports` row by the member on the
   group — so revocation cannot silence a reporter.

The guard is **per-target, not per-group**: a NOT_SELECTED member
(not part of the executed order) can still be revoked after
execution. Revocation must never silently erase an executed order, a
payment obligation or a receipt dispute, and an organizer must not be
able to cut an executed member out after the fact. A member in that
position can only leave through the fulfillment / payment-dispute
flows, never through revocation.

## Decision 4 — Membership is rechecked on every protected action (rule 7)

`requireActiveMembership` (`src/modules/groups/access.ts`): inside
the group-locked transaction, the actor's membership must be APPROVED
right now. It runs **before** the idempotency replay branch — a
replay after revocation is refused, never served from the old result.
Neutral NOT_FOUND, like every other membership gate. Applied to:

- `updateQuantity` (quantity amendment),
- `acceptOffer` (offer acceptance),
- `confirmParticipation` (confirmation-round confirm).

**Deliberate exception — post-execution obligation/dispute
actions.** These are authorized by the executed ORDERED
participation itself, not by membership, because rule 4 requires
them to survive:

- `createPaymentReport` (report a payment / refund),
- `receiveItem` / `reportIssue` / `resolveIssue` (receipt + delivery
  disputes),
- `getPaymentInstructionsForParticipation` keeps its existing
  APPROVED-membership gate (a current-access read of private
  instructions) — consistent because the authorized revoke operation
  is refused once execution exists, so an ORDERED member always
  still holds APPROVED membership through the authorized path.

The two rules compose instead of conflicting: the revoke guard
(Decision 3) is what makes the membership gate on instructions safe,
and the participation-based authorization is what makes the
obligation path survive even inconsistent data (pinned by test 19).

**Withdrawal needs no membership gate.** Withdrawing is a protective
cancellation, not a commercial action; a revoked member's
participation is already CANCELLED by the revoke operation, so the
state machine refuses a second withdrawal anyway.

## Decision 5 — Abuse reporting survives revocation (rule 5)

Abuse reporting is a safety channel, not a commercial action. The
trust gate for private groups now admits the owner, anyone who ever
held a membership (PENDING / APPROVED / REVOKED), and anyone with a
participation row in the group — so a revoked or withdrawn member can
still report the organizer. A stranger with no membership and no
participation still gets neutral NOT_FOUND. Combined with guard
condition (5) above, revocation can neither silence a member who has
already reported nor one who reports afterwards.

## Decision 6 — Draft defense-in-depth (rule 8)

No transition leads back to DRAFT, so a non-owner with access to a
draft can only arise from inconsistent data — every read still fails
closed:

- `resolveGroupView`: the member branch requires lifecycle ≠ DRAFT;
  the public branch already excluded DRAFT; owners keep full draft
  access in any moderation state.
- `getConfirmationStatus`: non-owner + DRAFT → NOT_FOUND.
- `listMyGroups`: the non-owner branch requires lifecycle ≠ DRAFT.

## What this batch does NOT change

- No migration, no enum change, no new table.
- `rejectParticipation` (pending-only) is unchanged; revoke covers
  PENDING members too but records CANCELLED, not REJECTED.
- `joinGroup` (public) still restores APPROVED on re-join — the
  public re-admission path.
- `withdrawParticipation` still leaves membership untouched (re-join
  stays possible); only the *read* consequence changed (Decision 2).
- The §4 history read model is a separate workstream; this batch
  only guarantees revocation/withdrawal do not break own-history
  reads (Decision 2, tests 1/6/10/18).
- No organizer UI for revocation was added (API + service only) —
  see open items.

## Evidence

`tests/integration/b02c-membership.test.ts` — 26 tests, real
PostgreSQL, disposable database (see the file header for the
role × lifecycle matrix). Regression: full `pnpm test:unit`
(167/167) and `pnpm test:db` (all integration files) green; `pnpm
lint`, `pnpm typecheck`, `pnpm build` green.

## Open items

1. **Organizer UI for revocation** — no roster action calls the new
   endpoint yet; a follow-up should surface "revoke member" in the
   organizer dashboard (with the reason field and the CONFLICT
   wording for executed members).
2. **Second revocation after re-admission does not re-notify** — the
   `MEMBERSHIP_REVOKED` notification dedupes per (user, group), so a
   member revoked twice (revoke → re-admit → revoke) gets one
   notification; the audit row is the authoritative record. Revisit
   if re-revocation becomes common.
3. **Pending applicants can report** — a consequence of Decision 5's
   "ever held a relationship" rule (a PENDING applicant holds a
   PENDING membership + participation). Intended, but worth a
   product review if report spam from applicants appears.
4. **`listMyParticipations` shows the CURRENT offer title**, not the
   accepted one (it joins on `current_offer_version_id`). A
   withdrawn/revoked member therefore still sees the current title
   in their own history list. That join belongs to the §4 history
   workstream; flagged here, not changed here.
