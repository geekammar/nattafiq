/**
 * Groups service — B01 commerce core (workstream A).
 *
 * Owns: group creation / draft / publish / cancel, the public slug read,
 * authorized detail, my-groups, invitations, expiry, and the shared
 * row-loading / DTO helpers the offers and participation services use.
 *
 * Rules enforced here (see docs/API_CONTRACTS.md, docs/CONTRADICTIONS.md):
 *  - Every sensitive write locks the group row FIRST (withGroupLock),
 *    then reads clock_timestamp() after the lock; ordered access
 *    group -> participation -> round -> records; serialization/deadlock
 *    retried max 3x by the helper.
 *  - expireGroupIfDue(groupId) runs FIRST (its own committed
 *    transaction) at the start of every group-scoped command; the main
 *    transaction then rejects an expired group with DEADLINE_PASSED.
 *    Reads derive expiry via effectiveLifecycle() and NEVER write.
 *  - Idempotency: inside the locked transaction, AFTER the ACL
 *    re-check, but BEFORE effect-dependent validation (revision /
 *    participation state) — a replay must never be masked by the state
 *    its own first execution created. The stored resource id is used to
 *    rebuild the DTO on replay.
 *  - The actor always comes from the session — never from the client.
 *  - Money is bigint minor units server-side, decimal strings on the wire.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { z } from "zod";
import {
  groupDetailDtoSchema,
  invitationCreatedDtoSchema,
  myGroupSummarySchema,
  offerDtoSchema,
  offerPayloadSchema,
  participationDtoSchema,
  publicGroupDtoSchema,
  rosterItemSchema,
  type createGroupSchema,
  type draftPatchSchema,
  type redeemInvitationSchema,
} from "@/shared/contracts";

/** DTO types are z.infer of the contract schemas (the single source of
 *  truth). Services validate every outgoing DTO by parsing it through
 *  its schema before returning. */
export type GroupDetailDto = z.infer<typeof groupDetailDtoSchema>;
export type InvitationCreatedDto = z.infer<typeof invitationCreatedDtoSchema>;
export type MyGroupSummary = z.infer<typeof myGroupSummarySchema>;
export type OfferDto = z.infer<typeof offerDtoSchema>;
export type PublicGroupDto = z.infer<typeof publicGroupDtoSchema>;
export type ParticipationDto = z.infer<typeof participationDtoSchema>;
export type RosterItem = z.infer<typeof rosterItemSchema>;
import { ApiError } from "@/shared/errors";
import { minorToString } from "@/shared/money";
import { validatePublication } from "@/shared/policy";
import { effectiveLifecycle, type GroupLifecycle } from "@/shared/transitions";
import { encodeCursor, type PageParams } from "@/shared/pagination";
import { getPool } from "@/infra/db/client";
import { lockGroup, withGroupLock, withTransaction, type LockedGroup } from "@/infra/db/transactions";
import {
  canonicalBodyHash,
  checkIdempotency,
  recordIdempotency,
} from "@/infra/idempotency";
import { pseudonymousActorId, writeAudit, writeProductEvent } from "@/infra/audit";
import { checkRateLimit, RATE_LIMITS } from "@/infra/rate-limit";
import { encryptContact, isContactKeyConfigured } from "@/infra/crypto/contacts";
import { requireVerifiedActor, type Actor } from "@/infra/auth/adapter";
import { notifyGroupMembersInTx } from "@/modules/notifications/service";
import { groupDeepLink } from "@/modules/notifications/index";

/* ------------------------------------------------------------ row types */

export interface GroupRow {
  id: string;
  owner_id: string;
  public_slug: string;
  intent: string;
  visibility: string;
  payment_policy: string;
  fulfillment_policy: string;
  product_kind: string;
  lifecycle: string;
  moderation: string;
  min_units: number;
  max_units: number | null;
  current_offer_version_id: string | null;
  collection_deadline: Date;
  confirmation_deadline: Date | null;
  fulfillment_due_at: Date | null;
  revision: number;
  created_at: Date;
  updated_at: Date;
}

export interface OfferRow {
  id: string;
  group_id: string;
  version_no: number;
  title: string;
  description: string | null;
  unit_label: string;
  currency: string;
  pricing_kind: string;
  unit_price_minor: bigint | null;
  reference_price_minor: bigint | null;
  extra_per_unit_minor: bigint;
  extra_per_participant_minor: bigint;
  supplier_reference_id: string | null;
  supplier_snapshot: { name?: string; publicReferenceUrl?: string } | null;
  supplier_acceptance_source: string | null;
  supplier_acceptance_at: Date | null;
  delivery_terms: string | null;
  cancellation_terms: string | null;
  created_at: Date;
}

export interface SupplierRow {
  id: string;
  group_id: string;
  name: string;
  public_reference_url: string | null;
}

