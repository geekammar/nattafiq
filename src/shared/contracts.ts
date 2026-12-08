/**
 * Zod request/response contracts — strict (unknown keys rejected).
 * Source: Technical Design §4/§5, Database Design §6.
 * Money on the wire is a decimal string of integer minor units (EGP).
 * These schemas are the B00 contract layer; the B01/B02 route handlers
 * that use them are NOT IMPLEMENTED yet.
 */
import { z } from "zod";

export const uuidSchema = z.string().uuid();
export const isoDateSchema = z.string().datetime({ offset: true });
/** Non-negative integer minor units, as a decimal string. */
export const moneyMinorSchema = z
  .string()
  .regex(/^\d+$/, "money must be a non-negative integer decimal string")
  .refine(
    (v) => /^\d+$/.test(v) && BigInt(v) <= 10_000_000_000n,
    "money exceeds the per-operation cap",
  );

const plainText = (max: number) =>
  z.string().max(max).refine((v) => !/[<>]/.test(v), "HTML/markup is not allowed");

export const offerPayloadSchema = z
  .object({
    title: plainText(120).refine((v) => v.trim().length >= 1, "title is required"),
    description: plainText(2000).optional(),
    unitLabel: plainText(40),
    pricingKind: z.enum(["FINAL", "ESTIMATE", "UNKNOWN"]),
    currency: z.literal("EGP"),
    unitPriceMinor: moneyMinorSchema.optional(),
    referencePriceMinor: moneyMinorSchema.optional(),
    extraPerUnitMinor: moneyMinorSchema.default("0"),
    extraPerParticipantMinor: moneyMinorSchema.default("0"),
    supplierName: plainText(200).optional(),
    supplierReferenceUrl: z.string().url().optional(),
    supplierAcceptanceSource: plainText(500).optional(),
    supplierAcceptanceAt: isoDateSchema.optional(),
    deliveryTerms: plainText(1000).optional(),
    cancellationTerms: plainText(1000).optional(),
  })
  .strict()
  .refine(
    (o) => o.pricingKind !== "FINAL" || o.unitPriceMinor !== undefined,
    { message: "unitPriceMinor is required for a FINAL offer", path: ["unitPriceMinor"] },
  );

/** Supplier reference input. The private contact is stored ENCRYPTED
 *  (src/infra/crypto/contacts.ts) — it is never part of the public
 *  offer payload and never appears in a public DTO. When provided, its
 *  name is authoritative and is copied into the offer's supplierName. */
export const supplierReferenceInputSchema = z
  .object({
    name: plainText(200).refine((v) => v.trim().length >= 1, "supplier name is required"),
    publicReferenceUrl: z.string().url().optional(),
    /** Private supplier contact (phone/WhatsApp). Encrypted at rest;
     *  refused entirely when no contact key is configured. */
    privateContact: plainText(500).optional(),
  })
  .strict();

export const createGroupSchema = z
  .object({
    intent: z.enum(["KNOWN_OFFER", "SEEK_OFFER"]),
    visibility: z.enum(["PRIVATE", "PUBLIC_LINK"]),
    paymentPolicy: z.enum(["EXTERNAL_ORGANIZER", "COD", "DEPOSIT_COD", "PROTECTED"]),
    fulfillmentPolicy: z.enum(["ORGANIZER", "SUPPLIER", "MANAGED"]),
    productKind: z.enum(["PHYSICAL", "PERMITTED_DIGITAL", "OTHER"]),
    minUnits: z.number().int().positive().max(10_000),
    maxUnits: z.number().int().positive().max(10_000).optional(),
    collectionDeadline: isoDateSchema,
    offer: offerPayloadSchema,
    /** Optional supplier reference row (created with the group). */
    supplierReference: supplierReferenceInputSchema.optional(),
    /** Optional organizer private contact for this group. Encrypted at
     *  rest on the organizer's user row; refused when no contact key
     *  is configured. */
    contactPrivate: plainText(500).optional(),
  })
  .strict()
  .refine((g) => g.maxUnits === undefined || g.maxUnits >= g.minUnits, {
    message: "maxUnits must be >= minUnits",
    path: ["maxUnits"],
  });

