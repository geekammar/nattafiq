/**
 * B00 database schema (Drizzle + PostgreSQL).
 *
 * Sources: Database Design §2/§3/§8, with corrections from
 * Technical Design §6 and Security §5/§10 (see docs/CONTRADICTIONS.md C4/C7):
 *  - issuer-scoped identity: UNIQUE(issuer, auth_subject)
 *  - admin allowlist + admin session metadata (no generic `sessions` table;
 *    provider sessions live with the identity provider)
 *  - independent private membership (group_memberships), separate from
 *    reservation state (participations)
 *  - versioned, encrypted private_payment_instructions with a composite FK
 *    to (group_id, offer_version_id); no plaintext column exists
 *  - persistent rate_limit_buckets and idempotency_records
 *
 * Rules: money is bigint minor units (EGP), never float. All FKs to
 * business records are ON DELETE RESTRICT. Composite UNIQUE(group_id, id)
 * exists on offer_versions, participations, confirmation_rounds,
 * fulfillment_orders and supplier_references so dependent rows can carry
 * composite FKs (group_id, <child_id>) — a cross-group link is rejected
 * even by raw SQL. Those five are declared with unique() (a table-level
 * UNIQUE constraint) rather than uniqueIndex() on purpose: drizzle-kit
 * emits indexes after foreign keys, and PostgreSQL refuses a composite
 * FK whose referenced columns have no unique constraint yet (error
 * 42830). A UNIQUE constraint is created with the table, so the FKs
 * added later in the migration resolve.
 *
 * One FK is intentionally NOT expressed in Drizzle (see the migration):
 * groups.current_offer_version_id -> offer_versions(group_id, id).
 * It is circular (offer_versions also references groups) and Database
 * Design §2 itself says to add it after the tables are created. The
 * migration adds it as SQL with a comment, and the integration test
 * asserts it.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/* ------------------------------------------------------------------ enums */

export const intentEnum = pgEnum("intent", ["KNOWN_OFFER", "SEEK_OFFER"]);
export const visibilityEnum = pgEnum("visibility", ["PRIVATE", "PUBLIC_LINK"]);
export const paymentPolicyEnum = pgEnum("payment_policy", [
  "EXTERNAL_ORGANIZER",
  "COD",
  "DEPOSIT_COD",
  "PROTECTED",
]);
export const fulfillmentPolicyEnum = pgEnum("fulfillment_policy", [
  "ORGANIZER",
  "SUPPLIER",
  "MANAGED",
]);
export const productKindEnum = pgEnum("product_kind", [
  "PHYSICAL",
  "PERMITTED_DIGITAL",
  "OTHER",
]);
export const lifecycleEnum = pgEnum("lifecycle", [
  "DRAFT",
  "COLLECTING",
  "CONFIRMING",
  "ORDERED",
  "FULFILLING",
  "COMPLETED",
  "CLOSED_WITH_ISSUES",
  "CANCELLED",
  "EXPIRED",
]);
export const moderationEnum = pgEnum("moderation", ["ACTIVE", "SUSPENDED"]);
export const pricingKindEnum = pgEnum("pricing_kind", ["FINAL", "ESTIMATE", "UNKNOWN"]);
export const membershipStatusEnum = pgEnum("membership_status", [
  "PENDING",
  "APPROVED",
  "REVOKED",
]);
export const participationStateEnum = pgEnum("participation_state", [
  "PENDING_APPROVAL",
  "INTERESTED",
  "RESERVED",
  "WAITLISTED",
  "CONFIRMED",
  "WITHDRAWN",
  "REJECTED",
  "EXPIRED",
  "ORDERED",
  "NOT_SELECTED",
  "CANCELLED",
]);
export const roundStatusEnum = pgEnum("round_status", [
  "OPEN",
  "SUPERSEDED",
  "EXPIRED",
  "EXECUTED",
  "CANCELLED",
]);
export const fulfillmentItemStateEnum = pgEnum("fulfillment_item_state", [
  "PENDING",
  "REPORTED_DELIVERED",
  "RECEIVED",
  "ISSUE_OPEN",
  "FAILED",
]);
export const paymentReportKindEnum = pgEnum("payment_report_kind", [
  "PAYMENT_REPORTED",
  "REFUND_REPORTED",
]);
export const paymentReportStateEnum = pgEnum("payment_report_state", [
  "REPORTED",
  "ACKNOWLEDGED",
  "DISPUTED",
  "VOIDED",
]);
export const reportReasonEnum = pgEnum("report_reason", [
  "UNALLOWED_PAYMENT_REQUEST",
  "FAKE_OFFER",
  "TERMS_CHANGED",
  "NOT_DELIVERED",
  "PROHIBITED_CONTENT",
  "SPAM",
  "OTHER",
]);
export const reportStateEnum = pgEnum("report_state", [
  "OPEN",
  "REVIEWING",
  "RESOLVED",
  "DISMISSED",
]);