export interface ParticipationRow {
  id: string;
  group_id: string;
  user_id: string;
  state: string;
  quantity: number;
  accepted_offer_version_id: string | null;
  accepted_at: Date | null;
  waitlisted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** Minimal shape served to a pending applicant — nothing else. */
export interface MinimalGroupDetail {
  id: string;
  slug: string;
  lifecycle: string;
  moderation: string;
  myParticipationState: string | null;
}

type CreateGroupBody = z.infer<typeof createGroupSchema>;
type DraftPatchBody = z.infer<typeof draftPatchSchema>;
type RedeemInvitationBody = z.infer<typeof redeemInvitationSchema>;
type OfferPayload = z.infer<typeof offerPayloadSchema>;

const GROUP_COLUMNS =
  "id, owner_id, public_slug, intent, visibility, payment_policy, fulfillment_policy, product_kind, lifecycle, moderation, min_units, max_units, current_offer_version_id, collection_deadline, confirmation_deadline, fulfillment_due_at, revision, created_at, updated_at";

const OFFER_COLUMNS =
  "id, group_id, version_no, title, description, unit_label, currency, pricing_kind, unit_price_minor, reference_price_minor, extra_per_unit_minor, extra_per_participant_minor, supplier_reference_id, supplier_snapshot, supplier_acceptance_source, supplier_acceptance_at, delivery_terms, cancellation_terms, created_at";

/* ------------------------------------------------------- shared helpers */

/** withGroupLock, but a missing group becomes a clean ApiError NOT_FOUND
 *  instead of the transaction helper's plain Error with a code property. */
export async function withGroupLockChecked<T>(
  groupId: string,
  fn: (client: PoolClient, group: LockedGroup) => Promise<T>,
): Promise<T> {
  try {
    return await withGroupLock(groupId, fn);
  } catch (err) {
    if (!(err instanceof ApiError) && (err as { code?: string }).code === "NOT_FOUND") {
      throw new ApiError("NOT_FOUND", "Group not found");
    }
    throw err;
  }
}

export async function fetchGroupRow(
  client: PoolClient,
  groupId: string,
): Promise<GroupRow | null> {
  const res = await client.query<GroupRow>(
    `SELECT ${GROUP_COLUMNS} FROM groups WHERE id = $1`,
    [groupId],
  );
  return res.rows[0] ?? null;
}

export async function fetchOfferRow(
  client: PoolClient,
  offerId: string,
): Promise<OfferRow | null> {
  const res = await client.query<OfferRow>(
    `SELECT ${OFFER_COLUMNS} FROM offer_versions WHERE id = $1`,
    [offerId],
  );
  return res.rows[0] ?? null;
}

export async function fetchCurrentOffer(
  client: PoolClient,
  group: GroupRow,
): Promise<{ offer: OfferRow | null; supplier: SupplierRow | null }> {
  if (!group.current_offer_version_id) return { offer: null, supplier: null };
  const offer = await fetchOfferRow(client, group.current_offer_version_id);
  if (!offer) return { offer: null, supplier: null };
  let supplier: SupplierRow | null = null;
  if (offer.supplier_reference_id) {
    const res = await client.query<SupplierRow>(
      `SELECT id, group_id, name, public_reference_url FROM supplier_references WHERE id = $1`,
      [offer.supplier_reference_id],
    );
    supplier = res.rows[0] ?? null;
  }
  return { offer, supplier };
}

export function offerDtoFromRow(offer: OfferRow, supplier: SupplierRow | null): OfferDto {
  const snapshot = offer.supplier_snapshot;
  return offerDtoSchema.parse({
    id: offer.id,
    versionNo: offer.version_no,
    title: offer.title,
    description: offer.description,
    unitLabel: offer.unit_label,
    pricingKind: offer.pricing_kind,
    currency: "EGP",
    unitPriceMinor: offer.unit_price_minor === null ? null : minorToString(offer.unit_price_minor),
    referencePriceMinor:
      offer.reference_price_minor === null ? null : minorToString(offer.reference_price_minor),
    extraPerUnitMinor: minorToString(offer.extra_per_unit_minor),
    extraPerParticipantMinor: minorToString(offer.extra_per_participant_minor),
    supplierName: supplier?.name ?? snapshot?.name ?? null,
    supplierReferenceUrl: supplier?.public_reference_url ?? snapshot?.publicReferenceUrl ?? null,
    supplierAcceptanceSource: offer.supplier_acceptance_source,
    supplierAcceptanceAt: offer.supplier_acceptance_at?.toISOString() ?? null,
    deliveryTerms: offer.delivery_terms,
    cancellationTerms: offer.cancellation_terms,
    createdAt: offer.created_at.toISOString(),
  });
}

/** SUM(quantity) over RESERVED/CONFIRMED participations whose acceptance
 *  is the current offer version. Interest / waitlist / pending never count. */
export async function reservedUnits(
  client: PoolClient,
  groupId: string,
  currentOfferVersionId: string | null,
): Promise<number> {
  if (!currentOfferVersionId) return 0;
  const res = await client.query<{ total: string }>(
    `SELECT COALESCE(SUM(quantity), 0) AS total FROM participations
      WHERE group_id = $1 AND state IN ('RESERVED', 'CONFIRMED')
        AND accepted_offer_version_id = $2`,
    [groupId, currentOfferVersionId],
  );
  return Number(res.rows[0].total);
}

/** Distinct participants holding a reservation (units != people). */
export async function reservedParticipantCount(
  client: PoolClient,
  groupId: string,
  currentOfferVersionId: string | null,
): Promise<number> {
  if (!currentOfferVersionId) return 0;
  const res = await client.query<{ n: string }>(
    `SELECT COUNT(DISTINCT user_id) AS n FROM participations
      WHERE group_id = $1 AND state IN ('RESERVED', 'CONFIRMED')
        AND accepted_offer_version_id = $2`,
    [groupId, currentOfferVersionId],
  );
  return Number(res.rows[0].n);
}

/** Authorized group detail DTO. `now` drives effectiveLifecycle() —
 *  reads derive expiry and never write. */
export async function buildGroupDetail(
  client: PoolClient,
  group: GroupRow,
  now: Date,
): Promise<GroupDetailDto> {
  const { offer, supplier } = await fetchCurrentOffer(client, group);
  const reserved = await reservedUnits(client, group.id, group.current_offer_version_id);
  const participantCount = await reservedParticipantCount(
    client,
    group.id,
    group.current_offer_version_id,
  );
  return groupDetailDtoSchema.parse({
    id: group.id,
    slug: group.public_slug,
    ownerId: group.owner_id,
    intent: group.intent,
    visibility: group.visibility,
    paymentPolicy: group.payment_policy,
    fulfillmentPolicy: group.fulfillment_policy,
    productKind: group.product_kind,
    lifecycle: effectiveLifecycle(
      group.lifecycle as GroupLifecycle,
      group.collection_deadline,
      group.confirmation_deadline,
      now,
    ),
    moderation: group.moderation,
    minUnits: group.min_units,
    maxUnits: group.max_units,
    reservedUnits: reserved,
    participantCount,
    currentOfferVersionId: group.current_offer_version_id,
    currentOffer: offer ? offerDtoFromRow(offer, supplier) : null,
    collectionDeadline: group.collection_deadline.toISOString(),
    confirmationDeadline: group.confirmation_deadline?.toISOString() ?? null,
    fulfillmentDueAt: group.fulfillment_due_at?.toISOString() ?? null,
    revision: group.revision,
    createdAt: group.created_at.toISOString(),
    updatedAt: group.updated_at.toISOString(),
  });
}

export function requireOwner(group: GroupRow, actor: Actor): void {
  if (group.owner_id !== actor.userId) {
    // 404, not 403: never leak a group's existence to a non-owner.
    throw new ApiError("NOT_FOUND", "Group not found");
  }
}

export function checkRevision(group: GroupRow, expectedRevision: number): void {
  if (group.revision !== expectedRevision) {
    throw new ApiError("CONFLICT", "Group was modified — refresh and retry");
  }
}

/**
 * Commercial-write gate for a group already locked in-transaction.
 * An expired group rejects with DEADLINE_PASSED; a suspended group
 * rejects with FORBIDDEN (suspension blocks commercial writes but
 * preserves historical access).
 */
export function assertGroupWritable(group: GroupRow, now: Date): void {
  const effective = effectiveLifecycle(
    group.lifecycle as GroupLifecycle,
    group.collection_deadline,
    group.confirmation_deadline,
    now,
  );
  if (effective === "EXPIRED") {
    throw new ApiError("DEADLINE_PASSED", "The group deadline has passed");
  }
  if (group.moderation !== "ACTIVE") {
    throw new ApiError("FORBIDDEN", "Group is suspended");
  }
}

/** Store an organizer/participant private contact, encrypted, on the
 *  user row. Refuses entirely when no contact key is configured. */
export async function storeUserContact(
  client: PoolClient,
  userId: string,
  contactPrivate: string | undefined,
): Promise<void> {
  if (contactPrivate === undefined) return;
  if (!isContactKeyConfigured()) {
    throw new ApiError(
      "POLICY_DISABLED",
      "Private contact cannot be stored on this environment",
    );
  }
  const { envelope, keyVersion } = encryptContact(contactPrivate, userId, "contact_private");
  await client.query(
    `UPDATE users SET contact_private = $1, contact_private_key_version = $2, updated_at = clock_timestamp() WHERE id = $3`,
    [envelope, keyVersion, userId],
  );
}

export async function insertSupplierReference(
  client: PoolClient,
  groupId: string,
  input: { name: string; publicReferenceUrl?: string; privateContact?: string },
): Promise<SupplierRow> {
  const id = randomUUID();
  let envelope: string | null = null;
  let keyVersion: number | null = null;
  if (input.privateContact !== undefined) {
    if (!isContactKeyConfigured()) {
      throw new ApiError(
        "POLICY_DISABLED",
        "Private contact cannot be stored on this environment",
      );
    }
    const enc = encryptContact(input.privateContact, id, "private_contact");
    envelope = enc.envelope;
    keyVersion = enc.keyVersion;
  }
  const res = await client.query<SupplierRow>(
    `INSERT INTO supplier_references (id, group_id, name, public_reference_url, private_contact, private_contact_key_version)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, group_id, name, public_reference_url`,
    [id, groupId, input.name, input.publicReferenceUrl ?? null, envelope, keyVersion],
  );
  return res.rows[0];
}

export async function insertOfferVersion(
  client: PoolClient,
  groupId: string,
  actorId: string,
  offer: OfferPayload,
  versionNo: number,
  supplierReferenceId: string | null,
): Promise<OfferRow> {
  const snapshot =
    offer.supplierName !== undefined || offer.supplierReferenceUrl !== undefined
      ? {
          ...(offer.supplierName !== undefined ? { name: offer.supplierName } : {}),
          ...(offer.supplierReferenceUrl !== undefined
            ? { publicReferenceUrl: offer.supplierReferenceUrl }
            : {}),
        }
      : null;
  const res = await client.query<OfferRow>(
    `INSERT INTO offer_versions
       (group_id, version_no, title, description, unit_label, currency, pricing_kind,
        unit_price_minor, reference_price_minor, extra_per_unit_minor, extra_per_participant_minor,
        supplier_reference_id, supplier_snapshot, supplier_acceptance_source, supplier_acceptance_at,
        delivery_terms, cancellation_terms, created_by)
     VALUES ($1, $2, $3, $4, $5, 'EGP', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
     RETURNING ${OFFER_COLUMNS}`,
    [
      groupId,
      versionNo,
      offer.title,
      offer.description ?? null,
      offer.unitLabel,
      offer.pricingKind,
      offer.unitPriceMinor !== undefined ? BigInt(offer.unitPriceMinor) : null,
      offer.referencePriceMinor !== undefined ? BigInt(offer.referencePriceMinor) : null,
      BigInt(offer.extraPerUnitMinor),
      BigInt(offer.extraPerParticipantMinor),
      supplierReferenceId,
      snapshot ? JSON.stringify(snapshot) : null,
      offer.supplierAcceptanceSource ?? null,
      offer.supplierAcceptanceAt ? new Date(offer.supplierAcceptanceAt) : null,
      offer.deliveryTerms ?? null,
      offer.cancellationTerms ?? null,
      actorId,
    ],
  );
  return res.rows[0];
}

export function generatePublicSlug(): string {
  // 16 random bytes, base64url (22 chars, no padding) — the slug is an
  // opaque link token, never authorization.
  return randomBytes(16).toString("base64url");
}

/* ------------------------------------------------------------- expiry */

/** One confirmation round row (B02). The partial unique index
 *  `confirmation_rounds_one_open_per_group` guarantees at most one
 *  OPEN round per group. */
export interface RoundRow {
  id: string;
  group_id: string;
  offer_version_id: string;
  status: string;
  deadline: Date;
  opened_by: string;
  closed_at: Date | null;
  created_at: Date;
}

const ROUND_COLUMNS =
  "id, group_id, offer_version_id, status, deadline, opened_by, closed_at, created_at";

/** The group's OPEN round, if any. Callers hold the group lock first
 *  (ordered access: group → participation → round → records). */
export async function fetchOpenRound(
  client: PoolClient,
  groupId: string,
): Promise<RoundRow | null> {
  const res = await client.query<RoundRow>(
    `SELECT ${ROUND_COLUMNS} FROM confirmation_rounds
      WHERE group_id = $1 AND status = 'OPEN' ORDER BY created_at DESC LIMIT 1`,
    [groupId],
  );
  return res.rows[0] ?? null;
}

export async function fetchRoundRow(
  client: PoolClient,
  roundId: string,
): Promise<RoundRow | null> {
  const res = await client.query<RoundRow>(
    `SELECT ${ROUND_COLUMNS} FROM confirmation_rounds WHERE id = $1`,
    [roundId],
  );
  return res.rows[0] ?? null;
}

/**
 * Close an OPEN round and invalidate every live confirmation in it.
 * History is preserved: confirmations are never deleted, only stamped
 * with invalidated_at. The caller owns the participation-state moves
 * that go with the close (CONFIRMED → RESERVED on expiry/reopen,
 * → ORDERED/NOT_SELECTED on execution).
 */
export async function invalidateRound(
  client: PoolClient,
  roundId: string,
  newStatus: "SUPERSEDED" | "EXPIRED" | "EXECUTED" | "CANCELLED",
  now: Date,
): Promise<void> {
  await client.query(
    `UPDATE confirmation_rounds SET status = $2, closed_at = $3 WHERE id = $1 AND status = 'OPEN'`,
    [roundId, newStatus, now],
  );
  await client.query(
    `UPDATE confirmations SET invalidated_at = $2
      WHERE round_id = $1 AND invalidated_at IS NULL`,
    [roundId, now],
  );
}

/** SUM(quantity) over CONFIRMED participations whose acceptance is the
 *  current offer version and whose confirmation in the given round is
 *  still live. Reserved units are counted separately (see
 *  reservedUnits) — the two numbers must never be merged. */
export async function confirmedUnits(
  client: PoolClient,
  groupId: string,
  roundId: string,
  currentOfferVersionId: string | null,
): Promise<number> {
  if (!currentOfferVersionId) return 0;
  const res = await client.query<{ total: string }>(
    `SELECT COALESCE(SUM(p.quantity), 0) AS total
       FROM participations p
       JOIN confirmations c
         ON c.participation_id = p.id AND c.round_id = $2 AND c.invalidated_at IS NULL
      WHERE p.group_id = $1 AND p.state = 'CONFIRMED'
        AND p.accepted_offer_version_id = $3`,
    [groupId, roundId, currentOfferVersionId],
  );
  return Number(res.rows[0].total);
}

/**
 * Lazily persist expiry for a group whose deadline passed. Runs in its
 * OWN committed transaction, BEFORE the main command transaction.
 * Non-terminal participations move to EXPIRED; returns true when the
 * group transitioned. Missing groups return false.
 *
 * B02 (workstream A): a CONFIRMING group whose round deadline passed
 * but whose collection deadline has NOT passed does not expire — the
 * round expires and the group returns to COLLECTING (Database Design
 * §4: CONFIRMING → COLLECTING on round expiry), CONFIRMED → RESERVED,
 * live confirmations invalidated (history preserved). Only when the
 * collection deadline itself passed does the group become EXPIRED —
 * and then the open round is closed as EXPIRED, its confirmations
 * invalidated, and CONFIRMED participations expire with the rest.
 */
export async function expireGroupIfDue(groupId: string): Promise<boolean> {
  try {
    return await withTransaction(async (client) => {
      let locked: LockedGroup;
      try {
        locked = await lockGroup(client, groupId);
      } catch (err) {
        if (!(err instanceof ApiError) && (err as { code?: string }).code === "NOT_FOUND") {
          return false;
        }
        throw err;
      }
      const group = await fetchGroupRow(client, groupId);
      if (!group) return false;
      // The open round's deadline is authoritative for a CONFIRMING
      // group (groups.confirmation_deadline mirrors it, but the round
      // row is the source of truth — a direct edit of one must not
      // leave the other able to resurrect an expired round).
      const round =
        group.lifecycle === "CONFIRMING" ? await fetchOpenRound(client, groupId) : null;
      const effective = effectiveLifecycle(
        group.lifecycle as GroupLifecycle,
        group.collection_deadline,
        round?.deadline ?? group.confirmation_deadline,
        locked.now,
      );
      // Round expiry without group expiry: CONFIRMING → COLLECTING.
      if (effective === "COLLECTING" && group.lifecycle === "CONFIRMING") {
        if (!round) return false;
        await invalidateRound(client, round.id, "EXPIRED", locked.now);
        await client.query(
          `UPDATE participations SET state = 'RESERVED', updated_at = $2
            WHERE group_id = $1 AND state = 'CONFIRMED'`,
          [groupId, locked.now],
        );
        await client.query(
          `UPDATE groups SET lifecycle = 'COLLECTING', confirmation_deadline = NULL, updated_at = $2 WHERE id = $1`,
          [groupId, locked.now],
        );
        await writeAudit(client, {
          groupId,
          actorId: null,
          action: "confirmation_round_expired",
          entityType: "confirmation_round",
          entityId: round.id,
          safeAfter: { lifecycle: "COLLECTING", roundStatus: "EXPIRED" },
        });
        return true;
      }
      if (effective !== "EXPIRED" || group.lifecycle === "EXPIRED") return false;
      if (round) await invalidateRound(client, round.id, "EXPIRED", locked.now);
      await client.query(
        `UPDATE groups SET lifecycle = 'EXPIRED', updated_at = $2 WHERE id = $1`,
        [groupId, locked.now],
      );
      await client.query(
        `UPDATE participations SET state = 'EXPIRED', updated_at = $2
          WHERE group_id = $1
            AND state IN ('PENDING_APPROVAL', 'INTERESTED', 'RESERVED', 'WAITLISTED', 'CONFIRMED')`,
        [groupId, locked.now],
      );
      await writeAudit(client, {
        groupId,
        actorId: null,
        action: "group_expired",
        entityType: "group",
        entityId: groupId,
        safeAfter: { lifecycle: "EXPIRED" },
      });
      return true;
    });
  } catch {
    // Expiry is best-effort housekeeping: a failure here must not mask
    // the command's own outcome — the main transaction re-checks the
    // deadline against the locked clock and rejects with DEADLINE_PASSED.
    return false;
  }
}

/* ---------------------------------------------------------- create group */

export async function createGroup(
  actor: Actor,
  body: CreateGroupBody,
  key: string,
): Promise<{ group: GroupDetailDto; offer: OfferDto }> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;