export const joinGroupSchema = z
  .object({
    quantity: z.number().int().positive().max(1000),
    offerVersionId: uuidSchema,
    acceptedTerms: z.literal(true),
    waitlistIfFull: z.boolean().optional(),
    /** Optional participant private contact (phone/WhatsApp) for the
     *  organizer to coordinate. Encrypted at rest on the participant's
     *  user row; refused when no contact key is configured. */
    contactPrivate: plainText(500).optional(),
  })
  .strict();

/* ------------------------------------------------- B01 command schemas */

/** Owner commands that change the agreement carry expectedRevision
 *  (optimistic concurrency on groups.revision). */
export const expectedRevisionSchema = z.number().int().nonnegative();

/** Draft edit (DRAFT only). Every field is optional except
 *  expectedRevision, but at least one field must change. An `offer`
 *  field publishes a NEW offer version — offer versions are immutable,
 *  even in draft (see the 0003 trigger); old draft versions are never
 *  visible because the group is unpublished. */
export const draftPatchSchema = z
  .object({
    expectedRevision: expectedRevisionSchema,
    intent: z.enum(["KNOWN_OFFER", "SEEK_OFFER"]).optional(),
    visibility: z.enum(["PRIVATE", "PUBLIC_LINK"]).optional(),
    paymentPolicy: z.enum(["EXTERNAL_ORGANIZER", "COD", "DEPOSIT_COD", "PROTECTED"]).optional(),
    fulfillmentPolicy: z.enum(["ORGANIZER", "SUPPLIER", "MANAGED"]).optional(),
    productKind: z.enum(["PHYSICAL", "PERMITTED_DIGITAL", "OTHER"]).optional(),
    minUnits: z.number().int().positive().max(10_000).optional(),
    maxUnits: z.number().int().positive().max(10_000).optional(),
    collectionDeadline: isoDateSchema.optional(),
    confirmationDeadline: isoDateSchema.optional(),
    fulfillmentDueAt: isoDateSchema.optional(),
    offer: offerPayloadSchema.optional(),
    supplierReference: supplierReferenceInputSchema.optional(),
    contactPrivate: plainText(500).optional(),
  })
  .strict()
  .refine(
    (b) =>
      b.intent !== undefined ||
      b.visibility !== undefined ||
      b.paymentPolicy !== undefined ||
      b.fulfillmentPolicy !== undefined ||
      b.productKind !== undefined ||
      b.minUnits !== undefined ||
      b.maxUnits !== undefined ||
      b.collectionDeadline !== undefined ||
      b.confirmationDeadline !== undefined ||
      b.fulfillmentDueAt !== undefined ||
      b.offer !== undefined ||
      b.supplierReference !== undefined ||
      b.contactPrivate !== undefined,
    { message: "at least one draft field must change" },
  )
  .refine(
    (b) =>
      b.maxUnits === undefined ||
      b.minUnits === undefined ||
      b.maxUnits >= b.minUnits,
    { message: "maxUnits must be >= minUnits", path: ["maxUnits"] },
  );

export const publishGroupSchema = z
  .object({ expectedRevision: expectedRevisionSchema })
  .strict();

/** Publish a new immutable offer version. Invalidates the old
 *  round/acceptances (B02 rounds do not exist yet in B01 — the
 *  acceptances reset is: RESERVED/CONFIRMED participants on the old
 *  version return to INTERESTED and must re-accept). Before execution
 *  only. */
export const newOfferSchema = z
  .object({
    expectedRevision: expectedRevisionSchema,
    offer: offerPayloadSchema,
    supplierReference: supplierReferenceInputSchema.optional(),
  })
  .strict();

export const cancelGroupSchema = z
  .object({
    expectedRevision: expectedRevisionSchema,
    reason: plainText(500),
  })
  .strict();

export const createInvitationSchema = z
  .object({ expiresAt: isoDateSchema.optional() })
  .strict();

/**
 * Invitation tokens are 32 random bytes, base64url (43 chars). The
 * schema requires EXACTLY that shape — 43 chars, base64url alphabet
 * only — so a token copied incompletely (truncated to 32–42 chars,
 * which the old min(32) rule let through) or mistyped fails the
 * schema with a distinct VALIDATION error ("copy the full link")
 * instead of collapsing into the neutral NOT_FOUND the hash lookup
 * returns for well-formed but unknown tokens. A well-formed 43-char
 * token is still decided by the hash lookup alone, so the server
 * never reveals whether such a token exists, expired, or was revoked.
 */
