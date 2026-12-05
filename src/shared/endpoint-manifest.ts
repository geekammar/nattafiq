/**
 * Endpoint ownership manifest — derived ONLY from Technical Design §5
 * (Nattafiq_Technical_Design_API_Contracts_v1.0_AR.md) plus the Database
 * and Security designs. This is the single source of truth for
 * docs/API_CONTRACTS.md.
 *
 * B00 status: MANIFEST ONLY. No B01/B02 endpoint is implemented in B00
 * except GET /api/v1/healthz. Every other entry is NOT_IMPLEMENTED.
 *
 * B01 status (integration, 2026-11-29): all batch-B01 endpoints are
 * IMPLEMENTED (commerce core, trust/admin/analytics, share-intent).
 *
 * B02 status (integration, 2026-11-30): all batch-B02 endpoints are
 * IMPLEMENTED (confirmation/execution, payments/fulfillment, PWA
 * support endpoints are UI-only, notifications, push subscriptions,
 * invitation list, founder console). Web Push DELIVERY itself is
 * PENDING (no VAPID keys, no push sender wired — see
 * docs/b02-notifications-web-push.md); only the subscription-storage
 * and opt-in endpoints are implemented.
 *
 * B02 additive entries (integrator, 2026-11-30): the invitation list,
 * notification, push-subscription and founder-console endpoints are
 * NOT in Technical Design §5. They are added here as justified
 * contract additions following the C14 precedent, documented in
 * docs/CONTRADICTIONS.md C16. They were flipped to IMPLEMENTED at the
 * B02 integration (2026-11-30) once the workstream routes existed.
 *
 * B02 final closure (§4, 2026-12-05): the group-history and
 * my-history endpoints are additive B02 contract entries (not in
 * Technical Design §5) following the same C14/C16 precedent,
 * documented in docs/CONTRADICTIONS.md C19. They resolve the focused
 * security review's MEDIUM FAIL "no read path for historical
 * agreements" — read-only views over the existing immutable records
 * (offer_versions, confirmation_rounds, confirmations,
 * fulfillment_orders/items); no schema change was needed.
 *
 * Actors: O = group owner, M = participant (self), A = admin (MFA),
 * V = visitor, U = verified account.
 * Idempotency: "required" means an Idempotency-Key header is mandatory
 * (POST/PATCH on sensitive business commands); "n/a" for reads.
 */
export type EndpointActor = "O" | "M" | "A" | "V" | "U";
export type EndpointStatus = "IMPLEMENTED" | "NOT_IMPLEMENTED";
export type EndpointBatch = "B00" | "B01" | "B02";

export interface EndpointEntry {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Path after /api/v1. */
  path: string;
  actor: EndpointActor;
  purpose: string;
  idempotency: "required" | "n/a";
  ownerModule: string;
  batch: EndpointBatch;
  status: EndpointStatus;
}

