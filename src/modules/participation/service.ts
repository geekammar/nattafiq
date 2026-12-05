/**
 * Participation service — B01 commerce core (workstream A).
 *
 * Owns: public join, approve / reject, quantity change, offer
 * acceptance, withdraw, waitlist promotion, the owner roster, and the
 * participant's own snapshot.
 *
 * Capacity is always re-checked inside the group-locked transaction
 * (whole-quantity rule — no partial fill). reservedUnits() counts only
 * RESERVED/CONFIRMED participations whose acceptance is the current
 * offer version; interest / waitlist / pending never consume capacity.
 *
 * PROMOTE INTERPRETATION (documented per the B01 task): a promoted
 * waitlisted participation is reserved under the current offer it
 * originally requested (accepted_offer_version_id = current offer,
 * accepted_at = now). The participant's own confirmation step is the
 * B02 confirmation round — promotion reserves the units, it does not
 * confirm the order.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { z } from "zod";
import {
  joinResponseSchema,
  membershipDtoSchema,
  myParticipationSummarySchema,
  participationDtoSchema,
  rosterItemSchema,
  type MyParticipationSummary,
  type acceptOfferSchema,
  type approveParticipationSchema,
  type joinGroupSchema,
  type promoteParticipationSchema,
  type quantityPatchSchema,
  type rejectParticipationSchema,
  type revokeMembershipSchema,
} from "@/shared/contracts";
import type { ParticipationDto, RosterItem } from "@/modules/groups/service";
import { ApiError } from "@/shared/errors";
import { computeTotal, minorToString } from "@/shared/money";
import { validateJoin } from "@/shared/policy";
import { encodeCursor, type PageParams } from "@/shared/pagination";
import { getPool } from "@/infra/db/client";
import {
  canonicalBodyHash,
  checkIdempotency,
  recordIdempotency,
} from "@/infra/idempotency";
import { pseudonymousActorId, writeAudit, writeProductEvent } from "@/infra/audit";
import { checkRateLimit, RATE_LIMITS } from "@/infra/rate-limit";
import { decryptContact } from "@/infra/crypto/contacts";
import { requireVerifiedActor, type Actor } from "@/infra/auth/adapter";
import {
  createNotificationInTx,
  notifyGroupMembersInTx,
} from "@/modules/notifications/service";
import { groupDeepLink, reservationDeepLink } from "@/modules/notifications/index";
import {
  assertGroupWritable,
  checkRevision,
  expireGroupIfDue,
  fetchCurrentOffer,
  fetchGroupRow,
  fetchOfferRow,
  requireOwner,
  reservedUnits,
  storeUserContact,
  withGroupLockChecked,
  type GroupRow,
  type OfferRow,
  type ParticipationRow,
} from "@/modules/groups/service";
import { requireActiveMembership } from "@/modules/groups/access";
import { capacityDecision } from "./index";

type JoinBody = z.infer<typeof joinGroupSchema>;
type JoinResponse = z.infer<typeof joinResponseSchema>;
type ApproveBody = z.infer<typeof approveParticipationSchema>;
type RejectBody = z.infer<typeof rejectParticipationSchema>;
type RevokeMembershipBody = z.infer<typeof revokeMembershipSchema>;
type MembershipDto = z.infer<typeof membershipDtoSchema>;
type QuantityBody = z.infer<typeof quantityPatchSchema>;
type AcceptOfferBody = z.infer<typeof acceptOfferSchema>;
type PromoteBody = z.infer<typeof promoteParticipationSchema>;

const PARTICIPATION_COLUMNS =
  "id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at, waitlisted_at, created_at, updated_at";

const PARTICIPATION_STATES = [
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
] as const;

async function fetchParticipationRow(
  client: PoolClient,
  participationId: string,
  forUpdate = false,
): Promise<ParticipationRow | null> {
  const res = await client.query<ParticipationRow>(
    `SELECT ${PARTICIPATION_COLUMNS} FROM participations WHERE id = $1${forUpdate ? " FOR UPDATE" : ""}`,
    [participationId],
  );
  return res.rows[0] ?? null;
}

async function participationGroupId(participationId: string): Promise<string> {
  const pool = getPool();
  const res = await pool.query<{ group_id: string }>(
    `SELECT group_id FROM participations WHERE id = $1`,
    [participationId],
  );
  if (!res.rows[0]) throw new ApiError("NOT_FOUND", "Participation not found");
  return res.rows[0].group_id;
}

/** Total for a quantity under one offer version; null when the offer
 *  has no final price, or when the total would exceed the per-operation
 *  cap (a stored participation must never 500 a read). */
function totalFor(offer: OfferRow | null, quantity: number): string | null {
  if (!offer) return null;
  const unitPrice = offer.unit_price_minor;
  if (unitPrice === null) return null;
  try {
    // node-pg returns BIGINT columns as STRINGS at runtime even though
    // OfferRow types them as bigint; BigInt arithmetic on a string throws
    // ("Cannot mix BigInt and other types"), which the catch below used
    // to swallow — every server-computed totalMinor came back null.
    // Coerce explicitly; BigInt() accepts both bigint and decimal string.
    const total = computeTotal(quantity, {
      unitPriceMinor: BigInt(unitPrice),
      extraPerUnitMinor: BigInt(offer.extra_per_unit_minor),
      extraPerParticipantMinor: BigInt(offer.extra_per_participant_minor),
    });
    if (total === null) return null;
    return minorToString(total);
  } catch {
    return null;
  }
}

/**
 * B02c §2 pricing validation — fail closed BEFORE any mutation commits
 * a reservation. A FINAL offer must have a computable total within the
 * per-operation cap (src/shared/money.ts computeTotal): a FINAL offer
 * with no unit price, or a total above MAX_MONEY_MINOR, is rejected
 * with VALIDATION. Non-FINAL offers have no total, so null is
 * legitimate there and this is a no-op. The read path (totalFor)
 * deliberately returns null instead of throwing, so this pre-commit
 * check is the only thing stopping an invalid FINAL total from ever
 * being stored as a reservation.
 */