export const redeemInvitationSchema = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    quantity: z.number().int().positive().max(1000),
    contactPrivate: plainText(500).optional(),
  })
  .strict();

export const approveParticipationSchema = z
  .object({ expectedRevision: expectedRevisionSchema })
  .strict();

export const rejectParticipationSchema = z
  .object({
    reasonCode: z.enum(["CAPACITY_FULL", "NOT_ELIGIBLE", "OTHER"]),
  })
  .strict();

/**
 * Membership revocation (B02c §5, ADR-005) — the explicit, authorized
 * membership management operation. Owner-only; the reason is required
 * and is stored in the audit trail (never a silent removal). The
 * service additionally enforces the post-execution guard: a member
 * who is part of an executed order, holds a live payment obligation
 * or an open dispute, or has an open abuse report on the group cannot
 * be revoked — the revoke is refused (CONFLICT), never silently
 * applied. Revoking an active (non-executed) member cancels their
 * live participation; their rows and audit history are never deleted.
 */
export const revokeMembershipSchema = z
  .object({
    expectedRevision: expectedRevisionSchema,
    reason: plainText(500).refine((v) => v.trim().length >= 1, "reason is required"),
  })
  .strict();

/** Result of a membership revocation: the membership state after the
 *  operation plus the participation state it left behind (null when
 *  the member held no live participation). */
export const membershipDtoSchema = z
  .object({
    groupId: uuidSchema,
    userId: uuidSchema,
    status: z.enum(["PENDING", "APPROVED", "REVOKED"]),
    revokedAt: isoDateSchema.nullable(),
    participationState: z.string().nullable(),
  })
  .strict();

/**
 * Quantity amendment (B02 integrated repair, ADR-004) — SUPERSEDES the
 * old B01 "quantity change clears acceptance" rule.
 *
 * A quantity change is a single explicit amendment step: the
 * participant accepts the amended quantity AND the server-recalculated
 * total on the CURRENT offer version. The server requires both:
 *  - `offerVersionId` must equal the group's current offer version
 *    (a changed offer is STALE_OFFER, never silently accepted), and
 *  - `amendmentConsent: true` — explicit consent to the amended
 *    quantity and total. Without it the amendment is refused.
 * With consent, a RESERVED participation keeps its acceptance on the
 * current offer at the new quantity, and its units keep counting in
 * group progress. INTERESTED / WAITLISTED quantities never become
 * reservations implicitly; an unaccepted offer is never restored
 * without this consent.
 */
export const quantityPatchSchema = z
  .object({
    quantity: z.number().int().positive().max(1000),
    offerVersionId: uuidSchema,
    amendmentConsent: z.literal(true),
  })
  .strict();

export const acceptOfferSchema = z
  .object({
    offerVersionId: uuidSchema,
    acceptedTerms: z.literal(true),
  })
  .strict();

export const promoteParticipationSchema = z
  .object({ expectedRevision: expectedRevisionSchema })
  .strict();

/** Share intent (analytics only — C14). */
export const shareIntentSchema = z
  .object({
    channel: z.enum(["WHATSAPP", "TELEGRAM", "COPY", "SYSTEM_SHARE", "OTHER"]),
  })
  .strict();

/**
 * Frictionless-auth funnel events (analytics only — B02 closure §8,
 * C21). Privacy-preserving by construction: the event name + group id
 * only. No quantity, no identity, no token, no personal data — the
 * actor is stored pseudonymously server-side (sha256 of the internal
 * user id, or null for guests). "reservation_completed" is NOT in this
 * enum: it is the existing server-side `reservation_created` product
 * event emitted in the join transaction (plus `interest_created` for
 * unknown-price interest), so the funnel's last step needs no client
 * call and no new endpoint.
 */
export const FUNNEL_EVENT_NAMES = ["group_viewed", "join_intent", "auth_started", "auth_completed"] as const;
export type FunnelEventName = (typeof FUNNEL_EVENT_NAMES)[number];

export const funnelEventSchema = z
  .object({
    event: z.enum(FUNNEL_EVENT_NAMES),
  })
  .strict();

/* ------------------------------------------------- B01 admin schemas */

export const adminReviewReportSchema = z
  .object({
    resolution: z.enum(["RESOLVED", "DISMISSED"]),
    reason: plainText(500),
  })
  .strict();