/* -------------------------------------------------------------- helpers */

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).defaultNow().notNull();

/* -------------------------------------------------------------- identity */

/** Issuer-scoped identity: the same subject from another issuer is a
 *  different user. Email is never the identity basis. */
export const users = pgTable(
  "users",
  {
    id: id(),
    issuer: text("issuer").notNull(),
    authSubject: text("auth_subject").notNull(),
    displayName: text("display_name").notNull(),
    /** Private contact, ENCRYPTED (B01, src/infra/crypto/contacts.ts):
     *  the stored value is a versioned AES-256-GCM envelope
     *  ("v1.<keyVersion>.<nonce>.<ciphertext>.<tag>", base64 parts),
     *  never plaintext. contactPrivateKeyVersion records the key that
     *  produced it (for rotation). Never exposed in public DTOs; the
     *  organizer roster sees it only when the owner needs it to
     *  coordinate, and only after the participant's approval. */
    contactPrivate: text("contact_private"),
    contactPrivateKeyVersion: integer("contact_private_key_version"),
    contactVerifiedAt: timestamp("contact_verified_at", { withTimezone: true }),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_issuer_auth_subject_unique").on(t.issuer, t.authSubject)],
);

/** Admin role is a local allowlist provisioned out-of-band — never
 *  self-registration, never email alone (Security §9). */
export const adminAllowlist = pgTable(
  "admin_allowlist",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    grantedBy: uuid("granted_by").references(() => users.id, { onDelete: "restrict" }),
    grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
    reason: text("reason").notNull(),
  },
  (t) => [uniqueIndex("admin_allowlist_user_unique").on(t.userId)],
);

/** Local admin-session metadata: real MFA verification + recent
 *  re-verification timestamps. Provider sessions live with the provider. */