function requireReservableTotal(offer: OfferRow, quantity: number): void {
  if (offer.pricing_kind !== "FINAL") return;
  try {
    const total = computeTotal(quantity, {
      unitPriceMinor: offer.unit_price_minor === null ? null : BigInt(offer.unit_price_minor),
      extraPerUnitMinor: BigInt(offer.extra_per_unit_minor),
      extraPerParticipantMinor: BigInt(offer.extra_per_participant_minor),
    });
    if (total === null) {
      throw new ApiError("VALIDATION", "A FINAL offer must have a unit price");
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError("VALIDATION", "The total exceeds the allowed per-operation cap");
  }
}

async function buildParticipationDto(
  client: PoolClient,
  part: ParticipationRow,
): Promise<ParticipationDto> {
  const group = await fetchGroupRow(client, part.group_id);
  if (!group) throw new ApiError("NOT_FOUND", "Participation not found");
  const { offer: currentOffer } = await fetchCurrentOffer(client, group);
  let pricingOffer: OfferRow | null = null;
  if (part.accepted_offer_version_id) {
    pricingOffer = await fetchOfferRow(client, part.accepted_offer_version_id);
  }
  if (!pricingOffer) pricingOffer = currentOffer;
  let title = pricingOffer?.title ?? currentOffer?.title ?? "";
  if (!title) {
    const latest = await client.query<{ title: string }>(
      `SELECT title FROM offer_versions WHERE group_id = $1 ORDER BY version_no DESC LIMIT 1`,
      [group.id],
    );
    title = latest.rows[0]?.title ?? "";
  }
  return participationDtoSchema.parse({
    id: part.id,
    groupId: part.group_id,
    groupSlug: group.public_slug,
    groupTitle: title,
    state: part.state,
    quantity: part.quantity,
    totalMinor: totalFor(pricingOffer, part.quantity),
    currency: "EGP",
    acceptedOfferVersionId: part.accepted_offer_version_id,
    acceptedAt: part.accepted_at?.toISOString() ?? null,
    waitlistedAt: part.waitlisted_at?.toISOString() ?? null,
    createdAt: part.created_at.toISOString(),
    updatedAt: part.updated_at.toISOString(),
  });
}

async function buildJoinResponse(
  client: PoolClient,
  part: ParticipationRow,
): Promise<JoinResponse> {
  const group = await fetchGroupRow(client, part.group_id);
  if (!group) throw new ApiError("NOT_FOUND", "Participation not found");
  const { offer: currentOffer } = await fetchCurrentOffer(client, group);
  let pricingOffer: OfferRow | null = null;
  if (part.accepted_offer_version_id) {
    pricingOffer = await fetchOfferRow(client, part.accepted_offer_version_id);
  }
  if (!pricingOffer) pricingOffer = currentOffer;
  return joinResponseSchema.parse({
    participationId: part.id,
    state: part.state,
    quantity: part.quantity,
    totalMinor: totalFor(pricingOffer, part.quantity),
    currency: "EGP",
    paymentRequiredNow: false,
  });
}

async function maybeThresholdReached(
  client: PoolClient,
  group: GroupRow,
  reservedBefore: number,
  reservedAfter: number,
  actorId: string,
): Promise<void> {
  if (reservedBefore < group.min_units && reservedAfter >= group.min_units) {
    await writeProductEvent(client, {
      groupId: group.id,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "threshold_reached",
      dedupeKey: `threshold_reached:${group.id}`,
      safeProperties: { minUnits: group.min_units, reservedUnits: reservedAfter },
    });
    // Outbox (same transaction): the organizer and every reserved
    // member get one MINIMUM_REACHED notification. Dedupe key is per
    // user + group, so a replayed command notifies nobody twice.
    await notifyGroupMembersInTx(client, {
      groupId: group.id,
      eventType: "MINIMUM_REACHED",
      entityId: group.id,
      deepLink: groupDeepLink(group.public_slug),
      recipientStates: ["RESERVED", "CONFIRMED"],
      includeOrganizer: true,
    });
  }
}

async function emitReservationCreated(
  client: PoolClient,
  group: GroupRow,
  part: ParticipationRow,
  offerVersionId: string,
  reservedBefore: number,
  reservedAfter: number,
  actorId: string,
): Promise<void> {
  await writeProductEvent(client, {
    groupId: group.id,
    pseudonymousActor: pseudonymousActorId(actorId),
    eventName: "reservation_created",
    dedupeKey: `reservation:${part.id}:${offerVersionId}`,
    safeProperties: { quantity: part.quantity },
  });
  await maybeThresholdReached(client, group, reservedBefore, reservedAfter, actorId);
}

/** Decide the join outcome for a FINAL offer; UNKNOWN/ESTIMATE offers
 *  always yield INTERESTED (no capacity, no total). Throws CAPACITY_FULL
 *  unless waitlistIfFull was explicitly requested. */
function decideCapacity(
  group: GroupRow,
  offer: OfferRow,
  reserved: number,
  ownExisting: number,
  quantity: number,
  waitlistIfFull: boolean,
): "RESERVED" | "INTERESTED" | "WAITLISTED" {
  if (offer.pricing_kind !== "FINAL") return "INTERESTED";
  const decision = capacityDecision(reserved, ownExisting, quantity, group.max_units, waitlistIfFull);
  if (decision === "CAPACITY_FULL") {
    throw new ApiError("CAPACITY_FULL", "Not enough capacity for the requested quantity");
  }
  return decision;
}

/* -------------------------------------------------------------- join */

export async function joinGroup(
  actor: Actor,
  groupId: string,
  body: JoinBody,
  key: string,
): Promise<JoinResponse> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const rate = await checkRateLimit(RATE_LIMITS.joinPerAccount, actorId);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many joins — try again later");
  }
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Group not found");
    // A private group is never joinable through this route — 404, never
    // leak its existence.
    if (group.visibility !== "PUBLIC_LINK") {
      throw new ApiError("NOT_FOUND", "Group not found");
    }
    const idem = await checkIdempotency(client, {
      actorId,
      command: `groups.join:${groupId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const part = await fetchParticipationRow(client, idem.resultResourceId);
      if (part) return buildJoinResponse(client, part);
    }
    // SECURITY (repair): publish enforces the MVP policy allowlist,
    // but join never re-checked it — a stored row with a disabled
    // combination (e.g. a public group with EXTERNAL_ORGANIZER, only
    // reachable via direct DB writes now that patchDraft also
    // validates) would have been joinable. Public groups are COD-only:
    // reject any other payment mode here, after the replay branch so
    // an idempotent replay is never masked by a later policy change.
    const joinPolicy = validateJoin({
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
    if (!joinPolicy.ok) {
      throw new ApiError("POLICY_DISABLED", joinPolicy.reason);
    }
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "COLLECTING") {
      throw new ApiError("INVALID_STATE", "Group is not collecting");
    }
    const { offer } = await fetchCurrentOffer(client, group);
    if (!offer || offer.id !== body.offerVersionId) {
      throw new ApiError("STALE_OFFER", "The offer has changed — refresh and retry");
    }
    // §2: a FINAL total that is missing or over the cap is rejected
    // before any join / re-join / quantity-change mutation commits.
    requireReservableTotal(offer, body.quantity);
    await storeUserContact(client, actorId, body.contactPrivate);

    const reservedBefore = await reservedUnits(client, groupId, group.current_offer_version_id);
    const existingRes = await client.query<ParticipationRow>(
      `SELECT ${PARTICIPATION_COLUMNS} FROM participations
        WHERE group_id = $1 AND user_id = $2 FOR UPDATE`,
      [groupId, actorId],
    );
    const existing = existingRes.rows[0];

    if (existing && existing.state === "REJECTED") {
      throw new ApiError("CONFLICT", "A rejected request needs a new invitation");
    }
    if (existing && existing.state === "PENDING_APPROVAL") {
      throw new ApiError("CONFLICT", "Join request is pending approval");
    }

    let part: ParticipationRow;
    let changed = true;
    if (existing && ["INTERESTED", "RESERVED", "WAITLISTED"].includes(existing.state)) {
      if (existing.quantity === body.quantity) {
        // Identical re-join: return the current state, no double count,
        // no new event.
        changed = false;
        part = existing;
      } else {
        // Quantity change on an active participation, with the same
        // per-state rules as updateQuantity (ADR-004):
        //  - INTERESTED: store the quantity, no capacity check.
        //  - RESERVED: whole-quantity re-check (else CAPACITY_FULL, or
        //    WAITLISTED when waitlistIfFull was requested); the join
        //    body carries acceptedTerms: true — explicit consent to the
        //    amended quantity and total on the current offer — so the
        //    acceptance is PRESERVED (renewed) at the new quantity.
        //    State stays RESERVED (see acceptOffer).
        //  - WAITLISTED: store the quantity, stay waitlisted; the
        //    waitlisted_at timestamp (FIFO position) is kept.
        if (existing.state === "INTERESTED") {
          await client.query(
            `UPDATE participations SET quantity = $2, updated_at = $3 WHERE id = $1`,
            [existing.id, body.quantity, locked.now],
          );
        } else if (existing.state === "RESERVED") {
          const ownExisting =
            existing.accepted_offer_version_id === group.current_offer_version_id
              ? existing.quantity
              : 0;
          const outcome = decideCapacity(
            group,
            offer,
            reservedBefore,
            ownExisting,
            body.quantity,
            body.waitlistIfFull ?? false,
          );
          if (outcome === "RESERVED") {
            // ADR-004: the join carries acceptedTerms: true — explicit
            // consent to the amended quantity and total on the current
            // offer — so the acceptance is preserved (renewed) at the
            // new quantity instead of being cleared.
            await client.query(
              `UPDATE participations
                  SET quantity = $2, accepted_offer_version_id = $3, accepted_at = $4,
                      updated_at = $4
                WHERE id = $1`,
              [existing.id, body.quantity, group.current_offer_version_id, locked.now],
            );
          } else if (outcome === "WAITLISTED") {
            await client.query(
              `UPDATE participations
                  SET state = 'WAITLISTED', quantity = $2, accepted_offer_version_id = NULL,
                      accepted_at = NULL, waitlisted_at = $3, updated_at = $3
                WHERE id = $1`,
              [existing.id, body.quantity, locked.now],
            );
          } else {
            // INTERESTED (UNKNOWN/ESTIMATE offer): store the quantity.
            await client.query(
              `UPDATE participations SET quantity = $2, updated_at = $3 WHERE id = $1`,
              [existing.id, body.quantity, locked.now],
            );
          }
        } else {
          // WAITLISTED: store the quantity, keep the FIFO timestamp.
          await client.query(
            `UPDATE participations SET quantity = $2, updated_at = $3 WHERE id = $1`,
            [existing.id, body.quantity, locked.now],
          );
        }
        part = (await fetchParticipationRow(client, existing.id)) as ParticipationRow;
      }
    } else {
      // Fresh join, or re-join after WITHDRAWN / CANCELLED / EXPIRED:
      // the same row is reused (UNIQUE(group_id, user_id)).
      const outcome = decideCapacity(
        group,
        offer,
        reservedBefore,
        0,
        body.quantity,
        body.waitlistIfFull ?? false,
      );
      const isReserved = outcome === "RESERVED";
      const isWaitlisted = outcome === "WAITLISTED";
      if (existing) {
        await client.query(
          `UPDATE participations
              SET state = $2, quantity = $3,
                  accepted_offer_version_id = $4, accepted_at = $5,
                  waitlisted_at = $6, updated_at = $7
            WHERE id = $1`,
          [
            existing.id,
            outcome,
            body.quantity,
            isReserved ? group.current_offer_version_id : null,
            isReserved ? locked.now : null,
            isWaitlisted ? locked.now : null,
            locked.now,
          ],
        );
        part = (await fetchParticipationRow(client, existing.id)) as ParticipationRow;
      } else {
        const id = randomUUID();
        await client.query(
          `INSERT INTO participations
             (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at, waitlisted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            id,
            groupId,
            actorId,
            outcome,
            body.quantity,
            isReserved ? group.current_offer_version_id : null,
            isReserved ? locked.now : null,
            isWaitlisted ? locked.now : null,
          ],
        );
        part = (await fetchParticipationRow(client, id)) as ParticipationRow;
      }
      // Public members are approved members (detail access, roster).
      await client.query(
        `INSERT INTO group_memberships (group_id, user_id, status, approved_at)
         VALUES ($1, $2, 'APPROVED', $3)
         ON CONFLICT (group_id, user_id) DO UPDATE
           SET status = 'APPROVED', approved_at = $3, revoked_at = NULL, updated_at = $3`,
        [groupId, actorId, locked.now],
      );
      if (outcome === "RESERVED") {
        const reservedAfter = await reservedUnits(client, groupId, group.current_offer_version_id);
        await emitReservationCreated(
          client,
          group,
          part,
          group.current_offer_version_id as string,
          reservedBefore,
          reservedAfter,
          actorId,
        );
      } else if (outcome === "INTERESTED") {
        await writeProductEvent(client, {
          groupId,
          pseudonymousActor: pseudonymousActorId(actorId),
          eventName: "interest_created",
          dedupeKey: `interest_created:${part.id}:${group.current_offer_version_id}`,
          safeProperties: { quantity: part.quantity },
        });
      }
    }

    if (changed) {
      await writeAudit(client, {
        groupId,
        actorId,
        action: "participation_joined",
        entityType: "participation",
        entityId: part.id,
        safeAfter: { state: part.state, quantity: part.quantity },
      });
    }
    await recordIdempotency(client, {
      actorId,
      command: `groups.join:${groupId}`,
      key,
      requestHash,
      resultCode: "201",
      resultResourceId: part.id,
    });
    return buildJoinResponse(client, part);
  });
}