export const adminSuspendGroupSchema = z
  .object({ reason: plainText(500) })
  .strict();

export const adminResumeGroupSchema = z
  .object({ reason: plainText(500) })
  .strict();

export const adminSuspendUserSchema = z
  .object({ reason: plainText(500) })
  .strict();

export const confirmParticipationSchema = z
  .object({
    roundId: uuidSchema,
    offerVersionId: uuidSchema,
    quantity: z.number().int().positive().max(1000),
    acceptedTerms: z.literal(true),
    acknowledgeExternalRisk: z.boolean().optional(),
  })
  .strict();

export const executeGroupSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    roundId: uuidSchema,
    offerVersionId: uuidSchema,
    externalReference: plainText(200).optional(),
  })
  .strict();

export const reportAbuseSchema = z
  .object({
    reasonCode: z.enum([
      "UNALLOWED_PAYMENT_REQUEST",
      "FAKE_OFFER",
      "TERMS_CHANGED",
      "NOT_DELIVERED",
      "PROHIBITED_CONTENT",
      "SPAM",
      "OTHER",
    ]),
    details: plainText(1000).optional(),
  })
  .strict();

export const paymentInstructionsSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    method: z.enum(["BANK_TRANSFER", "WALLET_TRANSFER", "CASH_HANDOVER"]),
    recipient: plainText(200),
    instructions: plainText(1000),
  })
  .strict();

/* ------------------------------------------------- B02 command schemas */

/** Open a confirmation round (Technical Design §5): expectedRevision,
 *  offerVersionId, deadline. FINAL offer, minimum, current terms,
 *  supplier acceptance source. Freezes terms. */
export const openConfirmationRoundSchema = z
  .object({
    expectedRevision: expectedRevisionSchema,
    offerVersionId: uuidSchema,
    deadline: isoDateSchema,
  })
  .strict();

/** Reopen collection (Technical Design §5): expectedRevision, optional
 *  collectionDeadline. Invalidates the round; the announced deadline
 *  must be valid (checked server-side against the clock). */
export const reopenGroupSchema = z
  .object({
    expectedRevision: expectedRevisionSchema,
    collectionDeadline: isoDateSchema.optional(),
  })
  .strict();

/* --------------------------------------- B02 confirmation DTOs (workstream A) */

/** One confirmation round, as the organizer (and the confirming
 *  participant, for the open round only) sees it. */
export const confirmationRoundDtoSchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    offerVersionId: uuidSchema,
    status: z.enum(["OPEN", "SUPERSEDED", "EXPIRED", "EXECUTED", "CANCELLED"]),
    deadline: isoDateSchema,
    closedAt: isoDateSchema.nullable(),
    createdAt: isoDateSchema,
  })
  .strict();

/** One confirmation: the server-computed total is authoritative. */
export const confirmationDtoSchema = z
  .object({
    id: uuidSchema,
    participationId: uuidSchema,
    groupId: uuidSchema,
    roundId: uuidSchema,
    offerVersionId: uuidSchema,
    quantity: z.number().int(),
    totalMinor: moneyMinorSchema,
    currency: z.literal("EGP"),
    state: z.enum(["CONFIRMED", "INVALIDATED"]),
    confirmedAt: isoDateSchema,
  })
  .strict();

/** The recorded external order (execute). No automatic purchase call
 *  is ever made — this row only records that the organizer placed the
 *  order externally. */
export const executionOrderDtoSchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    offerVersionId: uuidSchema,
    roundId: uuidSchema,
    externalReference: z.string().nullable(),
    quantityTotal: z.number().int(),
    totalMinor: moneyMinorSchema,
    currency: z.literal("EGP"),
    itemCount: z.number().int(),
    executedAt: isoDateSchema,
  })
  .strict();

/** Confirmation status for one group: the open round (if any) plus the
 *  confirmed-vs-reserved split. Served to the organizer dashboard and
 *  to a participant for their own confirmation step. */
export const confirmationStatusDtoSchema = z
  .object({
    groupId: uuidSchema,
    lifecycle: z.string(),
    round: confirmationRoundDtoSchema.nullable(),
    confirmedUnits: z.number().int(),
    confirmedParticipants: z.number().int(),
    reservedUnits: z.number().int(),
    minUnits: z.number().int(),
  })
  .strict();