export const ENDPOINT_MANIFEST: readonly EndpointEntry[] = [
  // --- B00: implemented -------------------------------------------------
  {
    method: "GET",
    path: "/healthz",
    actor: "V",
    purpose: "Service health: status, build SHA, DB readiness. No secrets.",
    idempotency: "n/a",
    ownerModule: "infra/db + app/api",
    batch: "B00",
    status: "IMPLEMENTED",
  },
  // --- B01: groups, offers, participation, invites ----------------------
  { method: "POST", path: "/groups", actor: "U", purpose: "Create a group in DRAFT (intent, visibility, payment/fulfillment policy, offer). Policy allowlist enforced.", idempotency: "required", ownerModule: "modules/groups", batch: "B01", status: "IMPLEMENTED" },
  { method: "GET", path: "/groups/public/:slug", actor: "V", purpose: "Public group DTO (published public groups, ACTIVE, any lifecycle except DRAFT; expired/cancelled show their status). No member names, contacts, or payment instructions.", idempotency: "n/a", ownerModule: "modules/groups", batch: "B01", status: "IMPLEMENTED" },
  { method: "GET", path: "/groups/:id", actor: "V", purpose: "Role-scoped group view (B02r member access): owner / approved member = authorized detail + role + own participation; pending = minimal status only; anyone else on a published public group = public projection; otherwise neutral 404.", idempotency: "n/a", ownerModule: "modules/groups", batch: "B01", status: "IMPLEMENTED" },
  { method: "GET", path: "/me/groups", actor: "U", purpose: "Owned/joined group summaries (cursor pagination).", idempotency: "n/a", ownerModule: "modules/groups", batch: "B01", status: "IMPLEMENTED" },
  { method: "GET", path: "/groups/:id/participants", actor: "O", purpose: "Owner roster (minimal fields, cursor pagination).", idempotency: "n/a", ownerModule: "modules/participation", batch: "B01", status: "IMPLEMENTED" },
  { method: "GET", path: "/me/participations/:id", actor: "M", purpose: "Own participation snapshot only. No other participants' data.", idempotency: "n/a", ownerModule: "modules/participation", batch: "B01", status: "IMPLEMENTED" },
  { method: "PATCH", path: "/groups/:id/draft", actor: "O", purpose: "Edit draft fields (expectedRevision). DRAFT only.", idempotency: "required", ownerModule: "modules/groups", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/groups/:id/publish", actor: "O", purpose: "Publish a draft (expectedRevision). Valid offer, policy, and future deadline required.", idempotency: "required", ownerModule: "modules/groups", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/groups/:id/offers", actor: "O", purpose: "Publish a new immutable offer version (expectedRevision). Invalidates the old round/acceptances. Before execution only.", idempotency: "required", ownerModule: "modules/offers", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/groups/:id/cancel", actor: "O", purpose: "Cancel a group before ORDERED (expectedRevision, reason). Closes the round and cancels reservations.", idempotency: "required", ownerModule: "modules/groups", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/groups/:id/invitations", actor: "O", purpose: "Create a private invitation (optional expiry). Token returned once, stored as a hash.", idempotency: "required", ownerModule: "modules/groups", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/invitations/redeem", actor: "U", purpose: "Redeem a private invitation token (quantity). Creates PENDING_APPROVAL — no access before owner approval.", idempotency: "required", ownerModule: "modules/groups", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/invitations/:id/revoke", actor: "O", purpose: "Revoke an invitation (blocks new requests; does not revoke approved membership).", idempotency: "required", ownerModule: "modules/groups", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/groups/:id/join", actor: "U", purpose: "Join a public group (quantity, offerVersionId, acceptedTerms, optional waitlistIfFull). Unknown offer => INTERESTED. Private groups join via redeem/approval only.", idempotency: "required", ownerModule: "modules/participation", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/participations/:id/approve", actor: "O", purpose: "Approve a pending private join (expectedRevision, capacity check).", idempotency: "required", ownerModule: "modules/participation", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/participations/:id/reject", actor: "O", purpose: "Reject a pending private join (reasonCode).", idempotency: "required", ownerModule: "modules/participation", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/groups/:id/members/:userId/revoke", actor: "O", purpose: "Revoke a member's membership (B02c §5, ADR-005): expectedRevision + reason required. Cancels a live participation; REFUSED while the member is part of an executed order or holds a live payment obligation / open dispute. Audited; member notified.", idempotency: "required", ownerModule: "modules/participation", batch: "B02", status: "IMPLEMENTED" },
  { method: "PATCH", path: "/participations/:id/quantity", actor: "M", purpose: "Explicit quantity amendment (ADR-004): current offerVersionId + amendmentConsent: true required. RESERVED keeps its acceptance at the amended quantity and server-recalculated total; INTERESTED/WAITLISTED never become reservations; COLLECTING only; a live final confirmation is invalidated. Idempotency required.", idempotency: "required", ownerModule: "modules/participation", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/participations/:id/accept-offer", actor: "M", purpose: "Accept the current FINAL offer (offerVersionId, acceptedTerms). Capacity re-checked.", idempotency: "required", ownerModule: "modules/participation", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/participations/:id/withdraw", actor: "M", purpose: "Withdraw own participation before execution.", idempotency: "required", ownerModule: "modules/participation", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/participations/:id/promote", actor: "O", purpose: "Promote a waitlisted participation FIFO (expectedRevision). Whole quantity only; reserve under lock. The participant must confirm itself.", idempotency: "required", ownerModule: "modules/participation", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/groups/:id/reports", actor: "V", purpose: "Submit an abuse report (reasonCode, details?). Public or authorized private. Anonymous submissions are rate-limited; suspended public groups stay reportable via a neutral entry.", idempotency: "required", ownerModule: "modules/trust", batch: "B01", status: "IMPLEMENTED" },
  // --- B01 (C13): admin trust endpoints — the B01 reviewer mission assigns
  // the report queue, suspension, and user suspension to B01, overriding
  // the original B02 batch label from Technical Design §5.
  { method: "GET", path: "/admin/reports", actor: "A", purpose: "Admin abuse-report queue (cursor, state). Minimal fields; no PII export.", idempotency: "n/a", ownerModule: "modules/trust", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/admin/reports/:id/review", actor: "A", purpose: "Review a report (resolution, reason). Audited; MFA + recent re-verification required.", idempotency: "required", ownerModule: "modules/trust", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/admin/groups/:id/suspend", actor: "A", purpose: "Suspend a group (reason). Group lock; recent MFA required. Suspended groups block commercial writes but preserve historical agreement access and receipt/reporting.", idempotency: "required", ownerModule: "modules/trust", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/admin/groups/:id/resume", actor: "A", purpose: "Resume a suspended group (reason). Does not extend deadlines.", idempotency: "required", ownerModule: "modules/trust", batch: "B01", status: "IMPLEMENTED" },
  { method: "POST", path: "/admin/users/:id/suspend", actor: "A", purpose: "Suspend a user (reason). Revokes sessions; local deny on every sensitive request.", idempotency: "required", ownerModule: "modules/identity", batch: "B01", status: "IMPLEMENTED" },
  // --- B01 (C14): additive analytics endpoint, not in Technical Design §5.
  { method: "POST", path: "/groups/:id/share-intent", actor: "V", purpose: "Record a share-intent event (channel). Analytics only — intent, not proof of delivery. No business state changes.", idempotency: "n/a", ownerModule: "modules/analytics", batch: "B01", status: "IMPLEMENTED" },
  // --- B02 closure §8 (C21): additive analytics endpoint, not in
  // Technical Design §5. Frictionless-auth funnel (group_viewed,
  // join_intent, auth_started, auth_completed). Analytics only; the
  // reservation step reuses the existing server-side
  // `reservation_created` product event from the join transaction.
  { method: "POST", path: "/groups/:id/funnel-event", actor: "V", purpose: "Record one frictionless-auth funnel event (group_viewed | join_intent | auth_started | auth_completed). Analytics only — privacy-preserving (event name + group id; pseudonymous actor), deduplicated per event + group + actor + UTC day. No business state changes.", idempotency: "n/a", ownerModule: "modules/analytics", batch: "B02", status: "IMPLEMENTED" },
  // --- B02: confirmation, execution, payment, fulfillment ----------------
  { method: "POST", path: "/groups/:id/confirmation-rounds", actor: "O", purpose: "Open a confirmation round (expectedRevision, offerVersionId, deadline). FINAL offer, minimum, current terms, supplier acceptance source. Freezes terms.", idempotency: "required", ownerModule: "modules/commitment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/participations/:id/confirm", actor: "M", purpose: "Confirm in the current round (roundId, offerVersionId, quantity, acceptedTerms, optional acknowledgeExternalRisk). Exact current snapshot; server returns the computed total.", idempotency: "required", ownerModule: "modules/commitment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/groups/:id/reopen", actor: "O", purpose: "Reopen collection (expectedRevision, optional collectionDeadline). Invalidates the round; announced deadline must be valid.", idempotency: "required", ownerModule: "modules/commitment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/groups/:id/execute", actor: "O", purpose: "Record the external order once (expectedRevision, roundId, offerVersionId, optional externalReference). Valid confirmed roster >= min. No automatic purchase call.", idempotency: "required", ownerModule: "modules/fulfillment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/orders/:id/start-fulfillment", actor: "O", purpose: "Record start of delivery (ORDERED → FULFILLING).", idempotency: "required", ownerModule: "modules/fulfillment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/items/:id/report-delivery", actor: "O", purpose: "Report delivery of an item. A report is not proof of receipt.", idempotency: "required", ownerModule: "modules/fulfillment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/items/:id/receive", actor: "M", purpose: "Confirm own receipt after ORDERED. Allowed even while the group is suspended.", idempotency: "required", ownerModule: "modules/fulfillment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/items/:id/report-issue", actor: "M", purpose: "Report an issue on own item (issueCode, details?).", idempotency: "required", ownerModule: "modules/fulfillment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/items/:id/resolve-issue", actor: "M", purpose: "Record own item outcome (RECEIVED / FAILED, reason?). No forced receipt.", idempotency: "required", ownerModule: "modules/fulfillment", batch: "B02", status: "IMPLEMENTED" },
  { method: "PUT", path: "/groups/:id/payment-instructions", actor: "O", purpose: "Set private external payment instructions (expectedRevision, method, recipient, instructions). Versioned + encrypted; before confirmation; any change requires a new offer version.", idempotency: "required", ownerModule: "modules/payment", batch: "B02", status: "IMPLEMENTED" },
  { method: "GET", path: "/participations/:id/payment-instructions", actor: "M", purpose: "Decrypted authorized payment instructions DTO. Private external only, ORDERED selected members, no-store.", idempotency: "n/a", ownerModule: "modules/payment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/participations/:id/payment-reports", actor: "M", purpose: "Report an external payment (amountMinor, kind, optional referenceNote). After the order is recorded; amount is bounded; not bank verification.", idempotency: "required", ownerModule: "modules/payment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/payment-reports/:id/acknowledge", actor: "O", purpose: "Organizer acknowledges a payment report. Acknowledgment is not supplier/bank verification.", idempotency: "required", ownerModule: "modules/payment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/payment-reports/:id/dispute", actor: "M", purpose: "Dispute a payment report (reasonCode). Disputed state, audited. (Owner may also dispute per Technical Design §5.)", idempotency: "required", ownerModule: "modules/payment", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/payment-reports/:id/resolve", actor: "O", purpose: "Resolve a disputed report (ACKNOWLEDGED / VOIDED) with a reason. No funds movement.", idempotency: "required", ownerModule: "modules/payment", batch: "B02", status: "IMPLEMENTED" },
  // --- B02 (C15/C16): additive contract additions, not in Technical
  // Design §5. Invitation list (metadata only — NEVER tokens);
  // notification centre + Web Push subscriptions; founder console.
  // All implemented at the B02 integration (2026-11-30) once the workstream routes existed.
  { method: "GET", path: "/groups/:id/invitations", actor: "O", purpose: "List a group's invitations (metadata only: id, expires_at, revoked_at, created_at). NEVER the token.", idempotency: "n/a", ownerModule: "modules/groups", batch: "B02", status: "IMPLEMENTED" },
  { method: "GET", path: "/notifications", actor: "U", purpose: "List own notifications (cursor, read/unread). User-scoped only.", idempotency: "n/a", ownerModule: "modules/notifications", batch: "B02", status: "IMPLEMENTED" },
  { method: "GET", path: "/notifications/:id", actor: "U", purpose: "Get one own notification. User-scoped only.", idempotency: "n/a", ownerModule: "modules/notifications", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/notifications/:id/read", actor: "U", purpose: "Mark one own notification read.", idempotency: "required", ownerModule: "modules/notifications", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/notifications/read-all", actor: "U", purpose: "Mark all own notifications read.", idempotency: "required", ownerModule: "modules/notifications", batch: "B02", status: "IMPLEMENTED" },
  { method: "POST", path: "/push-subscriptions", actor: "U", purpose: "Create an opt-in Web Push (VAPID) subscription for the signed-in user. Explicit consent; no prompt on page load.", idempotency: "required", ownerModule: "modules/notifications", batch: "B02", status: "IMPLEMENTED" },
  { method: "DELETE", path: "/push-subscriptions/:id", actor: "U", purpose: "Revoke own Web Push subscription (revoked_at, never a hard delete).", idempotency: "required", ownerModule: "modules/notifications", batch: "B02", status: "IMPLEMENTED" },
  { method: "GET", path: "/admin/console", actor: "A", purpose: "Founder console summary: published groups, reservations, final confirmations, executed orders, completed purchases, groups requiring attention, open reports, overdue fulfillment, cohort conversion. MFA + recent re-verification required.", idempotency: "n/a", ownerModule: "modules/analytics", batch: "B02", status: "IMPLEMENTED" },
  // --- B02 final closure (§4): historical agreement access. Read-only
  // views over the existing immutable records; no schema change.
  // Group history is role-scoped like GET /groups/:id (owner = full
  // + per-participant records; approved member = own confirmations
  // only; anyone on a published public group = aggregate history;
  // otherwise neutral 404). My-history is the caller's own records
  // only, across groups.
  { method: "GET", path: "/groups/:id/history", actor: "V", purpose: "Group agreement history: all immutable offer versions, all confirmation rounds, executed order snapshot, caller's own confirmations; owner additionally gets per-participant agreement records. No payment instructions, private contact, or invitation tokens; order externalReference is owner-only.", idempotency: "n/a", ownerModule: "modules/history", batch: "B02", status: "IMPLEMENTED" },
  { method: "GET", path: "/me/history", actor: "U", purpose: "Own agreement history across groups (cursor): own confirmations per group, own fulfillment item (final agreed quantity/total, delivery/receipt outcome), group-level executed order snapshot. Only the caller's own rows, ever.", idempotency: "n/a", ownerModule: "modules/history", batch: "B02", status: "IMPLEMENTED" },
] as const;

export const ENDPOINT_COUNT = ENDPOINT_MANIFEST.length;