/* --------------------------------------------------- approve / reject */

export async function approveParticipation(
  actor: Actor,
  participationId: string,
  body: ApproveBody,
  key: string,
): Promise<ParticipationDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const groupId = await participationGroupId(participationId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `participations.approve:${participationId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const part = await fetchParticipationRow(client, idem.resultResourceId);
      if (part) return buildParticipationDto(client, part);
    }
    // expectedRevision is on the GROUP (optimistic concurrency).
    checkRevision(group, body.expectedRevision);
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "COLLECTING") {
      throw new ApiError("INVALID_STATE", "Group is not collecting");
    }
    const part = await fetchParticipationRow(client, participationId, true);
    if (!part) throw new ApiError("NOT_FOUND", "Participation not found");
    const membershipRes = await client.query<{ status: string }>(
      `SELECT status FROM group_memberships WHERE group_id = $1 AND user_id = $2 FOR UPDATE`,
      [groupId, part.user_id],
    );
    const membership = membershipRes.rows[0]?.status ?? null;
    if (part.state !== "PENDING_APPROVAL" || membership !== "PENDING") {
      throw new ApiError("INVALID_STATE", "Participation is not pending approval");
    }
    const { offer } = await fetchCurrentOffer(client, group);
    if (!offer) throw new ApiError("INVALID_STATE", "Group has no offer");

    // §2: approving a PENDING_APPROVAL reserves it — reject a missing
    // or over-cap FINAL total before the reservation commits.
    requireReservableTotal(offer, part.quantity);
    const reservedBefore = await reservedUnits(client, groupId, group.current_offer_version_id);
    let newState: "RESERVED" | "INTERESTED" | "WAITLISTED";
    if (offer.pricing_kind !== "FINAL") {
      newState = "INTERESTED";
    } else {
      const decision = capacityDecision(
        reservedBefore,
        0,
        part.quantity,
        group.max_units,
        false,
      );
      newState = decision === "RESERVED" ? "RESERVED" : "WAITLISTED";
    }
    const isReserved = newState === "RESERVED";
    await client.query(
      `UPDATE participations
          SET state = $2, accepted_offer_version_id = $3, accepted_at = $4,
              waitlisted_at = $5, updated_at = $6
        WHERE id = $1`,
      [
        part.id,
        newState,
        isReserved ? group.current_offer_version_id : null,
        isReserved ? locked.now : null,
        newState === "WAITLISTED" ? locked.now : null,
        locked.now,
      ],
    );
    await client.query(
      `UPDATE group_memberships SET status = 'APPROVED', approved_at = $3, updated_at = $3
        WHERE group_id = $1 AND user_id = $2`,
      [groupId, part.user_id, locked.now],
    );
    const updated = (await fetchParticipationRow(client, part.id)) as ParticipationRow;
    if (isReserved) {
      const reservedAfter = await reservedUnits(client, groupId, group.current_offer_version_id);
      await emitReservationCreated(
        client,
        group,
        updated,
        group.current_offer_version_id as string,
        reservedBefore,
        reservedAfter,
        actorId,
      );
    } else if (newState === "INTERESTED") {
      await writeProductEvent(client, {
        groupId,
        pseudonymousActor: pseudonymousActorId(actorId),
        eventName: "interest_created",
        dedupeKey: `interest_created:${part.id}:${group.current_offer_version_id}`,
        safeProperties: { quantity: part.quantity },
      });
    }
    // Outbox (same transaction): the approved member is notified once.
    // Dedupe key is per user + participation, so a replayed approve
    // notifies nobody twice.
    await createNotificationInTx(client, {
      userId: part.user_id,
      eventType: "MEMBERSHIP_APPROVED",
      entityId: part.id,
      groupId,
      participationId: part.id,
      deepLink: groupDeepLink(group.public_slug),
    });
    await writeAudit(client, {
      groupId,
      actorId,
      action: "participation_approved",
      entityType: "participation",
      entityId: part.id,
      safeAfter: { state: newState, quantity: part.quantity },
    });
    await recordIdempotency(client, {
      actorId,
      command: `participations.approve:${participationId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: part.id,
    });
    return buildParticipationDto(client, updated);
  });
}