/** Start fulfillment: empty body (Technical Design §5: {}).
 *  ORDERED → FULFILLING. */
export const startFulfillmentSchema = z.object({}).strict();

/** Report delivery of an item: empty body (Technical Design §5: {}).
 *  A report is not proof of receipt. */
export const reportDeliverySchema = z.object({}).strict();

/** Confirm own receipt: empty body (Technical Design §5: {}). Allowed
 *  even while the group is suspended. */
export const receiveItemSchema = z.object({}).strict();

/** Report an issue on own item (Technical Design §5: issueCode,
 *  details?). No issue-code enum exists in the source docs and
 *  fulfillment_items.issue_code is free text, so issueCode is plain
 *  text (max 200, no HTML) — not an invented enum. */
export const reportIssueSchema = z
  .object({
    issueCode: plainText(200).refine((v) => v.trim().length >= 1, "issueCode is required"),
    details: plainText(1000).optional(),
  })
  .strict();

/** Record own item outcome (Technical Design §5: outcome
 *  RECEIVED/FAILED, reason?). No forced receipt. */
export const resolveIssueSchema = z
  .object({
    outcome: z.enum(["RECEIVED", "FAILED"]),
    reason: plainText(500).optional(),
  })
  .strict();

/** Report an external payment (Technical Design §5: amountMinor, kind,
 *  referenceNote?). Amount is bounded by moneyMinorSchema; kind is the
 *  payment_report_kind enum. Not bank verification. */
export const createPaymentReportSchema = z
  .object({
    amountMinor: moneyMinorSchema,
    kind: z.enum(["PAYMENT_REPORTED", "REFUND_REPORTED"]),
    referenceNote: plainText(500).optional(),
  })
  .strict();

/** Organizer acknowledges a payment report: empty body (Technical
 *  Design §5: {}). Acknowledgment is not supplier/bank verification. */
export const acknowledgePaymentReportSchema = z.object({}).strict();

/** Dispute a payment report (Technical Design §5: reasonCode). No
 *  dispute reason-code enum exists in the source docs, so reasonCode
 *  is plain text (max 200, no HTML) — not an invented enum. Actor:
 *  participant only per the manifest; see docs/CONTRADICTIONS.md C15. */
export const disputePaymentReportSchema = z
  .object({
    reasonCode: plainText(200).refine((v) => v.trim().length >= 1, "reasonCode is required"),
  })
  .strict();

/** Resolve a disputed report (Technical Design §5 text: resolution
 *  ACKNOWLEDGED/VOIDED requires a reason, appropriate role, and no
 *  funds movement). */
export const resolvePaymentReportSchema = z
  .object({
    outcome: z.enum(["ACKNOWLEDGED", "VOIDED"]),
    reason: plainText(500),
  })
  .strict();

/* ------------------------------------------- B02 notification contracts */

/** Cursor-pagination query shared by the B02 list endpoints
 *  (notifications, invitation list). Limit follows Technical Design §4:
 *  default 20, max 50 (enforced by src/shared/pagination.ts). */
export const cursorListQuerySchema = z
  .object({
    cursor: z.string().max(500).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

/** One notification as its owner sees it. Title/body/deepLink are
 *  safe-only: never sensitive data, never PII beyond what the
 *  recipient already sees. */
export const notificationDtoSchema = z
  .object({
    id: uuidSchema,
    eventType: z.string(),
    groupId: uuidSchema.nullable(),
    participationId: uuidSchema.nullable(),
    title: z.string(),
    body: z.string(),
    deepLink: z.string().nullable(),
    readAt: isoDateSchema.nullable(),
    createdAt: isoDateSchema,
  })
  .strict();

/** Mark one notification read: empty body. */
export const markNotificationReadSchema = z.object({}).strict();

/** Web Push subscription (VAPID). The endpoint is the push-service URL;
 *  p256dh/auth are base64url key material. No sensitive data is ever
 *  stored here — only the keys needed to address the subscription. */
export const createPushSubscriptionSchema = z
  .object({
    endpoint: z.string().url().max(2000),
    p256dh: z
      .string()
      .min(10)
      .max(500)
      .regex(/^[A-Za-z0-9_-]+={0,2}$/, "p256dh must be base64url"),
    auth: z
      .string()
      .min(10)
      .max(500)
      .regex(/^[A-Za-z0-9_-]+={0,2}$/, "auth must be base64url"),
  })
  .strict();

/* ----------------------------------------- B02 invitation-list contract */

/** One invitation row as the organizer list returns it — metadata ONLY.
 *  The token is never revealed (stored as a SHA-256 hash, returned once
 *  at creation). */
export const invitationListItemDtoSchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    expiresAt: isoDateSchema,
    revokedAt: isoDateSchema.nullable(),
    createdAt: isoDateSchema,
  })
  .strict();