export const adminSessions = pgTable(
  "admin_sessions",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    mfaVerifiedAt: timestamp("mfa_verified_at", { withTimezone: true }).notNull(),
    reverifiedAt: timestamp("reverified_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("admin_sessions_user_idx").on(t.userId, t.expiresAt)],
);

/* ---------------------------------------------------------------- groups */

export const groups = pgTable(
  "groups",
  {
    id: id(),
    ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    publicSlug: text("public_slug").notNull(),
    intent: intentEnum("intent").notNull(),
    visibility: visibilityEnum("visibility").notNull(),
    paymentPolicy: paymentPolicyEnum("payment_policy").notNull(),
    fulfillmentPolicy: fulfillmentPolicyEnum("fulfillment_policy").notNull(),
    productKind: productKindEnum("product_kind").notNull().default("PHYSICAL"),
    lifecycle: lifecycleEnum("lifecycle").notNull().default("DRAFT"),
    moderation: moderationEnum("moderation").notNull().default("ACTIVE"),
    minUnits: integer("min_units").notNull(),
    maxUnits: integer("max_units"),
    /** Composite FK to offer_versions(group_id, id) is added in the SQL
     *  migration (circular reference — see the file header). */
    currentOfferVersionId: uuid("current_offer_version_id"),
    collectionDeadline: timestamp("collection_deadline", { withTimezone: true }).notNull(),
    confirmationDeadline: timestamp("confirmation_deadline", { withTimezone: true }),
    fulfillmentDueAt: timestamp("fulfillment_due_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("groups_public_slug_unique").on(t.publicSlug),
    index("groups_owner_idx").on(t.ownerId, t.createdAt),
    index("groups_lifecycle_collection_idx").on(t.lifecycle, t.collectionDeadline),
    index("groups_lifecycle_confirmation_idx").on(t.lifecycle, t.confirmationDeadline),
  ],
);

export const supplierReferences = pgTable(
  "supplier_references",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    publicReferenceUrl: text("public_reference_url"),
    /** Private supplier contact, ENCRYPTED (B01, same envelope as
     *  users.contact_private). Never plaintext, never in a public DTO. */
    privateContact: text("private_contact"),
    privateContactKeyVersion: integer("private_contact_key_version"),
    createdAt: createdAt(),
  },
  (t) => [unique("supplier_references_group_id_unique").on(t.groupId, t.id)],
);

/* ---------------------------------------------------------- offer versions */

/** Immutable by convention AND by a database trigger (B01, migration
 *  0003): a BEFORE UPDATE OR DELETE trigger on offer_versions rejects
 *  any mutation. A change always publishes a new version (version_no +
 *  1); the old version is never edited — not even a draft edit, which
 *  creates a new version instead. Enforced by application code + audit
 *  + the trigger. */
export const offerVersions = pgTable(
  "offer_versions",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    versionNo: integer("version_no").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    unitLabel: text("unit_label").notNull(),
    currency: text("currency").notNull().default("EGP"),
    pricingKind: pricingKindEnum("pricing_kind").notNull(),
    unitPriceMinor: bigint("unit_price_minor", { mode: "bigint" }),
    referencePriceMinor: bigint("reference_price_minor", { mode: "bigint" }),
    extraPerUnitMinor: bigint("extra_per_unit_minor", { mode: "bigint" }).notNull().default(sql`'0'`),
    extraPerParticipantMinor: bigint("extra_per_participant_minor", { mode: "bigint" }).notNull().default(sql`'0'`),
    supplierReferenceId: uuid("supplier_reference_id"),
    supplierSnapshot: jsonb("supplier_snapshot"),
    supplierAcceptanceSource: text("supplier_acceptance_source"),
    supplierAcceptanceAt: timestamp("supplier_acceptance_at", { withTimezone: true }),
    deliveryTerms: text("delivery_terms"),
    cancellationTerms: text("cancellation_terms"),
    createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("offer_versions_group_version_unique").on(t.groupId, t.versionNo),
    unique("offer_versions_group_id_unique").on(t.groupId, t.id),
    // MVP currency is EGP only — enforced at the DB layer, not just the wire.
    check("offer_versions_currency_egp", sql`currency = 'EGP'`),
    foreignKey({
      columns: [t.groupId, t.supplierReferenceId],
      foreignColumns: [supplierReferences.groupId, supplierReferences.id],
    }).onDelete("restrict"),
  ],
);

/* ------------------------------------------- membership / invitations */

export const groupMemberships = pgTable(
  "group_memberships",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    status: membershipStatusEnum("status").notNull().default("PENDING"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("group_memberships_group_user_unique").on(t.groupId, t.userId),
    uniqueIndex("group_memberships_group_id_unique").on(t.groupId, t.id),
    index("group_memberships_user_idx").on(t.userId, t.updatedAt),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    /** SHA-256 of the random token. The raw token is returned once and
     *  never stored. */
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("invitations_token_hash_unique").on(t.tokenHash),
    index("invitations_group_expires_idx").on(t.groupId, t.expiresAt),
  ],
);

/* --------------------------------------------------------- participations */