export async function rejectParticipation(
  actor: Actor,
  participationId: string,
  body: RejectBody,
  key: string,
): Promise<ParticipationDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const groupId = await participationGroupId(participationId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `participations.reject:${participationId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const part = await fetchParticipationRow(client, idem.resultResourceId);
      if (part) return buildParticipationDto(client, part);
    }
    const part = await fetchParticipationRow(client, participationId, true);
    if (!part) throw new ApiError("NOT_FOUND", "Participation not found");
    if (part.state !== "PENDING_APPROVAL") {
      throw new ApiError("INVALID_STATE", "Participation is not pending approval");
    }
    await client.query(
      `UPDATE participations SET state = 'REJECTED', updated_at = $2 WHERE id = $1`,
      [part.id, locked.now],
    );
    await client.query(
      `UPDATE group_memberships SET status = 'REVOKED', revoked_at = $3, updated_at = $3
        WHERE group_id = $1 AND user_id = $2`,
      [groupId, part.user_id, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "participation_rejected",
      entityType: "participation",
      entityId: part.id,
      reasonCode: body.reasonCode,
      safeAfter: { state: "REJECTED" },
    });
    await recordIdempotency(client, {
      actorId,
      command: `participations.reject:${participationId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: part.id,
    });
    const updated = (await fetchParticipationRow(client, part.id)) as ParticipationRow;
    return buildParticipationDto(client, updated);
  });
}

/* ------------------------------------------- membership revocation */

/**
 * Revoke a member's membership (B02c §5, ADR-005) — the explicit,
 * authorized membership management operation. Owner-only, under the
 * group lock, idempotent by key and by outcome.
 *
 * WHY REVOCATION, NOT A NEW SUSPENSION STATE: revocation + re-admission
 * (fresh invitation for private groups, re-join for public ones) already
 * covers temporary removal, and account suspension + group suspension
 * cover the temporary axes. A SUSPENDED membership state would be
 * redundant — every gate would treat it exactly like REVOKED for
 * current-offer access. The decision is documented in ADR-005.
 *
 * EFFECT: membership PENDING/APPROVED -> REVOKED (revoked_at stamped;
 * the row and its audit history are NEVER deleted). A live
 * participation (PENDING_APPROVAL / INTERESTED / RESERVED / WAITLISTED
 * / CONFIRMED) is cancelled with it — otherwise a revoked member's
 * reservation would keep consuming capacity and could be executed
 * into an order they can no longer see. Live confirmations are
 * invalidated (history preserved, invalidated_at set), exactly as a
 * withdrawal does. The member is notified (MEMBERSHIP_REVOKED).
 *
 * POST-EXECUTION GUARD (rules 4–5): revocation is REFUSED (CONFLICT,
 * nothing changes) while the member is part of an executed order or
 * holds a live payment obligation / open dispute — an ORDERED
 * participation, any fulfillment item, any non-VOIDED payment record,
 * a live confirmation in an EXECUTED round, or an OPEN/REVIEWING
 * abuse report on the group. Revocation must never silently erase an
 * executed order, a payment obligation or a receipt dispute, and an
 * organizer must not be able to cut an executed member out after the
 * fact. A member in that position can only leave the group through
 * the fulfillment / payment-dispute flows, never through revocation.
 *
 * NOT a commercial write: no assertGroupWritable — revocation stays
 * available while the group is suspended (suspension blocks
 * commercial writes, not membership moderation). It is also allowed
 * in any lifecycle: a terminal group keeps its membership history,
 * and revoking a member of a cancelled group is a no-op on access
 * but still a recorded, audited moderation act. The organizer cannot
 * revoke their own membership. Re-admission after revocation is a
 * fresh invitation (private) or re-join (public); redeemInvitation
 * accepts a CANCELLED participation row for exactly that path.
 */