/* ----------------------------------------- B02 founder-console contracts */

/** One cohort row of the founder-console conversion metrics. `cohort`
 *  is a YYYY-MM creation-cohort label. Counts only — no PII, no
 *  per-user data. */
export const founderConsoleCohortMetricSchema = z
  .object({
    cohort: z.string(),
    groupsPublished: z.number().int(),
    reservations: z.number().int(),
    confirmations: z.number().int(),
    ordersExecuted: z.number().int(),
    groupsCompleted: z.number().int(),
  })
  .strict();

/** Founder console summary (B02): published groups, reservations, final
 *  confirmations, executed orders, completed purchases, groups requiring
 *  attention, open reports, overdue fulfillment, and cohort-based
 *  conversion metrics. Counts only — no PII. */
export const founderConsoleSummaryDtoSchema = z
  .object({
    publishedGroups: z.number().int(),
    reservations: z.number().int(),
    finalConfirmations: z.number().int(),
    executedOrders: z.number().int(),
    completedPurchases: z.number().int(),
    groupsRequiringAttention: z.number().int(),
    openReports: z.number().int(),
    overdueFulfillment: z.number().int(),
    conversionByCohort: z.array(founderConsoleCohortMetricSchema),
  })
  .strict();

/** Response DTOs (role-scoped; public DTOs never carry secrets or contacts). */
export const publicGroupDtoSchema = z
  .object({
    /** Public-safe identifiers the join form needs: the group id is the
     *  POST /groups/:id/join path param and currentOfferVersionId is the
     *  stale-offer check. Both are already public (the slug resolves to
     *  them); the server enforces every rule on join. */
    id: uuidSchema,
    currentOfferVersionId: uuidSchema.nullable(),
    slug: z.string(),
    title: z.string(),
    description: z.string().optional(),
    pricingKind: z.enum(["FINAL", "ESTIMATE", "UNKNOWN"]),
    unitPriceMinor: moneyMinorSchema.nullable(),
    extraPerUnitMinor: moneyMinorSchema,
    extraPerParticipantMinor: moneyMinorSchema,
    /** Reference (single-buyer) unit price, when the organizer gave one.
     *  Savings are shown ONLY when this is a valid price above the group
     *  price — never a fabricated discount. */
    referencePriceMinor: moneyMinorSchema.nullable(),
    currency: z.literal("EGP"),
    minUnits: z.number().int(),
    maxUnits: z.number().int().nullable(),
    reservedUnits: z.number().int(),
    /** Distinct participants holding a reservation (units ≠ people). */
    participantCount: z.number().int(),
    lifecycle: z.string(),
    collectionDeadline: isoDateSchema,
    paymentPolicy: z.string(),
    fulfillmentPolicy: z.string(),
    supplierAcceptanceSource: z.string().optional(),
    /** Commercial terms of the current offer, verbatim from the
     *  organizer — public-safe (they are part of the offer every
     *  guest must see before joining). Guests see them in the join
     *  card BEFORE login; the signed-in form confirms against the
     *  same text. Null when the organizer set none — never invented. */
    deliveryTerms: z.string().nullable(),
    cancellationTerms: z.string().nullable(),
  })
  .strict();

export const joinResponseSchema = z
  .object({
    participationId: uuidSchema,
    state: z.string(),
    quantity: z.number().int(),
    totalMinor: moneyMinorSchema.nullable(),
    currency: z.literal("EGP"),
    paymentRequiredNow: z.literal(false),
  })
  .strict();

export const healthResponseSchema = z
  .object({
    status: z.enum(["ok", "degraded"]),
    buildSha: z.string(),
    db: z.enum(["connected", "not_configured", "unavailable"]),
    time: z.string(),
  })
  .strict();