export const participations = pgTable(
  "participations",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    state: participationStateEnum("state").notNull(),
    quantity: integer("quantity").notNull(),
    acceptedOfferVersionId: uuid("accepted_offer_version_id"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    waitlistedAt: timestamp("waitlisted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("participations_group_user_unique").on(t.groupId, t.userId),
    unique("participations_group_id_unique").on(t.groupId, t.id),
    index("participations_group_state_offer_idx").on(t.groupId, t.state, t.acceptedOfferVersionId),
    index("participations_group_state_waitlist_idx").on(t.groupId, t.state, t.waitlistedAt, t.id),
    index("participations_user_idx").on(t.userId, t.updatedAt),
    foreignKey({
      columns: [t.groupId, t.acceptedOfferVersionId],
      foreignColumns: [offerVersions.groupId, offerVersions.id],
    }).onDelete("restrict"),
  ],
);

/* ---------------------------------------------- confirmation rounds */

export const confirmationRounds = pgTable(
  "confirmation_rounds",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    offerVersionId: uuid("offer_version_id").notNull(),
    status: roundStatusEnum("status").notNull().default("OPEN"),
    deadline: timestamp("deadline", { withTimezone: true }).notNull(),
    openedBy: uuid("opened_by").notNull().references(() => users.id, { onDelete: "restrict" }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("confirmation_rounds_group_id_unique").on(t.groupId, t.id),
    uniqueIndex("confirmation_rounds_group_offer_unique").on(t.groupId, t.id, t.offerVersionId),
    // At most one OPEN round per group (partial unique index).
    uniqueIndex("confirmation_rounds_one_open_per_group")
      .on(t.groupId)
      .where(sql`status = 'OPEN'`),
    index("confirmation_rounds_group_idx").on(t.groupId, t.status),
    foreignKey({
      columns: [t.groupId, t.offerVersionId],
      foreignColumns: [offerVersions.groupId, offerVersions.id],
    }).onDelete("restrict"),
  ],
);

export const confirmations = pgTable(
  "confirmations",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    roundId: uuid("round_id").notNull(),
    participationId: uuid("participation_id").notNull(),
    offerVersionId: uuid("offer_version_id").notNull(),
    quantity: integer("quantity").notNull(),
    totalMinor: bigint("total_minor", { mode: "bigint" }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).defaultNow().notNull(),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("confirmations_round_participation_unique").on(t.roundId, t.participationId),
    index("confirmations_group_round_idx").on(t.groupId, t.roundId, t.invalidatedAt),
    foreignKey({
      columns: [t.groupId, t.roundId],
      foreignColumns: [confirmationRounds.groupId, confirmationRounds.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.groupId, t.participationId],
      foreignColumns: [participations.groupId, participations.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.groupId, t.offerVersionId],
      foreignColumns: [offerVersions.groupId, offerVersions.id],
    }).onDelete("restrict"),
  ],
);

/* ------------------------------------------------- payments / fulfillment */

export const externalPaymentRecords = pgTable(
  "external_payment_records",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    participationId: uuid("participation_id").notNull(),
    orderId: uuid("order_id"),
    offerVersionId: uuid("offer_version_id").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    kind: paymentReportKindEnum("kind").notNull(),
    state: paymentReportStateEnum("state").notNull().default("REPORTED"),
    reportedBy: uuid("reported_by").notNull().references(() => users.id, { onDelete: "restrict" }),
    acknowledgedBy: uuid("acknowledged_by").references(() => users.id, { onDelete: "restrict" }),
    reportedAt: timestamp("reported_at", { withTimezone: true }).defaultNow().notNull(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    referenceNote: text("reference_note"),
    disputeReasonCode: text("dispute_reason_code"),
    resolveReason: text("resolve_reason"),
  },
  (t) => [
    index("external_payment_records_group_idx").on(t.groupId, t.state),
    foreignKey({
      columns: [t.groupId, t.participationId],
      foreignColumns: [participations.groupId, participations.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.groupId, t.offerVersionId],
      foreignColumns: [offerVersions.groupId, offerVersions.id],
    }).onDelete("restrict"),
    // Composite FK (group_id, order_id) — a payment record can only
    // reference an order from its own group (Database Design §2).
    foreignKey({
      columns: [t.groupId, t.orderId],
      foreignColumns: [fulfillmentOrders.groupId, fulfillmentOrders.id],
    }).onDelete("restrict"),
  ],
);