export async function revokeMembership(
  actor: Actor,
  groupId: string,
  targetUserId: string,
  body: RevokeMembershipBody,
  key: string,
): Promise<MembershipDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash({ ...body, targetUserId });
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `memberships.revoke:${groupId}:${targetUserId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await client.query<{
        status: string;
        revoked_at: Date | null;
      }>(
        `SELECT status, revoked_at FROM group_memberships WHERE id = $1`,
        [idem.resultResourceId],
      );
      const row = replayed.rows[0];
      if (row) {
        const partRes = await client.query<{ state: string }>(
          `SELECT state FROM participations WHERE group_id = $1 AND user_id = $2`,
          [groupId, targetUserId],
        );
        return membershipDtoSchema.parse({
          groupId,
          userId: targetUserId,
          status: row.status,
          revokedAt: row.revoked_at?.toISOString() ?? null,
          participationState: partRes.rows[0]?.state ?? null,
        });
      }
    }
    checkRevision(group, body.expectedRevision);
    if (targetUserId === group.owner_id) {
      throw new ApiError("CONFLICT", "The organizer cannot revoke their own membership");
    }
    const membershipRes = await client.query<{
      id: string;
      status: string;
      revoked_at: Date | null;
    }>(
      `SELECT id, status, revoked_at FROM group_memberships
        WHERE group_id = $1 AND user_id = $2 FOR UPDATE`,
      [groupId, targetUserId],
    );
    const membership = membershipRes.rows[0];
    if (!membership) {
      throw new ApiError("NOT_FOUND", "Membership not found");
    }
    const partRes = await client.query<ParticipationRow>(
      `SELECT ${PARTICIPATION_COLUMNS} FROM participations
        WHERE group_id = $1 AND user_id = $2 FOR UPDATE`,
      [groupId, targetUserId],
    );
    const part = partRes.rows[0] ?? null;
    // Already revoked: idempotent by outcome — return the current
    // state (and record the key, so a replay is consistent).
    if (membership.status === "REVOKED") {
      await recordIdempotency(client, {
        actorId,
        command: `memberships.revoke:${groupId}:${targetUserId}`,
        key,
        requestHash,
        resultCode: "200",
        resultResourceId: membership.id,
      });
      return membershipDtoSchema.parse({
        groupId,
        userId: targetUserId,
        status: "REVOKED",
        revokedAt: membership.revoked_at?.toISOString() ?? null,
        participationState: part?.state ?? null,
      });
    }
    if (membership.status !== "APPROVED" && membership.status !== "PENDING") {
      throw new ApiError("INVALID_STATE", "Membership cannot be revoked in its current state");
    }

    // Post-execution guard — every check re-reads live rows under the
    // group lock; a refusal changes nothing.
    const guardChecks: Array<{ sql: string; label: string }> = [
      {
        sql: `SELECT 1 FROM participations WHERE group_id = $1 AND user_id = $2 AND state = 'ORDERED'`,
        label: "the member is part of an executed order",
      },
      {
        sql: `SELECT 1 FROM fulfillment_items fi
                JOIN participations p ON p.id = fi.participation_id
               WHERE p.group_id = $1 AND p.user_id = $2`,
        label: "the member has a fulfillment item in an executed order",
      },
      {
        sql: `SELECT 1 FROM external_payment_records r
                JOIN participations p ON p.id = r.participation_id
               WHERE p.group_id = $1 AND p.user_id = $2 AND r.state <> 'VOIDED'`,
        label: "the member has a live payment record",
      },
      {
        sql: `SELECT 1 FROM confirmations c
                JOIN confirmation_rounds r ON r.id = c.round_id
                JOIN participations p ON p.id = c.participation_id
               WHERE c.group_id = $1 AND p.user_id = $2
                 AND c.invalidated_at IS NULL AND r.status = 'EXECUTED'`,
        label: "the member has a live confirmation in an executed round",
      },
      {
        sql: `SELECT 1 FROM abuse_reports
               WHERE group_id = $1 AND reporter_id = $2
                 AND state IN ('OPEN', 'REVIEWING')`,
        label: "the member has an open abuse report on this group",
      },
    ];
    for (const check of guardChecks) {
      const hit = await client.query(check.sql, [groupId, targetUserId]);
      if (hit.rows.length > 0) {
        throw new ApiError(
          "CONFLICT",
          `Membership cannot be revoked while ${check.label}`,
        );
      }
    }

    const participationBefore = part?.state ?? null;
    const liveParticipation =
      part &&
      ["PENDING_APPROVAL", "INTERESTED", "RESERVED", "WAITLISTED", "CONFIRMED"].includes(
        part.state,
      )
        ? part
        : null;
    await client.query(
      `UPDATE group_memberships SET status = 'REVOKED', revoked_at = $3, updated_at = $3
        WHERE group_id = $1 AND user_id = $2`,
      [groupId, targetUserId, locked.now],
    );
    if (liveParticipation) {
      await client.query(
        `UPDATE participations
            SET state = 'CANCELLED', accepted_offer_version_id = NULL, accepted_at = NULL,
                waitlisted_at = NULL, updated_at = $2
          WHERE id = $1`,
        [liveParticipation.id, locked.now],
      );
      // A cancelled live participation must never execute from a stale
      // confirmation: invalidate it (history preserved).
      await client.query(
        `UPDATE confirmations SET invalidated_at = $2
          WHERE participation_id = $1 AND invalidated_at IS NULL`,
        [liveParticipation.id, locked.now],
      );
    }
    await writeAudit(client, {
      groupId,
      actorId,
      action: "membership_revoked",
      entityType: "membership",
      entityId: membership.id,
      safeBefore: { status: membership.status, participationState: participationBefore },
      safeAfter: {
        status: "REVOKED",
        participationState: liveParticipation ? "CANCELLED" : participationBefore,
        reason: body.reason,
      },
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "membership_revoked",
      // No stable dedupe key: the transition itself is the event, and
      // the idempotency replay branch above returns before any side
      // effect, so a replayed command can never emit twice.
      dedupeKey: null,
      safeProperties: { participationCancelled: liveParticipation !== null },
    });
    // The revoked member is told, not silently cut off: the deep link
    // goes to their own reservations (own history survives revocation).
    await createNotificationInTx(client, {
      userId: targetUserId,
      eventType: "MEMBERSHIP_REVOKED",
      entityId: groupId,
      groupId,
      participationId: part?.id ?? null,
      deepLink: part ? reservationDeepLink(part.id) : "/my-reservations",
    });
    await recordIdempotency(client, {
      actorId,
      command: `memberships.revoke:${groupId}:${targetUserId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: membership.id,
    });
    const updatedPart = part
      ? await fetchParticipationRow(client, part.id)
      : null;
    return membershipDtoSchema.parse({
      groupId,
      userId: targetUserId,
      status: "REVOKED",
      revokedAt: locked.now.toISOString(),
      participationState: updatedPart?.state ?? null,
    });
  });
}

/* ------------------------------------------------- quantity / accept */

/**
 * Quantity amendment (B02 integrated repair, ADR-004) — SUPERSEDES the
 * old B01 rule that a quantity change silently cleared acceptance.
 *
 * Single explicit step: the participant consents to the amended
 * quantity AND the server-recalculated total on the CURRENT offer
 * version (offerVersionId + amendmentConsent: true, both enforced
 * here and by the route schema — never UI-only). With consent, a
 * RESERVED participation keeps (renews) its acceptance on the current
 * offer at the new quantity, and its units keep counting in group
 * progress via reservedUnits(). Money is recalculated server-side.
 *
 *  - INTERESTED / WAITLISTED: quantity is stored, state and FIFO
 *    position are kept; they never become reservations implicitly.
 *  - An unaccepted offer is never restored without this consent.
 *  - A failed amendment changes nothing: every validation runs
 *    before any UPDATE, inside the group-locked transaction.
 *  - CONFIRMED participations live in CONFIRMING groups, so the
 *    COLLECTING-only rule rejects them in the normal flow; if a live
 *    final confirmation exists anyway (inconsistent state), it is
 *    invalidated here and the participation demotes to RESERVED —
 *    an obsolete final confirmation is never preserved after a
 *    quantity or agreement change.
 */