/* ------------------------------------------------- B01 response DTOs */

/** One offer version as the API returns it (public-safe fields only —
 *  no private contact, no payment instructions, no secrets). */
export const offerDtoSchema = z
  .object({
    id: uuidSchema,
    versionNo: z.number().int(),
    title: z.string(),
    description: z.string().nullable(),
    unitLabel: z.string(),
    pricingKind: z.enum(["FINAL", "ESTIMATE", "UNKNOWN"]),
    currency: z.literal("EGP"),
    unitPriceMinor: moneyMinorSchema.nullable(),
    referencePriceMinor: moneyMinorSchema.nullable(),
    extraPerUnitMinor: moneyMinorSchema,
    extraPerParticipantMinor: moneyMinorSchema,
    supplierName: z.string().nullable(),
    supplierReferenceUrl: z.string().nullable(),
    supplierAcceptanceSource: z.string().nullable(),
    supplierAcceptanceAt: isoDateSchema.nullable(),
    deliveryTerms: z.string().nullable(),
    cancellationTerms: z.string().nullable(),
    createdAt: isoDateSchema,
  })
  .strict();

/** Authorized group detail (owner / approved member). Pending applicants
 *  get only their own status — the service returns a different, minimal
 *  shape for them (see participation status below); this DTO is never
 *  served to a pending applicant. */
export const groupDetailDtoSchema = z
  .object({
    id: uuidSchema,
    slug: z.string(),
    ownerId: uuidSchema,
    intent: z.enum(["KNOWN_OFFER", "SEEK_OFFER"]),
    visibility: z.enum(["PRIVATE", "PUBLIC_LINK"]),
    paymentPolicy: z.string(),
    fulfillmentPolicy: z.string(),
    productKind: z.string(),
    lifecycle: z.string(),
    moderation: z.string(),
    minUnits: z.number().int(),
    maxUnits: z.number().int().nullable(),
    reservedUnits: z.number().int(),
    participantCount: z.number().int(),
    currentOfferVersionId: uuidSchema.nullable(),
    currentOffer: offerDtoSchema.nullable(),
    collectionDeadline: isoDateSchema,
    confirmationDeadline: isoDateSchema.nullable(),
    fulfillmentDueAt: isoDateSchema.nullable(),
    revision: z.number().int(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  })
  .strict();

/** One row of GET /me/groups. */
export const myGroupSummarySchema = z
  .object({
    id: uuidSchema,
    slug: z.string(),
    title: z.string(),
    role: z.enum(["OWNER", "PARTICIPANT"]),
    lifecycle: z.string(),
    moderation: z.string(),
    reservedUnits: z.number().int(),
    minUnits: z.number().int(),
    collectionDeadline: isoDateSchema,
    myParticipationState: z.string().nullable(),
    updatedAt: isoDateSchema,
  })
  .strict();

/** One participation, as its owner (the participant) sees it. */
export const participationDtoSchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    groupSlug: z.string(),
    groupTitle: z.string(),
    state: z.string(),
    quantity: z.number().int(),
    totalMinor: moneyMinorSchema.nullable(),
    currency: z.literal("EGP"),
    acceptedOfferVersionId: uuidSchema.nullable(),
    acceptedAt: isoDateSchema.nullable(),
    waitlistedAt: isoDateSchema.nullable(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  })
  .strict();

/* --------------------------- B02 repair: role-scoped group views -------
 * One shared access module (src/modules/groups/access.ts) decides which
 * view an actor gets for a group; the page /g/[slug] and
 * GET /api/v1/groups/:id both serve these DTOs. No payment instructions,
 * member identities, or private contact appear in ANY of them — payment
 * instructions live only behind their own authorized endpoint. */

/** Minimal shape served to a pending applicant — only their own status.
 *  No title, no offer, no member data, no payment instructions. */
export const minimalGroupDetailSchema = z
  .object({
    id: uuidSchema,
    slug: z.string(),
    lifecycle: z.string(),
    moderation: z.string(),
    myParticipationState: z.string().nullable(),
  })
  .strict();

/** Authorized detail for the owner / an approved member: the full group
 *  detail plus the viewer's role and their OWN participation (null when
 *  they hold none — e.g. the owner). `role` is what makes the owner and
 *  member projections distinct; the page renders owner extras (organizer
 *  dashboard link) only for OWNER. */