/**
 * Versioned, encrypted private payment instructions (Technical Design §6).
 * There is NO plaintext column. `nonce`, `ciphertext` and `tag` are
 * base64 text (AES-256-GCM). AAD binds group + offer version + field.
 * Any change creates a new offer version atomically; old ciphertext is
 * never modified. If no verified key exists, the mode is disabled
 * (see src/infra/crypto/payment-instructions.ts) — never plaintext.
 */
export const privatePaymentInstructions = pgTable(
  "private_payment_instructions",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    offerVersionId: uuid("offer_version_id").notNull(),
    keyVersion: integer("key_version").notNull(),
    nonce: text("nonce").notNull(),
    ciphertext: text("ciphertext").notNull(),
    tag: text("tag").notNull(),
    /** SHA-256 of the ciphertext — safe to log / to bind to the offer snapshot. */
    fingerprint: text("fingerprint").notNull(),
    method: text("method").notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("private_payment_instructions_group_offer_idx").on(t.groupId, t.offerVersionId),
    foreignKey({
      columns: [t.groupId, t.offerVersionId],
      foreignColumns: [offerVersions.groupId, offerVersions.id],
    }).onDelete("restrict"),
  ],
);

export const fulfillmentOrders = pgTable(
  "fulfillment_orders",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    offerVersionId: uuid("offer_version_id").notNull(),
    roundId: uuid("round_id").notNull(),
    executedBy: uuid("executed_by").notNull().references(() => users.id, { onDelete: "restrict" }),
    externalReference: text("external_reference"),
    quantityTotal: integer("quantity_total").notNull(),
    totalMinor: bigint("total_minor", { mode: "bigint" }).notNull(),
    currency: text("currency").notNull().default("EGP"),
    supplierSnapshot: jsonb("supplier_snapshot").notNull(),
    termsSnapshot: jsonb("terms_snapshot").notNull(),
    executedAt: timestamp("executed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("fulfillment_orders_group_unique").on(t.groupId),
    unique("fulfillment_orders_group_id_unique").on(t.groupId, t.id),
    // MVP currency is EGP only — enforced at the DB layer, not just the wire.
    check("fulfillment_orders_currency_egp", sql`currency = 'EGP'`),
    foreignKey({
      columns: [t.groupId, t.offerVersionId],
      foreignColumns: [offerVersions.groupId, offerVersions.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.groupId, t.roundId],
      foreignColumns: [confirmationRounds.groupId, confirmationRounds.id],
    }).onDelete("restrict"),
  ],
);

export const fulfillmentItems = pgTable(
  "fulfillment_items",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    orderId: uuid("order_id").notNull(),
    participationId: uuid("participation_id").notNull(),
    quantity: integer("quantity").notNull(),
    totalMinor: bigint("total_minor", { mode: "bigint" }).notNull(),
    state: fulfillmentItemStateEnum("state").notNull().default("PENDING"),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    issueCode: text("issue_code"),
    issueDetails: text("issue_details"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("fulfillment_items_order_participation_unique").on(t.orderId, t.participationId),
    index("fulfillment_items_group_state_idx").on(t.groupId, t.state),
    foreignKey({
      columns: [t.groupId, t.orderId],
      foreignColumns: [fulfillmentOrders.groupId, fulfillmentOrders.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.groupId, t.participationId],
      foreignColumns: [participations.groupId, participations.id],
    }).onDelete("restrict"),
  ],
);