  const policy = {
    intent: body.intent,
    visibility: body.visibility,
    paymentPolicy: body.paymentPolicy,
    fulfillmentPolicy: body.fulfillmentPolicy,
    productKind: body.productKind,
  };
  const publication = validatePublication(policy);
  if (!publication.ok) {
    throw new ApiError("POLICY_DISABLED", publication.reason);
  }
  if (body.intent === "KNOWN_OFFER" && body.offer.pricingKind !== "FINAL") {
    throw new ApiError("POLICY_DISABLED", "A known offer requires a FINAL price");
  }
  if (body.visibility === "PUBLIC_LINK" && !body.offer.supplierAcceptanceSource) {
    throw new ApiError(
      "POLICY_DISABLED",
      "A public group requires a supplier acceptance source",
    );
  }
  if (new Date(body.collectionDeadline).getTime() <= Date.now()) {
    throw new ApiError("DEADLINE_PASSED", "collectionDeadline must be in the future");
  }
  if (body.contactPrivate !== undefined && !isContactKeyConfigured()) {
    throw new ApiError(
      "POLICY_DISABLED",
      "Private contact cannot be stored on this environment",
    );
  }

  const rate = await checkRateLimit(RATE_LIMITS.groupCreatePerAccount, actorId);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many groups created — try again later");
  }

  const requestHash = canonicalBodyHash(body);
  return withTransaction(async (client) => {
    const timeRes = await client.query<{ now: Date }>(`SELECT clock_timestamp() AS now`);
    const now = timeRes.rows[0].now;
    if (new Date(body.collectionDeadline).getTime() <= now.getTime()) {
      throw new ApiError("DEADLINE_PASSED", "collectionDeadline must be in the future");
    }

    const idem = await checkIdempotency(client, {
      actorId,
      command: "groups.create",
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const group = await fetchGroupRow(client, idem.resultResourceId);
      if (group) {
        const { offer, supplier } = await fetchCurrentOffer(client, group);
        const detail = await buildGroupDetail(client, group, now);
        return { group: detail, offer: offer ? offerDtoFromRow(offer, supplier) : null as unknown as OfferDto };
      }
    }

    const groupId = randomUUID();
    const slug = generatePublicSlug();
    await client.query(
      `INSERT INTO groups
         (id, owner_id, public_slug, intent, visibility, payment_policy, fulfillment_policy,
          product_kind, lifecycle, moderation, min_units, max_units, collection_deadline, revision)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'DRAFT', 'ACTIVE', $9, $10, $11, 0)`,
      [
        groupId,
        actorId,
        slug,
        body.intent,
        body.visibility,
        body.paymentPolicy,
        body.fulfillmentPolicy,
        body.productKind,
        body.minUnits,
        body.maxUnits ?? null,
        new Date(body.collectionDeadline),
      ],
    );

    // Supplier reference row first: the offer's supplierName is the
    // reference name when a reference is provided.
    let supplierRef: SupplierRow | null = null;
    if (body.supplierReference) {
      supplierRef = await insertSupplierReference(client, groupId, body.supplierReference);
    }
    const effectiveOffer = supplierRef
      ? { ...body.offer, supplierName: supplierRef.name }
      : body.offer;
    const offerRow = await insertOfferVersion(
      client,
      groupId,
      actorId,
      effectiveOffer,
      1,
      supplierRef?.id ?? null,
    );
    await client.query(
      `UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`,
      [offerRow.id, groupId],
    );

    await storeUserContact(client, actorId, body.contactPrivate);

    await writeAudit(client, {
      groupId,
      actorId,
      action: "group_created",
      entityType: "group",
      entityId: groupId,
      safeAfter: {
        intent: body.intent,
        visibility: body.visibility,
        lifecycle: "DRAFT",
        minUnits: body.minUnits,
      },
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "group_created",
      dedupeKey: `group_created:${groupId}`,
      safeProperties: { visibility: body.visibility },
    });

    await recordIdempotency(client, {
      actorId,
      command: "groups.create",
      key,
      requestHash,
      resultCode: "201",
      resultResourceId: groupId,
    });

    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    const detail = await buildGroupDetail(client, group, now);
    return { group: detail, offer: offerDtoFromRow(offerRow, supplierRef) };
  });
}