export const authorizedGroupDetailDtoSchema = groupDetailDtoSchema
  .extend({
    role: z.enum(["OWNER", "PARTICIPANT"]),
    myParticipation: participationDtoSchema.nullable(),
  })
  .strict();

/** Public projection, as served on /g/[slug] and GET /api/v1/groups/:id
 *  to a viewer who is not the owner / an approved member: the public
 *  DTO plus the viewer's OWN participation when signed in (null for
 *  guests and for viewers with no reservation). */
export const publicGroupViewDtoSchema = publicGroupDtoSchema
  .extend({
    myParticipation: participationDtoSchema.nullable(),
  })
  .strict();

/** Any role-scoped group view GET /api/v1/groups/:id may return. */
export const groupViewDtoSchema = z.union([
  publicGroupViewDtoSchema,
  authorizedGroupDetailDtoSchema,
  minimalGroupDetailSchema,
]);

export type MinimalGroupDetail = z.infer<typeof minimalGroupDetailSchema>;
export type AuthorizedGroupDetailDto = z.infer<typeof authorizedGroupDetailDtoSchema>;
export type PublicGroupViewDto = z.infer<typeof publicGroupViewDtoSchema>;
export type GroupViewDto = z.infer<typeof groupViewDtoSchema>;

/** One row of the participant's own reservation list (/my-reservations).
 *  Carries the group's current offer version id alongside the accepted
 *  one so the UI can tell "a new offer needs your acceptance" without
 *  a second query. Own rows only — the service filters by actor. */
export const myParticipationSummarySchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    groupSlug: z.string(),
    groupTitle: z.string().nullable(),
    state: z.string(),
    quantity: z.number().int(),
    acceptedOfferVersionId: uuidSchema.nullable(),
    currentOfferVersionId: uuidSchema.nullable(),
    collectionDeadline: isoDateSchema,
    createdAt: isoDateSchema,
  })
  .strict();

export type MyParticipationSummary = z.infer<typeof myParticipationSummarySchema>;

/** One roster row, as the group owner sees it. Minimal fields only:
 *  display name + quantity + state + the accepted offer version.
 *  Private contact is included ONLY when the participant supplied one
 *  AND the group needs it for coordination — never in a public DTO. */
export const rosterItemSchema = z
  .object({
    id: uuidSchema,
    userId: uuidSchema,
    displayName: z.string(),
    state: z.string(),
    quantity: z.number().int(),
    totalMinor: moneyMinorSchema.nullable(),
    acceptedOfferVersionId: uuidSchema.nullable(),
    contactPrivate: z.string().nullable(),
    waitlistedAt: isoDateSchema.nullable(),
    createdAt: isoDateSchema,
  })
  .strict();

/** Invitation as created — the raw token is returned ONCE, here only.
 *  It is stored as a SHA-256 hash and can never be read back. */
export const invitationCreatedDtoSchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    token: z.string(),
    expiresAt: isoDateSchema,
    createdAt: isoDateSchema,
  })
  .strict();

/** One abuse report in the admin queue. Minimal fields; the reporter
 *  identity is never exposed to the group owner. */
export const adminReportDtoSchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    groupSlug: z.string().nullable(),
    reasonCode: z.string(),
    details: z.string().nullable(),
    state: z.string(),
    createdAt: isoDateSchema,
    reviewedBy: uuidSchema.nullable(),
    resolution: z.string().nullable(),
    resolvedAt: isoDateSchema.nullable(),
  })
  .strict();

/** Founder analytics summary (counts only — no PII, no per-user data). */
export const analyticsSummaryDtoSchema = z
  .object({
    groupsCreated: z.number().int(),
    groupsPublished: z.number().int(),
    reservationsCreated: z.number().int(),
    reservationsCancelled: z.number().int(),
    shareIntents: z.number().int(),
    reportsCreated: z.number().int(),
    groupsSuspended: z.number().int(),
    thresholdReached: z.number().int(),
    /** Frictionless-auth funnel (B02 closure §8, C21): raw event counts, no per-user data. */
    funnelGroupViews: z.number().int(),
    funnelJoinIntents: z.number().int(),
    funnelAuthStarted: z.number().int(),
    funnelAuthCompleted: z.number().int(),
    funnelReservationsCompleted: z.number().int(),
  })
  .strict();