export async function updateQuantity(
  actor: Actor,
  participationId: string,
  body: QuantityBody,
  key: string,
): Promise<ParticipationDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const groupId = await participationGroupId(participationId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    const part = await fetchParticipationRow(client, participationId, true);
    if (!part || part.user_id !== actorId) {
      throw new ApiError("NOT_FOUND", "Participation not found");
    }
    // B02c §5 rule 7: membership is rechecked on every protected
    // action, inside the lock, BEFORE the idempotency replay — a
    // replay after revocation is refused, never served from the old
    // result.
    await requireActiveMembership(client, groupId, actorId);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `participations.quantity:${participationId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchParticipationRow(client, idem.resultResourceId);
      if (replayed) return buildParticipationDto(client, replayed);
    }
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "COLLECTING") {
      throw new ApiError("INVALID_STATE", "Quantity cannot change in the current state");
    }
    if (body.offerVersionId !== group.current_offer_version_id) {
      throw new ApiError("STALE_OFFER", "The offer has changed — refresh and retry");
    }
    // Explicit amendment consent is a server-side requirement, not a
    // UI checkbox: the route schema enforces amendmentConsent: true,
    // and this check fails closed for any direct caller that omits it.
    if (
      (body as { amendmentConsent?: unknown }).amendmentConsent !== true
    ) {
      throw new ApiError("VALIDATION", "Amendment consent is required");
    }
    if (part.quantity === body.quantity) {
      await recordIdempotency(client, {
        actorId,
        command: `participations.quantity:${participationId}`,
        key,
        requestHash,
        resultCode: "200",
        resultResourceId: part.id,
      });
      return buildParticipationDto(client, part);
    }
    const { offer } = await fetchCurrentOffer(client, group);
    if (!offer) throw new ApiError("STALE_OFFER", "The offer has changed — refresh and retry");
    // §2: a null total on a FINAL offer is not a valid amendment, and
    // an over-cap amended total is rejected before any UPDATE commits.
    requireReservableTotal(offer, body.quantity);
    // Defensive invariant: never preserve an obsolete final
    // confirmation after a quantity change. History is preserved —
    // confirmations are stamped invalidated_at, never deleted.
    const liveConfirmation = await client.query<{ id: string }>(
      `SELECT id FROM confirmations WHERE participation_id = $1 AND invalidated_at IS NULL`,
      [part.id],
    );
    const hadLiveConfirmation = liveConfirmation.rows.length > 0;
    if (hadLiveConfirmation) {
      await client.query(
        `UPDATE confirmations SET invalidated_at = $2
          WHERE participation_id = $1 AND invalidated_at IS NULL`,
        [part.id, locked.now],
      );
    }
    // A CONFIRMED participation in a COLLECTING group is inconsistent
    // (reopen / round expiry demote CONFIRMED → RESERVED); after the
    // invalidation above it amends as RESERVED.
    const effectiveState = part.state === "CONFIRMED" ? "RESERVED" : part.state;
    const acceptedOfferBefore = part.accepted_offer_version_id
      ? await fetchOfferRow(client, part.accepted_offer_version_id)
      : null;
    const totalBefore = totalFor(acceptedOfferBefore ?? offer, part.quantity);
    if (effectiveState === "INTERESTED") {
      // Store the quantity; no capacity is consumed and no acceptance
      // is created — interest never becomes a reservation implicitly.
      await client.query(
        `UPDATE participations SET quantity = $2, updated_at = $3 WHERE id = $1`,
        [part.id, body.quantity, locked.now],
      );
    } else if (effectiveState === "RESERVED") {
      const reservedBefore = await reservedUnits(client, groupId, group.current_offer_version_id);
      const ownExisting =
        part.accepted_offer_version_id === group.current_offer_version_id ? part.quantity : 0;
      const decision = capacityDecision(
        reservedBefore,
        ownExisting,
        body.quantity,
        group.max_units,
        false,
      );
      if (decision === "CAPACITY_FULL") {
        throw new ApiError("CAPACITY_FULL", "Not enough capacity for the requested quantity");
      }
      // Amendment with explicit consent on the current FINAL offer:
      // the acceptance is PRESERVED (renewed) at the amended
      // quantity — the participant consented to the new quantity and
      // the server-recalculated total. A non-FINAL offer has no
      // acceptance to preserve, so the stored acceptance is kept
      // exactly as it was.
      const acceptsNow = offer.pricing_kind === "FINAL";
      await client.query(
        `UPDATE participations
            SET state = 'RESERVED', quantity = $2,
                accepted_offer_version_id = $3, accepted_at = $4, updated_at = $5
          WHERE id = $1`,
        [
          part.id,
          body.quantity,
          acceptsNow ? group.current_offer_version_id : part.accepted_offer_version_id,
          acceptsNow ? locked.now : part.accepted_at,
          locked.now,
        ],
      );
      const reservedAfter = await reservedUnits(client, groupId, group.current_offer_version_id);
      await maybeThresholdReached(client, group, reservedBefore, reservedAfter, actorId);
    } else if (effectiveState === "WAITLISTED") {
      // Store the quantity; stay waitlisted (FIFO position is kept).
      // A waitlisted quantity never becomes a reservation implicitly.
      await client.query(
        `UPDATE participations SET quantity = $2, updated_at = $3 WHERE id = $1`,
        [part.id, body.quantity, locked.now],
      );
    } else {
      throw new ApiError("INVALID_STATE", "Quantity cannot change in the current state");
    }
    const updated = (await fetchParticipationRow(client, part.id)) as ParticipationRow;
    await writeAudit(client, {
      groupId,
      actorId,
      action: "participation_quantity_amended",
      entityType: "participation",
      entityId: part.id,
      safeBefore: {
        state: part.state,
        quantity: part.quantity,
        acceptedOfferVersionId: part.accepted_offer_version_id,
        totalMinor: totalBefore,
      },
      safeAfter: {
        state: updated.state,
        quantity: updated.quantity,
        acceptedOfferVersionId: updated.accepted_offer_version_id,
        totalMinor: totalFor(offer, updated.quantity),
        amendmentConsent: true,
        confirmationInvalidated: hadLiveConfirmation,
      },
    });
    await recordIdempotency(client, {
      actorId,
      command: `participations.quantity:${participationId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: part.id,
    });
    return buildParticipationDto(client, updated);
  });
}

