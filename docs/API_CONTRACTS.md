# API_CONTRACTS.md — endpoint ownership manifest (B01)

Source: Technical Design §5
(`docs/source/Nattafiq_Technical_Design_API_Contracts_v1.0_AR.md`), with
Database Design §2 and Security §5/§8. The executable form of this manifest
is `src/shared/endpoint-manifest.ts` — keep the two in sync.

**B01 status: the B01 endpoints below are implemented in batch B01;
B02 endpoints remain NOT IMPLEMENTED.** Only `GET /api/v1/healthz` was
implemented in B00. The five admin endpoints were relabelled B02 → B01
by the B01 reviewer mission — see `docs/CONTRADICTIONS.md` C13. The
share-intent endpoint is a B01 additive analytics endpoint — see C14.

Base: `/api/v1`. JSON UTF-8. Zod strict (unknown keys rejected). UUIDs.
ISO 8601 UTC. Money: minor units (EGP piasters) as **decimal strings** in
JSON, `bigint` on the server. No floats.

## Conventions (Technical Design §4)

- Success: `{ "data": ... }`. Lists: `{ "data": [...], "page": { "nextCursor": string | null } }`, default page 20, max 50, stable cursor `(created_at, id)`.
- Errors: `{ "error": { "code", "message", "retryable", "requestId", "fieldErrors?" } }`. No stack traces, no PII.
- Status codes: 201 create, 200 read/action, 204 revoke without DTO, 400 validation, 401 auth, 403 known forbidden, 404 unknown / private-unauthorized, 409 conflict / state / version / deadline / capacity, 422 policy, 429 with `Retry-After`, 503 temporary.
- `Idempotency-Key` is **required** for every sensitive business POST/PATCH/PUT. Scope: actor + command + key, with a canonical-body hash. A replay re-checks ACL and returns the stored safe result without repeating effects; a key reused with a different payload is rejected.
- `expectedRevision` on owner commands that change the agreement; `offerVersionId` on accept/confirm/join; `roundId` on confirm/execute.
- The actor always comes from the session — never `actorId`, `role`, or `amountTotal` from the client.
- CSRF: same-origin `Origin` check + the auth SDK's mechanism on every mutation, including anonymous reports. No mutations via GET.
- `Cache-Control: no-store` for private data; public reads are also `no-store` in the pilot (prevents stale policy/suspension). The slug is never authorization.
- Stable error codes: `FORBIDDEN`, `NOT_FOUND`, `INVALID_STATE`, `STALE_OFFER`, `CAPACITY_FULL`, `DEADLINE_PASSED`, `POLICY_DISABLED`, `VALIDATION`, `RATE_LIMITED` (see `src/shared/errors.ts`).
- Actors: **O** = group owner, **M** = participant (self only), **A** = admin (MFA + recent re-verification), **V** = visitor, **U** = verified account.

## Endpoint table