/* --------------------------------------------------- trust / audit / events */

export const abuseReports = pgTable(
  "abuse_reports",
  {
    id: id(),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "restrict" }),
    reporterId: uuid("reporter_id").references(() => users.id, { onDelete: "restrict" }),
    reasonCode: reportReasonEnum("reason_code").notNull(),
    details: text("details"),
    state: reportStateEnum("state").notNull().default("OPEN"),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "restrict" }),
    resolution: text("resolution"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("abuse_reports_state_idx").on(t.state, t.createdAt)],
);

/** Append-only at the application level. Never store secrets or
 *  unnecessary PII in safe_before / safe_after. */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    groupId: uuid("group_id").references(() => groups.id, { onDelete: "restrict" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "restrict" }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    safeBefore: jsonb("safe_before"),
    safeAfter: jsonb("safe_after"),
    reasonCode: text("reason_code"),
    correlationId: text("correlation_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("audit_events_group_idx").on(t.groupId, t.occurredAt)],
);

export const productEvents = pgTable(
  "product_events",
  {
    id: id(),
    groupId: uuid("group_id").references(() => groups.id, { onDelete: "restrict" }),
    pseudonymousActor: text("pseudonymous_actor"),
    eventName: text("event_name").notNull(),
    dedupeKey: text("dedupe_key"),
    safeProperties: jsonb("safe_properties").notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("product_events_dedupe_unique").on(t.dedupeKey),
    index("product_events_name_idx").on(t.eventName, t.occurredAt),
  ],
);

/* ------------------------------------------- idempotency / rate limiting */

/** Composite PK (actor_id, command, key). Result is deliberately small:
 *  a code + a resource id, never PII. TTL 7 days is a PROPOSED DEFAULT
 *  (Database Design §7); permanent business constraints still prevent
 *  duplicate effects after expiry. */
export const idempotencyRecords = pgTable(
  "idempotency_records",
  {
    actorId: text("actor_id").notNull(),
    command: text("command").notNull(),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    resultCode: text("result_code").notNull(),
    resultResourceId: uuid("result_resource_id"),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.actorId, t.command, t.key] }),
    index("idempotency_records_expires_idx").on(t.expiresAt),
  ],
);

/** Persistent rate-limit buckets (Security §8). Never memory-only when
 *  more than one instance runs. */
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    key: text("key").primaryKey(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [index("rate_limit_buckets_window_idx").on(t.windowStart)],
);

/* ------------------------------------------- B02: notifications / push */

/** User-scoped in-app notifications (B02, migration 0004). `userId` is
 *  the actor identity as text (the issuer-scoped auth subject the
 *  identity adapter stores), deliberately NOT a FK to users.id:
 *  notifications are always filtered by the session actor and must
 *  survive user-row changes. `dedupeKey` is UNIQUE so one committed
 *  product event creates at most one notification. Title/body/deepLink
 *  are safe-only — never sensitive data, never PII beyond what the
 *  recipient already sees. Notification records are written in the same
 *  transaction as the business write (outbox) and delivered/read only
 *  afterwards — never sent inside an uncommitted transaction. */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: text("user_id").notNull(),
    eventType: text("event_type").notNull(),
    groupId: uuid("group_id"),
    participationId: uuid("participation_id"),
    dedupeKey: text("dedupe_key").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    deepLink: text("deep_link"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("notifications_dedupe_key_unique").on(t.dedupeKey),
    index("notifications_user_created_idx").on(t.userId, t.createdAt),
  ],
);

/** User-scoped Web Push (VAPID) subscriptions (B02, migration 0004).
 *  Opt-in only; `endpoint` is UNIQUE (one subscription per push
 *  endpoint). Revocation is a timestamp, never a delete, so
 *  expired-endpoint cleanup stays auditable. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    userId: text("user_id").notNull(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("push_subscriptions_endpoint_unique").on(t.endpoint),
    index("push_subscriptions_user_idx").on(t.userId),
  ],
);