export async function acceptOffer(
  actor: Actor,
  participationId: string,
  body: AcceptOfferBody,
  key: string,
): Promise<ParticipationDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const groupId = await participationGroupId(participationId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    const part = await fetchParticipationRow(client, participationId, true);
    if (!part || part.user_id !== actorId) {
      throw new ApiError("NOT_FOUND", "Participation not found");
    }
    // B02c §5 rule 7: membership recheck, inside the lock, before the
    // idempotency replay (see updateQuantity).
    await requireActiveMembership(client, groupId, actorId);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `participations.acceptOffer:${participationId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchParticipationRow(client, idem.resultResourceId);
      if (replayed) return buildParticipationDto(client, replayed);
    }
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "COLLECTING") {
      throw new ApiError("INVALID_STATE", "Offer cannot be accepted in the current state");
    }
    if (body.offerVersionId !== group.current_offer_version_id) {
      throw new ApiError("STALE_OFFER", "The offer has changed — refresh and retry");
    }
    const { offer } = await fetchCurrentOffer(client, group);
    if (!offer) throw new ApiError("STALE_OFFER", "The offer has changed — refresh and retry");
    if (offer.pricing_kind !== "FINAL") {
      throw new ApiError("INVALID_STATE", "Only a FINAL offer can be accepted");
    }
    if (
      part.accepted_offer_version_id === group.current_offer_version_id &&
      part.accepted_at
    ) {
      // Already accepted the current offer — nothing to do.
      await recordIdempotency(client, {
        actorId,
        command: `participations.acceptOffer:${participationId}`,
        key,
        requestHash,
        resultCode: "200",
        resultResourceId: part.id,
      });
      return buildParticipationDto(client, part);
    }
    if (part.state !== "INTERESTED" && part.state !== "RESERVED") {
      throw new ApiError("INVALID_STATE", "Offer cannot be accepted in the current state");
    }
    // Capacity re-check: neither INTERESTED nor a RESERVED row with a
    // stale/missing acceptance currently consumes capacity.
    const reservedBefore = await reservedUnits(client, groupId, group.current_offer_version_id);
    const decision = capacityDecision(
      reservedBefore,
      0,
      part.quantity,
      group.max_units,
      false,
    );
    if (decision === "CAPACITY_FULL") {
      throw new ApiError("CAPACITY_FULL", "Not enough capacity for the requested quantity");
    }
    await client.query(
      `UPDATE participations
          SET state = 'RESERVED', accepted_offer_version_id = $2, accepted_at = $3,
              waitlisted_at = NULL, updated_at = $3
        WHERE id = $1`,
      [part.id, group.current_offer_version_id, locked.now],
    );
    const updated = (await fetchParticipationRow(client, part.id)) as ParticipationRow;
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "offer_accepted",
      dedupeKey: `offer_accepted:${part.id}:${group.current_offer_version_id}`,
      safeProperties: { quantity: part.quantity },
    });
    const reservedAfter = await reservedUnits(client, groupId, group.current_offer_version_id);
    await maybeThresholdReached(client, group, reservedBefore, reservedAfter, actorId);
    await writeAudit(client, {
      groupId,
      actorId,
      action: "participation_offer_accepted",
      entityType: "participation",
      entityId: part.id,
      safeAfter: { state: "RESERVED", acceptedOfferVersionId: group.current_offer_version_id },
    });
    await recordIdempotency(client, {
      actorId,
      command: `participations.acceptOffer:${participationId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: part.id,
    });
    return buildParticipationDto(client, updated);
  });
}

/* ------------------------------------------------ withdraw / promote */

export async function withdrawParticipation(
  actor: Actor,
  participationId: string,
  key: string,
): Promise<ParticipationDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const groupId = await participationGroupId(participationId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash({ participationId });
  return withGroupLockChecked(groupId, async (client, locked) => {
    const part = await fetchParticipationRow(client, participationId, true);
    if (!part || part.user_id !== actorId) {
      throw new ApiError("NOT_FOUND", "Participation not found");
    }
    const idem = await checkIdempotency(client, {
      actorId,
      command: `participations.withdraw:${participationId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchParticipationRow(client, idem.resultResourceId);
      if (replayed) return buildParticipationDto(client, replayed);
    }
    // Withdrawal is a cancellation, not a commercial write: it is
    // allowed even while the group is suspended. B01 has no ORDERED
    // groups, so it is always allowed in the states below.
    if (!["INTERESTED", "RESERVED", "WAITLISTED", "CONFIRMED"].includes(part.state)) {
      throw new ApiError("INVALID_STATE", "Participation cannot be withdrawn in its current state");
    }
    const wasReserved = part.state === "RESERVED" || part.state === "CONFIRMED";
    await client.query(
      `UPDATE participations
          SET state = 'WITHDRAWN', accepted_offer_version_id = NULL, accepted_at = NULL,
              waitlisted_at = NULL, updated_at = $2
        WHERE id = $1`,
      [part.id, locked.now],
    );
    // B02: withdrawing a CONFIRMED participation invalidates its live
    // confirmation (history preserved, invalidated_at set) so the
    // confirmed count drops with the withdrawal — a withdrawn member
    // can never be executed from a stale confirmation.
    if (part.state === "CONFIRMED") {
      await client.query(
        `UPDATE confirmations SET invalidated_at = $2
          WHERE participation_id = $1 AND invalidated_at IS NULL`,
        [part.id, locked.now],
      );
    }
    if (wasReserved) {
      await writeProductEvent(client, {
        groupId,
        pseudonymousActor: pseudonymousActorId(actorId),
        eventName: "reservation_cancelled",
        dedupeKey: `reservation_cancelled:${part.id}`,
        safeProperties: { quantity: part.quantity },
      });
    }
    // Membership is untouched: re-join stays possible.
    await writeAudit(client, {
      groupId,
      actorId,
      action: "participation_withdrawn",
      entityType: "participation",
      entityId: part.id,
      safeBefore: { state: part.state },
      safeAfter: { state: "WITHDRAWN" },
    });
    await recordIdempotency(client, {
      actorId,
      command: `participations.withdraw:${participationId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: part.id,
    });
    const updated = (await fetchParticipationRow(client, part.id)) as ParticipationRow;
    return buildParticipationDto(client, updated);
  });
}

export async function promoteParticipation(
  actor: Actor,
  participationId: string,
  body: PromoteBody,
  key: string,
): Promise<ParticipationDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const groupId = await participationGroupId(participationId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `participations.promote:${participationId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchParticipationRow(client, idem.resultResourceId);
      if (replayed) return buildParticipationDto(client, replayed);
    }
    checkRevision(group, body.expectedRevision);
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "COLLECTING") {
      throw new ApiError("INVALID_STATE", "Group is not collecting");
    }
    const part = await fetchParticipationRow(client, participationId, true);
    if (!part) throw new ApiError("NOT_FOUND", "Participation not found");
    if (part.state !== "WAITLISTED") {
      throw new ApiError("INVALID_STATE", "Only a waitlisted participation can be promoted");
    }
    // §2: promotion reserves the waitlisted quantity under the current
    // offer — reject a missing or over-cap FINAL total before it commits.
    const { offer } = await fetchCurrentOffer(client, group);
    if (!offer) throw new ApiError("INVALID_STATE", "Group has no offer");
    requireReservableTotal(offer, part.quantity);
    // FIFO: an earlier waitlisted request must be promoted first. Any
    // earlier WAITLISTED row — earlier waitlisted_at, or the same
    // timestamp with a smaller id — blocks this promotion.
    const earlier = await client.query<{ id: string }>(
      `SELECT id FROM participations
        WHERE group_id = $1 AND state = 'WAITLISTED'
          AND (waitlisted_at < $2 OR (waitlisted_at = $2 AND id < $3))
        ORDER BY waitlisted_at ASC, id ASC LIMIT 1`,
      [groupId, part.waitlisted_at, part.id],
    );
    if (earlier.rows.length > 0) {
      throw new ApiError(
        "CONFLICT",
        "An earlier waitlisted request must be promoted first",
      );
    }
    // Whole quantity must fit the current capacity.
    const reservedBefore = await reservedUnits(client, groupId, group.current_offer_version_id);
    const decision = capacityDecision(reservedBefore, 0, part.quantity, group.max_units, false);
    if (decision === "CAPACITY_FULL") {
      throw new ApiError("CAPACITY_FULL", "Not enough capacity for the requested quantity");
    }
    // The participant originally requested this quantity for this
    // offer; promotion reserves it under the current offer. Their own
    // confirmation step is the B02 confirmation round.
    await client.query(
      `UPDATE participations
          SET state = 'RESERVED', accepted_offer_version_id = $2, accepted_at = $3,
              waitlisted_at = NULL, updated_at = $3
        WHERE id = $1`,
      [part.id, group.current_offer_version_id, locked.now],
    );
    const updated = (await fetchParticipationRow(client, part.id)) as ParticipationRow;
    const reservedAfter = await reservedUnits(client, groupId, group.current_offer_version_id);
    await emitReservationCreated(
      client,
      group,
      updated,
      group.current_offer_version_id as string,
      reservedBefore,
      reservedAfter,
      actorId,
    );
    // Outbox (same transaction): the promoted member is notified once.
    await createNotificationInTx(client, {
      userId: part.user_id,
      eventType: "WAITLIST_PROMOTED",
      entityId: part.id,
      groupId,
      participationId: part.id,
      deepLink: reservationDeepLink(part.id),
    });
    await writeAudit(client, {
      groupId,
      actorId,
      action: "participation_promoted",
      entityType: "participation",
      entityId: part.id,
      safeAfter: { state: "RESERVED", quantity: part.quantity },
    });
    await recordIdempotency(client, {
      actorId,
      command: `participations.promote:${participationId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: part.id,
    });
    return buildParticipationDto(client, updated);
  });
}