| Method / path (after /api/v1) | Actor | Purpose | Idempotency | Owner module | Batch | B00 status |
|---|---|---|---|---|---|---|
| GET /healthz | V | Service health: status, build SHA, DB readiness. No secrets. | n/a | infra/db + app/api | B00 | ✅ IMPLEMENTED |
| POST /groups | U | Create group in DRAFT; policy allowlist enforced | required | modules/groups | B01 | ✅ IMPLEMENTED |
| GET /groups/public/:slug | V | Public group DTO (public active only) | n/a | modules/groups | B01 | ✅ IMPLEMENTED |
| GET /groups/:id | O | Authorized detail; pending sees own status only | n/a | modules/groups | B01 | ✅ IMPLEMENTED |
| GET /me/groups | U | Owned/joined summaries (cursor) | n/a | modules/groups | B01 | ✅ IMPLEMENTED |
| GET /groups/:id/participants | O | Owner roster, minimal fields | n/a | modules/participation | B01 | ✅ IMPLEMENTED |
| GET /me/participations/:id | M | Own participation snapshot only | n/a | modules/participation | B01 | ✅ IMPLEMENTED |
| PATCH /groups/:id/draft | O | Edit draft (expectedRevision); DRAFT only | required | modules/groups | B01 | ✅ IMPLEMENTED |
| POST /groups/:id/publish | O | Publish draft; valid offer/policy/future deadline | required | modules/groups | B01 | ✅ IMPLEMENTED |
| POST /groups/:id/offers | O | New immutable offer version; invalidates old round/acceptances; before execution | required | modules/offers | B01 | ✅ IMPLEMENTED |
| POST /groups/:id/cancel | O | Cancel before ORDERED (reason); closes round, cancels reservations | required | modules/groups | B01 | ✅ IMPLEMENTED |
| POST /groups/:id/invitations | O | Create private invitation; token returned once, stored as hash | required | modules/groups | B01 | ✅ IMPLEMENTED |
| POST /invitations/redeem | U | Redeem token; creates PENDING_APPROVAL, no access before approval | required | modules/groups | B01 | ✅ IMPLEMENTED |
| POST /invitations/:id/revoke | O | Revoke invitation (new requests only) | required | modules/groups | B01 | ✅ IMPLEMENTED |
| POST /groups/:id/join | U | Join public group; unknown offer → INTERESTED; private via redeem/approval only | required | modules/participation | B01 | ✅ IMPLEMENTED |
| POST /participations/:id/approve | O | Approve pending private join; capacity check | required | modules/participation | B01 | ✅ IMPLEMENTED |
| POST /participations/:id/reject | O | Reject pending private join (reasonCode) | required | modules/participation | B01 | ✅ IMPLEMENTED |
| PATCH /participations/:id/quantity | M | Change own quantity; before final confirmation; no silent re-confirm | required | modules/participation | B01 | ✅ IMPLEMENTED |
| POST /participations/:id/accept-offer | M | Accept current FINAL offer; capacity re-checked | required | modules/participation | B01 | ✅ IMPLEMENTED |
| POST /participations/:id/withdraw | M | Withdraw own participation before execution | required | modules/participation | B01 | ✅ IMPLEMENTED |
| POST /participations/:id/promote | O | Promote waitlisted FIFO; whole quantity; reserve under lock; participant confirms itself | required | modules/participation | B01 | ✅ IMPLEMENTED |
| POST /groups/:id/reports | V | Abuse report; anonymous rate-limited; suspended groups stay reportable via neutral entry | required | modules/trust | B01 | ✅ IMPLEMENTED |
| GET /admin/reports | A | Admin report queue (cursor, state); minimal fields, no PII export | n/a | modules/trust | B01 | ✅ IMPLEMENTED |
| POST /admin/reports/:id/review | A | Review report (resolution, reason); audited; MFA + recent re-verification | required | modules/trust | B01 | ✅ IMPLEMENTED |
| POST /admin/groups/:id/suspend | A | Suspend group (reason); group lock; recent MFA | required | modules/trust | B01 | ✅ IMPLEMENTED |
| POST /admin/groups/:id/resume | A | Resume group (reason); does not extend deadlines | required | modules/trust | B01 | ✅ IMPLEMENTED |
| POST /admin/users/:id/suspend | A | Suspend user (reason); revoke sessions; local deny | required | modules/identity | B01 | ✅ IMPLEMENTED |
| POST /groups/:id/share-intent | V | Record a share-intent event (channel); analytics only, not proof of delivery (additive, C14) | n/a | modules/analytics | B01 | ✅ IMPLEMENTED |
| POST /groups/:id/confirmation-rounds | O | Open confirmation round; FINAL offer, min, supplier acceptance source; freezes terms | required | modules/commitment | B02 | NOT IMPLEMENTED |
| POST /participations/:id/confirm | M | Confirm in current round; exact snapshot; server returns computed total | required | modules/commitment | B02 | NOT IMPLEMENTED |
| POST /groups/:id/reopen | O | Reopen collection; invalidates round; valid announced deadline | required | modules/commitment | B02 | NOT IMPLEMENTED |
| POST /groups/:id/execute | O | Record external order once; confirmed roster ≥ min; no automatic purchase call | required | modules/fulfillment | B02 | NOT IMPLEMENTED |
| POST /orders/:id/start-fulfillment | O | Record start of delivery (ORDERED → FULFILLING) | required | modules/fulfillment | B02 | NOT IMPLEMENTED |
| POST /items/:id/report-delivery | O | Report delivery; a report is not proof | required | modules/fulfillment | B02 | NOT IMPLEMENTED |
| POST /items/:id/receive | M | Confirm own receipt after ORDERED; allowed under suspension | required | modules/fulfillment | B02 | NOT IMPLEMENTED |
| POST /items/:id/report-issue | M | Report issue on own item | required | modules/fulfillment | B02 | NOT IMPLEMENTED |
| POST /items/:id/resolve-issue | M | Record own outcome RECEIVED/FAILED; no forced receipt | required | modules/fulfillment | B02 | NOT IMPLEMENTED |
| PUT /groups/:id/payment-instructions | O | Set private external instructions; versioned + encrypted; before confirmation; change requires new offer version | required | modules/payment | B02 | NOT IMPLEMENTED |
| GET /participations/:id/payment-instructions | M | Decrypted authorized DTO; private external only, ORDERED selected, no-store | n/a | modules/payment | B02 | NOT IMPLEMENTED |
| POST /participations/:id/payment-reports | M | Report external payment; bounded amount; not bank verification | required | modules/payment | B02 | NOT IMPLEMENTED |
| POST /payment-reports/:id/acknowledge | O | Organizer acknowledges a report; not supplier/bank verification | required | modules/payment | B02 | NOT IMPLEMENTED |
| POST /payment-reports/:id/dispute | M | Dispute a payment report (reasonCode); audited | required | modules/payment | B02 | NOT IMPLEMENTED |
| POST /payment-reports/:id/resolve | O | Resolve disputed report (ACKNOWLEDGED/VOIDED) with reason; no funds movement | required | modules/payment | B02 | NOT IMPLEMENTED |