/* ------------------------------------------------------- public / detail */

export async function getPublicGroupBySlug(slug: string): Promise<PublicGroupDto | null> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    const groupRes = await client.query<GroupRow>(
      `SELECT ${GROUP_COLUMNS} FROM groups WHERE public_slug = $1`,
      [slug],
    );
    const group = groupRes.rows[0];
    if (!group) return null;
    const now = new Date();
    const effective = effectiveLifecycle(
      group.lifecycle as GroupLifecycle,
      group.collection_deadline,
      group.confirmation_deadline,
      now,
    );
    // Only PUBLIC_LINK + COLLECTING (effective) + ACTIVE is public.
    // Anything else — private, draft, suspended, expired, cancelled,
    // unknown slug — is a plain null (the route answers 404).
    if (group.visibility !== "PUBLIC_LINK" || effective !== "COLLECTING") return null;
    if (group.moderation !== "ACTIVE") return null;
    const { offer } = await fetchCurrentOffer(client, group);
    if (!offer) return null;
    const reserved = await reservedUnits(client, group.id, group.current_offer_version_id);
    const participantCount = await reservedParticipantCount(
      client,
      group.id,
      group.current_offer_version_id,
    );
    return publicGroupDtoSchema.parse({
      id: group.id,
      currentOfferVersionId: group.current_offer_version_id,
      slug: group.public_slug,
      title: offer.title,
      ...(offer.description ? { description: offer.description } : {}),
      pricingKind: offer.pricing_kind,
      unitPriceMinor:
        offer.unit_price_minor === null ? null : minorToString(offer.unit_price_minor),
      referencePriceMinor:
        offer.reference_price_minor === null ? null : minorToString(offer.reference_price_minor),
      currency: "EGP",
      minUnits: group.min_units,
      maxUnits: group.max_units,
      reservedUnits: reserved,
      participantCount,
      lifecycle: effective,
      collectionDeadline: group.collection_deadline.toISOString(),
      paymentPolicy: group.payment_policy,
      fulfillmentPolicy: group.fulfillment_policy,
      ...(offer.supplier_acceptance_source
        ? { supplierAcceptanceSource: offer.supplier_acceptance_source }
        : {}),
    });
  } finally {
    client.release();
  }
}