/* ------------------------------------------------------ roster / self */

export async function listParticipants(
  actor: Actor,
  groupId: string,
  params: PageParams,
  state?: string,
): Promise<{ data: RosterItem[]; page: { nextCursor: string | null } }> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  if (state !== undefined && !(PARTICIPATION_STATES as readonly string[]).includes(state)) {
    throw new ApiError("VALIDATION", "state is not a valid participation state");
  }
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Group not found");
    if (group.owner_id !== actorId) {
      throw new ApiError("NOT_FOUND", "Group not found");
    }
    const cursor = params.cursor;
    const values: unknown[] = [groupId];
    let where = `p.group_id = $1`;
    if (state !== undefined) {
      values.push(state);
      where += ` AND p.state = $${values.length}`;
    }
    if (cursor) {
      values.push(new Date(cursor.createdAt), cursor.id);
      where += ` AND (p.created_at < $${values.length - 1} OR (p.created_at = $${values.length - 1} AND p.id < $${values.length}))`;
    }
    const limit = params.limit + 1;
    values.push(limit);
    const res = await client.query<{
      id: string;
      user_id: string;
      display_name: string;
      state: string;
      quantity: number;
      accepted_offer_version_id: string | null;
      contact_private: string | null;
      waitlisted_at: Date | null;
      created_at: Date;
    }>(
      `SELECT p.id, p.user_id, u.display_name, p.state, p.quantity,
              p.accepted_offer_version_id, u.contact_private, p.waitlisted_at, p.created_at
         FROM participations p
         JOIN users u ON u.id = p.user_id
        WHERE ${where}
        ORDER BY p.created_at DESC, p.id DESC
        LIMIT $${values.length}`,
      values,
    );
    const hasMore = res.rows.length > params.limit;
    const rows = hasMore ? res.rows.slice(0, params.limit) : res.rows;
    const { offer: currentOffer } = await fetchCurrentOffer(client, group);
    const offerCache = new Map<string, OfferRow | null>();
    const offerFor = async (offerId: string | null): Promise<OfferRow | null> => {
      if (!offerId) return currentOffer;
      if (!offerCache.has(offerId)) {
        offerCache.set(offerId, await fetchOfferRow(client, offerId));
      }
      return offerCache.get(offerId) ?? currentOffer;
    };
    const data: RosterItem[] = [];
    for (const row of rows) {
      const pricingOffer = await offerFor(row.accepted_offer_version_id);
      // contactPrivate is decrypted ONLY for the owner. A decryption
      // failure (missing key) yields null for that field, never an
      // error to the owner.
      let contactPrivate: string | null = null;
      if (row.contact_private) {
        try {
          contactPrivate = decryptContact(row.contact_private, row.user_id, "contact_private");
        } catch {
          contactPrivate = null;
        }
      }
      data.push(
        rosterItemSchema.parse({
          id: row.id,
          userId: row.user_id,
          displayName: row.display_name,
          state: row.state,
          quantity: row.quantity,
          totalMinor: totalFor(pricingOffer, row.quantity),
          acceptedOfferVersionId: row.accepted_offer_version_id,
          contactPrivate,
          waitlistedAt: row.waitlisted_at?.toISOString() ?? null,
          createdAt: row.created_at.toISOString(),
        }),
      );
    }
    const nextCursor = hasMore
      ? encodeCursor({ createdAt: rows[rows.length - 1].created_at, id: rows[rows.length - 1].id })
      : null;
    return { data, page: { nextCursor } };
  } finally {
    client.release();
  }
}

export async function getMyParticipation(
  actor: Actor,
  participationId: string,
): Promise<ParticipationDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const client = await pool.connect();
  try {
    const part = await fetchParticipationRow(client, participationId);
    if (!part || part.user_id !== actorId) {
      throw new ApiError("NOT_FOUND", "Participation not found");
    }
    return buildParticipationDto(client, part);
  } finally {
    client.release();
  }
}

/** The actor's OWN participation in one group, if any — the row the
 *  group page renders as the "your current reservation" card on fresh
 *  load (B02 repair, workstream 4). Returns null when the actor holds
 *  no participation in the group; never another participant's row.
 *  Callers pass only verified, non-suspended actors — guests and
 *  suspended accounts get no participation, so they never reach here. */
export async function getMyParticipationForGroup(
  actor: Actor,
  groupId: string,
): Promise<ParticipationDto | null> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const client = await pool.connect();
  try {
    const res = await client.query<ParticipationRow>(
      `SELECT id, group_id, user_id, state, quantity, accepted_offer_version_id,
              accepted_at, waitlisted_at, created_at, updated_at
         FROM participations WHERE group_id = $1 AND user_id = $2 LIMIT 1`,
      [groupId, actorId],
    );
    const part = res.rows[0] ?? null;
    if (!part) return null;
    return buildParticipationDto(client, part);
  } finally {
    client.release();
  }
}

/** The actor's OWN participations, newest first (max 50). Read-only,
 *  filtered by actor — never another participant's rows. The current
 *  offer version id rides along so the UI can flag "a new offer needs
 *  your acceptance" without a second query. */
export async function listMyParticipations(actor: Actor): Promise<MyParticipationSummary[]> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const res = await pool.query<{
    id: string;
    group_id: string;
    group_slug: string;
    group_title: string | null;
    state: string;
    quantity: number;
    accepted_offer_version_id: string | null;
    current_offer_version_id: string | null;
    collection_deadline: Date;
    created_at: Date;
  }>(
    `SELECT p.id, p.group_id, g.public_slug AS group_slug,
            o.title AS group_title, p.state, p.quantity,
            p.accepted_offer_version_id, g.current_offer_version_id,
            g.collection_deadline, p.created_at
       FROM participations p
       JOIN groups g ON g.id = p.group_id
       LEFT JOIN offer_versions o
         ON o.group_id = g.id
        AND o.id = COALESCE(p.accepted_offer_version_id, g.current_offer_version_id)
      WHERE p.user_id = $1
      ORDER BY p.created_at DESC
      LIMIT 50`,
    [actorId],
  );
  return res.rows.map((r) =>
    myParticipationSummarySchema.parse({
      id: r.id,
      groupId: r.group_id,
      groupSlug: r.group_slug,
      groupTitle: r.group_title,
      state: r.state,
      quantity: r.quantity,
      acceptedOfferVersionId: r.accepted_offer_version_id,
      currentOfferVersionId: r.current_offer_version_id,
      collectionDeadline: r.collection_deadline.toISOString(),
      createdAt: r.created_at.toISOString(),
    }),
  );
}