## Offer payload (Technical Design §5)

`title` (1–120), `description` (≤2000 plain text), `unitLabel` (≤40),
`pricingKind` FINAL / ESTIMATE / UNKNOWN, `currency` EGP,
`unitPriceMinor?` (required when FINAL), `referencePriceMinor?`,
`extraPerUnitMinor` / `extraPerParticipantMinor` default `"0"`,
supplier reference name/URL and acceptance source/time when applicable,
`deliveryTerms`, `cancellationTerms` (≤1000 each). No raw HTML, no
server-side fetch, no user image URLs rendered. Money limits per Database
Design §6; non-negative; integer quantity max 1000/member, 10000/group;
amounts computed server-side. The final-terms snapshot includes the supplier
and the payment-instruction version fingerprint — never secrets in a public
offer.

Example join response (201):

```json
{
  "data": {
    "participationId": "<uuid>",
    "state": "RESERVED",
    "quantity": 2,
    "totalMinor": "60000",
    "currency": "EGP",
    "paymentRequiredNow": false
  }
}
```

Capacity unavailable → 409 unless `waitlistIfFull` is explicitly true; no
implicit partial fill. Unknown/estimate total is `null` or explicitly
marked estimated. A private applicant receives a neutral pending state —
no offer details until approval.

## Notes

- **Group completion** is derived transactionally after item outcomes: all
  terminal with an issue → `CLOSED_WITH_ISSUES`; all received → `COMPLETED`.
  No generic status PATCH.
- **Payment acknowledgement (COD)** by the owner only records a report, not
  proof of supplier receipt; never mark it verified.
- **Anonymous reports** are keyed to a server-generated anonymous identity
  + group, and rate-limited.
- **PUT** also requires idempotency.
- Proposed limits (money cap, quantity caps, TTL 7 days, rate limits) are
  defaults from the source docs, not approved market/legal decisions —
  see `docs/CONTRADICTIONS.md` C8.