export async function getGroupDetail(
  actor: Actor,
  groupId: string,
): Promise<GroupDetailDto | MinimalGroupDetail> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Group not found");
    const now = new Date();
    const isOwner = group.owner_id === actorId;
    const membershipRes = await client.query<{ status: string }>(
      `SELECT status FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
      [groupId, actorId],
    );
    const membership = membershipRes.rows[0]?.status ?? null;
    const participationRes = await client.query<{ state: string }>(
      `SELECT state FROM participations WHERE group_id = $1 AND user_id = $2`,
      [groupId, actorId],
    );
    const participationState = participationRes.rows[0]?.state ?? null;

    if (isOwner || membership === "APPROVED") {
      return buildGroupDetail(client, group, now);
    }
    if (membership === "PENDING" || participationState === "PENDING_APPROVAL") {
      // Pending applicants see ONLY their own status — no offer details,
      // no member data, no payment instructions.
      return {
        id: group.id,
        slug: group.public_slug,
        lifecycle: effectiveLifecycle(
          group.lifecycle as GroupLifecycle,
          group.collection_deadline,
          group.confirmation_deadline,
          now,
        ),
        moderation: group.moderation,
        myParticipationState: participationState ?? "PENDING_APPROVAL",
      };
    }
    throw new ApiError("NOT_FOUND", "Group not found");
  } finally {
    client.release();
  }
}

export async function listMyGroups(
  actor: Actor,
  params: PageParams,
): Promise<{ data: MyGroupSummary[]; page: { nextCursor: string | null } }> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const client = await pool.connect();
  try {
    const now = new Date();
    const cursor = params.cursor;
    const values: unknown[] = [actorId];
    let cursorClause = "";
    if (cursor) {
      values.push(new Date(cursor.createdAt), cursor.id);
      cursorClause = `AND (g.created_at < $2 OR (g.created_at = $2 AND g.id < $3))`;
    }
    const limit = params.limit + 1;
    values.push(limit);
    const limitParam = `$${values.length}`;
    const res = await client.query<{
      id: string;
      public_slug: string;
      owner_id: string;
      lifecycle: string;
      moderation: string;
      min_units: number;
      collection_deadline: Date;
      confirmation_deadline: Date | null;
      updated_at: Date;
      created_at: Date;
      offer_title: string | null;
      reserved_units: string;
      my_state: string | null;
    }>(
      `SELECT g.id, g.public_slug, g.owner_id, g.lifecycle, g.moderation, g.min_units,
              g.collection_deadline, g.confirmation_deadline, g.updated_at, g.created_at,
              o.title AS offer_title,
              (SELECT COALESCE(SUM(p.quantity), 0) FROM participations p
                WHERE p.group_id = g.id AND p.state IN ('RESERVED', 'CONFIRMED')
                  AND p.accepted_offer_version_id = g.current_offer_version_id) AS reserved_units,
              (SELECT p2.state FROM participations p2
                WHERE p2.group_id = g.id AND p2.user_id = $1 LIMIT 1) AS my_state
         FROM groups g
         LEFT JOIN offer_versions o ON o.id = g.current_offer_version_id
        WHERE (g.owner_id = $1 OR EXISTS (
                SELECT 1 FROM participations p
                 WHERE p.group_id = g.id AND p.user_id = $1
                   AND p.state NOT IN ('REJECTED', 'EXPIRED', 'ORDERED', 'NOT_SELECTED', 'CANCELLED')))
          ${cursorClause}
        ORDER BY g.created_at DESC, g.id DESC
        LIMIT ${limitParam}`,
      values,
    );
    const hasMore = res.rows.length > params.limit;
    const rows = hasMore ? res.rows.slice(0, params.limit) : res.rows;
    const data = rows.map((r) =>
      myGroupSummarySchema.parse({
        id: r.id,
        slug: r.public_slug,
        title: r.offer_title ?? "",
        role: r.owner_id === actorId ? "OWNER" : "PARTICIPANT",
        lifecycle: effectiveLifecycle(
          r.lifecycle as GroupLifecycle,
          r.collection_deadline,
          r.confirmation_deadline,
          now,
        ),
        moderation: r.moderation,
        reservedUnits: Number(r.reserved_units),
        minUnits: r.min_units,
        collectionDeadline: r.collection_deadline.toISOString(),
        myParticipationState: r.my_state,
        updatedAt: r.updated_at.toISOString(),
      }),
    );
    const nextCursor = hasMore
      ? encodeCursor({ createdAt: rows[rows.length - 1].created_at, id: rows[rows.length - 1].id })
      : null;
    return { data, page: { nextCursor } };
  } finally {
    client.release();
  }
}

/* ---------------------------------------------------------- draft/publish */

export async function patchDraft(
  actor: Actor,
  groupId: string,
  body: DraftPatchBody,
  key: string,
): Promise<GroupDetailDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `groups.patchDraft:${groupId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      return buildGroupDetail(client, group, locked.now);
    }
    checkRevision(group, body.expectedRevision);
    if (group.lifecycle !== "DRAFT") {
      throw new ApiError("INVALID_STATE", "Only a draft group can be edited");
    }
    assertGroupWritable(group, locked.now);

    const mergedMin = body.minUnits ?? group.min_units;
    const mergedMax = body.maxUnits !== undefined ? body.maxUnits : group.max_units;
    if (mergedMax !== null && mergedMax < mergedMin) {
      throw new ApiError("VALIDATION", "maxUnits must be >= minUnits");
    }
    if (
      body.collectionDeadline !== undefined &&
      new Date(body.collectionDeadline).getTime() <= locked.now.getTime()
    ) {
      throw new ApiError("DEADLINE_PASSED", "collectionDeadline must be in the future");
    }
    const mergedIntent = body.intent ?? group.intent;
    if (body.offer && mergedIntent === "KNOWN_OFFER" && body.offer.pricingKind !== "FINAL") {
      throw new ApiError("POLICY_DISABLED", "A known offer requires a FINAL price");
    }
    // SECURITY (repair): createGroup and publishGroup both enforce the
    // MVP policy allowlist, but patchDraft did not — a draft could be
    // persisted with a disabled combination (e.g. PUBLIC_LINK +
    // EXTERNAL_ORGANIZER, or DEPOSIT_COD / PROTECTED / MANAGED) and
    // only fail later at publish. Validate the MERGED policy here so a
    // disabled payment/fulfillment mode can never be selected and
    // stored, even in a draft. (Changing one axis at a time still
    // works: switch the payment policy first, then the visibility.)
    const mergedPolicy = validatePublication({
      intent: mergedIntent as "KNOWN_OFFER" | "SEEK_OFFER",
      visibility: (body.visibility ?? group.visibility) as "PRIVATE" | "PUBLIC_LINK",
      paymentPolicy: (body.paymentPolicy ?? group.payment_policy) as
        | "EXTERNAL_ORGANIZER"
        | "COD"
        | "DEPOSIT_COD"
        | "PROTECTED",
      fulfillmentPolicy: (body.fulfillmentPolicy ?? group.fulfillment_policy) as
        | "ORGANIZER"
        | "SUPPLIER"
        | "MANAGED",
      productKind: (body.productKind ?? group.product_kind) as
        | "PHYSICAL"
        | "PERMITTED_DIGITAL"
        | "OTHER",
    });
    if (!mergedPolicy.ok) {
      throw new ApiError("POLICY_DISABLED", mergedPolicy.reason);
    }

    // A new supplier reference replaces the old one (a NEW row — the old
    // row stays as history; the new offer version points at the new row).
    let supplierRef: SupplierRow | null = null;
    if (body.supplierReference) {
      supplierRef = await insertSupplierReference(client, groupId, body.supplierReference);
    }

    let newOffer: OfferRow | null = null;
    if (body.offer) {
      const maxRes = await client.query<{ m: number | null }>(
        `SELECT MAX(version_no) AS m FROM offer_versions WHERE group_id = $1`,
        [groupId],
      );
      const effectiveOffer = supplierRef
        ? { ...body.offer, supplierName: supplierRef.name }
        : body.offer;
      newOffer = await insertOfferVersion(
        client,
        groupId,
        actorId,
        effectiveOffer,
        (maxRes.rows[0].m ?? 0) + 1,
        supplierRef?.id ?? null,
      );
    }

    const sets: string[] = [];
    const values: unknown[] = [];
    const push = (clause: string, value: unknown) => {
      values.push(value);
      sets.push(`${clause} = $${values.length}`);
    };
    if (body.intent !== undefined) push("intent", body.intent);
    if (body.visibility !== undefined) push("visibility", body.visibility);
    if (body.paymentPolicy !== undefined) push("payment_policy", body.paymentPolicy);
    if (body.fulfillmentPolicy !== undefined) push("fulfillment_policy", body.fulfillmentPolicy);
    if (body.productKind !== undefined) push("product_kind", body.productKind);
    if (body.minUnits !== undefined) push("min_units", body.minUnits);
    if (body.maxUnits !== undefined) push("max_units", body.maxUnits);
    if (body.collectionDeadline !== undefined)
      push("collection_deadline", new Date(body.collectionDeadline));
    if (body.confirmationDeadline !== undefined)
      push("confirmation_deadline", new Date(body.confirmationDeadline));
    if (body.fulfillmentDueAt !== undefined)
      push("fulfillment_due_at", new Date(body.fulfillmentDueAt));
    if (newOffer) push("current_offer_version_id", newOffer.id);
    values.push(locked.now);
    sets.push(`revision = revision + 1, updated_at = $${values.length}`);
    values.push(groupId);
    await client.query(
      `UPDATE groups SET ${sets.join(", ")} WHERE id = $${values.length}`,
      values,
    );

    await storeUserContact(client, actorId, body.contactPrivate);

    await writeAudit(client, {
      groupId,
      actorId,
      action: "group_draft_updated",
      entityType: "group",
      entityId: groupId,
      safeAfter: { revision: group.revision + 1, offerVersion: newOffer?.version_no ?? null },
    });
    await recordIdempotency(client, {
      actorId,
      command: `groups.patchDraft:${groupId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: groupId,
    });

    const updated = (await fetchGroupRow(client, groupId)) as GroupRow;
    return buildGroupDetail(client, updated, locked.now);
  });
}

export async function publishGroup(
  actor: Actor,
  groupId: string,
  body: { expectedRevision: number },
  key: string,
): Promise<GroupDetailDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `groups.publish:${groupId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      return buildGroupDetail(client, group, locked.now);
    }
    checkRevision(group, body.expectedRevision);
    if (group.lifecycle !== "DRAFT") {
      throw new ApiError("INVALID_STATE", "Only a draft group can be published");
    }
    assertGroupWritable(group, locked.now);
    const publication = validatePublication({
      intent: group.intent as "KNOWN_OFFER" | "SEEK_OFFER",
      visibility: group.visibility as "PRIVATE" | "PUBLIC_LINK",
      paymentPolicy: group.payment_policy as
        | "EXTERNAL_ORGANIZER"
        | "COD"
        | "DEPOSIT_COD"
        | "PROTECTED",
      fulfillmentPolicy: group.fulfillment_policy as "ORGANIZER" | "SUPPLIER" | "MANAGED",
      productKind: group.product_kind as "PHYSICAL" | "PERMITTED_DIGITAL" | "OTHER",
    });
    if (!publication.ok) {
      throw new ApiError("POLICY_DISABLED", publication.reason);
    }
    if (group.collection_deadline.getTime() <= locked.now.getTime()) {
      throw new ApiError("DEADLINE_PASSED", "collectionDeadline must be in the future");
    }
    const { offer } = await fetchCurrentOffer(client, group);
    if (!offer) {
      throw new ApiError("INVALID_STATE", "Group has no offer");
    }
    if (
      group.intent === "KNOWN_OFFER" &&
      (offer.pricing_kind !== "FINAL" || offer.unit_price_minor === null)
    ) {
      throw new ApiError("POLICY_DISABLED", "A known offer requires a FINAL price");
    }
    if (group.visibility === "PUBLIC_LINK" && !offer.supplier_acceptance_source) {
      throw new ApiError(
        "POLICY_DISABLED",
        "A public group requires a supplier acceptance source",
      );
    }

    await client.query(
      `UPDATE groups SET lifecycle = 'COLLECTING', revision = revision + 1, updated_at = $2 WHERE id = $1`,
      [groupId, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "group_published",
      entityType: "group",
      entityId: groupId,
      safeAfter: { lifecycle: "COLLECTING", revision: group.revision + 1 },
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "group_published",
      dedupeKey: `group_published:${groupId}`,
      safeProperties: { visibility: group.visibility },
    });
    await recordIdempotency(client, {
      actorId,
      command: `groups.publish:${groupId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: groupId,
    });
    const updated = (await fetchGroupRow(client, groupId)) as GroupRow;
    return buildGroupDetail(client, updated, locked.now);
  });
}

export async function cancelGroup(
  actor: Actor,
  groupId: string,
  body: { expectedRevision: number; reason: string },
  key: string,
): Promise<GroupDetailDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `groups.cancel:${groupId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      return buildGroupDetail(client, group, locked.now);
    }
    checkRevision(group, body.expectedRevision);
    const effective = effectiveLifecycle(
      group.lifecycle as GroupLifecycle,
      group.collection_deadline,
      group.confirmation_deadline,
      locked.now,
    );
    if (effective === "EXPIRED") {
      throw new ApiError("DEADLINE_PASSED", "The group deadline has passed");
    }
    if (!["DRAFT", "COLLECTING", "CONFIRMING"].includes(group.lifecycle)) {
      throw new ApiError("INVALID_STATE", "Group cannot be cancelled in its current state");
    }
    await client.query(
      `UPDATE groups SET lifecycle = 'CANCELLED', revision = revision + 1, updated_at = $2 WHERE id = $1`,
      [groupId, locked.now],
    );
    // Outbox (same transaction, BEFORE the participation states below
    // are closed — the fan-out selects on current state): every
    // non-terminal participant plus the organizer gets one
    // GROUP_CANCELLED notification. Dedupe key is per user + group.
    await notifyGroupMembersInTx(client, {
      groupId,
      eventType: "GROUP_CANCELLED",
      entityId: groupId,
      deepLink: groupDeepLink(group.public_slug),
      recipientStates: ["PENDING_APPROVAL", "INTERESTED", "RESERVED", "WAITLISTED", "CONFIRMED"],
      includeOrganizer: true,
    });
    // Close every non-terminal participation. Memberships are left
    // untouched (a cancelled group keeps its membership history).
    await client.query(
      `UPDATE participations SET state = 'CANCELLED', updated_at = $2
        WHERE group_id = $1
          AND state IN ('PENDING_APPROVAL', 'INTERESTED', 'RESERVED', 'WAITLISTED')`,
      [groupId, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "group_cancelled",
      entityType: "group",
      entityId: groupId,
      safeAfter: { lifecycle: "CANCELLED", reason: body.reason },
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "group_cancelled",
      dedupeKey: `group_cancelled:${groupId}`,
      safeProperties: {},
    });
    await recordIdempotency(client, {
      actorId,
      command: `groups.cancel:${groupId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: groupId,
    });
    const updated = (await fetchGroupRow(client, groupId)) as GroupRow;
    return buildGroupDetail(client, updated, locked.now);
  });
}

/* ---------------------------------------------------------- invitations */

export async function createInvitation(
  actor: Actor,
  groupId: string,
  body: { expiresAt?: string },
  key: string,
): Promise<InvitationCreatedDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `groups.invitations.create:${groupId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay") {
      // The raw token was returned ONCE and is stored only as a hash —
      // it can never be re-issued. A replayed create is therefore a
      // conflict, not a second invitation.
      throw new ApiError(
        "CONFLICT",
        "Invitation was already created with this key — the token was returned once and cannot be re-issued",
      );
    }
    if (group.visibility !== "PRIVATE") {
      throw new ApiError("POLICY_DISABLED", "Invitations are for private groups only");
    }
    if (!["DRAFT", "COLLECTING"].includes(group.lifecycle)) {
      throw new ApiError("INVALID_STATE", "Invitations require a draft or collecting group");
    }
    assertGroupWritable(group, locked.now);
    const expiresAt = body.expiresAt
      ? new Date(body.expiresAt)
      : new Date(locked.now.getTime() + 7 * 24 * 60 * 60 * 1000);
    if (expiresAt.getTime() <= locked.now.getTime()) {
      throw new ApiError("VALIDATION", "expiresAt must be in the future");
    }
    if (expiresAt.getTime() > locked.now.getTime() + 30 * 24 * 60 * 60 * 1000) {
      throw new ApiError("VALIDATION", "expiresAt must be within 30 days");
    }
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
    const res = await client.query<{ id: string; created_at: Date }>(
      `INSERT INTO invitations (group_id, token_hash, expires_at, created_by)
       VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
      [groupId, tokenHash, expiresAt, actorId],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "invitation_created",
      entityType: "invitation",
      entityId: res.rows[0].id,
      safeAfter: { expiresAt: expiresAt.toISOString() },
    });
    await recordIdempotency(client, {
      actorId,
      command: `groups.invitations.create:${groupId}`,
      key,
      requestHash,
      resultCode: "201",
      resultResourceId: res.rows[0].id,
    });
    return invitationCreatedDtoSchema.parse({
      id: res.rows[0].id,
      groupId,
      token,
      expiresAt: expiresAt.toISOString(),
      createdAt: res.rows[0].created_at.toISOString(),
    });
  });
}

export async function redeemInvitation(
  actor: Actor,
  body: RedeemInvitationBody,
  key: string,
): Promise<{ participationId: string; state: string }> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;

  const rate = await checkRateLimit(RATE_LIMITS.inviteAttemptPerAccount, actorId);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many invitation attempts — try again later");
  }

  const tokenHash = createHash("sha256").update(body.token, "utf8").digest("hex");
  const pool = getPool();
  const lookup = await pool.query<{ id: string; group_id: string; expires_at: Date; revoked_at: Date | null }>(
    `SELECT id, group_id, expires_at, revoked_at FROM invitations WHERE token_hash = $1`,
    [tokenHash],
  );
  const invitation = lookup.rows[0];
  // Neutral NOT_FOUND for missing / revoked / expired — never leak
  // whether the token ever existed.
  if (!invitation || invitation.revoked_at || invitation.expires_at.getTime() <= Date.now()) {
    throw new ApiError("NOT_FOUND", "Invitation not found");
  }
  const groupId = invitation.group_id;
  await expireGroupIfDue(groupId);

  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    if (group.visibility !== "PRIVATE") {
      throw new ApiError("NOT_FOUND", "Invitation not found");
    }
    const idem = await checkIdempotency(client, {
      actorId,
      command: "invitations.redeem",
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const part = await client.query<{ state: string }>(
        `SELECT state FROM participations WHERE id = $1`,
        [idem.resultResourceId],
      );
      return {
        participationId: idem.resultResourceId,
        state: part.rows[0]?.state ?? "PENDING_APPROVAL",
      };
    }
    // SECURITY (repair): the pre-lock lookup above is only a fast
    // path — a revoke (or expiry) that lands between that lookup and
    // this lock must NOT be redeemable. Re-read the invitation row
    // under the group lock and re-check revoked/expired against the
    // locked clock. This runs AFTER the replay branch on purpose: a
    // replay of an already-completed redeem (invitation still valid)
    // returns its stored participation instead of tripping on the
    // state its own first execution created.
    const invRes = await client.query<{
      revoked_at: Date | null;
      expires_at: Date;
    }>(
      `SELECT revoked_at, expires_at FROM invitations WHERE id = $1 FOR UPDATE`,
      [invitation.id],
    );
    const inv = invRes.rows[0];
    if (!inv || inv.revoked_at || inv.expires_at.getTime() <= locked.now.getTime()) {
      throw new ApiError("NOT_FOUND", "Invitation not found");
    }
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "COLLECTING") {
      throw new ApiError("INVALID_STATE", "Group is not collecting");
    }

    const existingRes = await client.query<ParticipationRow>(
      `SELECT id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at, waitlisted_at, created_at, updated_at
         FROM participations WHERE group_id = $1 AND user_id = $2 FOR UPDATE`,
      [groupId, actorId],
    );
    const existing = existingRes.rows[0];
    if (existing && !["WITHDRAWN", "REJECTED"].includes(existing.state)) {
      throw new ApiError("CONFLICT", "You already have a participation in this group");
    }

    await storeUserContact(client, actorId, body.contactPrivate);

    let participationId: string;
    if (existing) {
      // Re-join after WITHDRAWN / a fresh invitation after REJECTED:
      // the same row is reused (UNIQUE(group_id, user_id)).
      participationId = existing.id;
      await client.query(
        `UPDATE participations
            SET state = 'PENDING_APPROVAL', quantity = $2,
                accepted_offer_version_id = NULL, accepted_at = NULL, waitlisted_at = NULL,
                updated_at = $3
          WHERE id = $1`,
        [participationId, body.quantity, locked.now],
      );
    } else {
      participationId = randomUUID();
      await client.query(
        `INSERT INTO participations (id, group_id, user_id, state, quantity)
         VALUES ($1, $2, $3, 'PENDING_APPROVAL', $4)`,
        [participationId, groupId, actorId, body.quantity],
      );
    }
    await client.query(
      `INSERT INTO group_memberships (group_id, user_id, status)
       VALUES ($1, $2, 'PENDING')
       ON CONFLICT (group_id, user_id) DO UPDATE
         SET status = 'PENDING', approved_at = NULL, revoked_at = NULL, updated_at = $3`,
      [groupId, actorId, locked.now],
    );

    await writeAudit(client, {
      groupId,
      actorId,
      action: "invitation_redeemed",
      entityType: "participation",
      entityId: participationId,
      safeAfter: { state: "PENDING_APPROVAL", quantity: body.quantity },
    });
    await recordIdempotency(client, {
      actorId,
      command: "invitations.redeem",
      key,
      requestHash,
      resultCode: "201",
      resultResourceId: participationId,
    });
    return { participationId, state: "PENDING_APPROVAL" };
  });
}

export async function revokeInvitation(
  actor: Actor,
  invitationId: string,
  key: string,
): Promise<void> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const lookup = await pool.query<{ group_id: string; revoked_at: Date | null }>(
    `SELECT group_id, revoked_at FROM invitations WHERE id = $1`,
    [invitationId],
  );
  const invitation = lookup.rows[0];
  if (!invitation) throw new ApiError("NOT_FOUND", "Invitation not found");
  const groupId = invitation.group_id;
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash({ invitationId });
  await withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `invitations.revoke:${invitationId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay") return;
    if (!invitation.revoked_at) {
      await client.query(
        `UPDATE invitations SET revoked_at = $2 WHERE id = $1`,
        [invitationId, locked.now],
      );
    }
    await writeAudit(client, {
      groupId,
      actorId,
      action: "invitation_revoked",
      entityType: "invitation",
      entityId: invitationId,
      safeAfter: { revoked: true },
    });
    await recordIdempotency(client, {
      actorId,
      command: `invitations.revoke:${invitationId}`,
      key,
      requestHash,
      resultCode: "204",
      resultResourceId: invitationId,
    });
  });
}
