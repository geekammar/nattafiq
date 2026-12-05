/**
 * Commitment service — B02 workstream A.
 *
 * Owns: confirmation rounds (open / reopen), participant confirmation,
 * and the confirmation-status read the organizer dashboard and the
 * participant's reservation page use.
 *
 * Rules (Database Design §4, Technical Design §5):
 *  - Every sensitive write locks the group row FIRST (withGroupLock),
 *    then reads clock_timestamp() after the lock; ordered access
 *    group → participation → round → records. No network calls inside
 *    a transaction. Audit + product events inside the same transaction.
 *  - expireGroupIfDue(groupId) runs FIRST (its own committed
 *    transaction): a round whose deadline passed settles to
 *    CONFIRMING → COLLECTING (round EXPIRED, CONFIRMED → RESERVED,
 *    confirmations invalidated, history preserved); only a passed
 *    collection deadline expires the group itself.
 *  - Idempotency: inside the locked transaction, AFTER the ACL
 *    re-check, BEFORE effect-dependent validation — a replay must
 *    never be masked by the state its own first execution created.
 *  - Confirmed units and reserved units are counted SEPARATELY and
 *    never merged: reserved = RESERVED/CONFIRMED with a current
 *    acceptance; confirmed = CONFIRMED with a live confirmation in
 *    the open round.
 *  - A confirmation is valid only for the exact current snapshot:
 *    same round, same offer version, same quantity as the reservation,
 *    not invalidated (see isConfirmationCurrent in
 *    src/modules/commitment/index.ts).
 *  - The actor always comes from the session — never from the body.
 *    Suspended accounts (requireVerifiedActor) and suspended groups
 *    (assertGroupWritable) both fail closed for these writes.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { z } from "zod";
import {
  confirmationDtoSchema,
  confirmationRoundDtoSchema,
  confirmationStatusDtoSchema,
  type confirmParticipationSchema,
  type openConfirmationRoundSchema,
  type reopenGroupSchema,
} from "@/shared/contracts";
import { ApiError } from "@/shared/errors";
import { computeTotal, minorToString } from "@/shared/money";
import { validateExecution } from "@/shared/policy";
import { isRoundOpen } from "./index";
import { getPool } from "@/infra/db/client";
import {
  canonicalBodyHash,
  checkIdempotency,
  recordIdempotency,
} from "@/infra/idempotency";
import { pseudonymousActorId, writeAudit, writeProductEvent } from "@/infra/audit";
import { checkRateLimit, RATE_LIMITS } from "@/infra/rate-limit";
import { requireVerifiedActor, type Actor } from "@/infra/auth/adapter";
import { groupDeepLink } from "@/modules/notifications/index";
import { notifyGroupMembersInTx } from "@/modules/notifications/service";
import {
  isActiveParticipationState,
  requireActiveMembership,
} from "@/modules/groups/access";
import {
  assertGroupWritable,
  buildGroupDetail,
  checkRevision,
  confirmedUnits,
  expireGroupIfDue,
  fetchCurrentOffer,
  fetchGroupRow,
  fetchOfferRow,
  fetchOpenRound,
  fetchRoundRow,
  invalidateRound,
  requireOwner,
  reservedUnits,
  withGroupLockChecked,
  type GroupDetailDto,
  type GroupRow,
  type OfferRow,
  type ParticipationRow,
  type RoundRow,
} from "@/modules/groups/service";

export type ConfirmationRoundDto = z.infer<typeof confirmationRoundDtoSchema>;
export type ConfirmationDto = z.infer<typeof confirmationDtoSchema>;
export type ConfirmationStatus = z.infer<typeof confirmationStatusDtoSchema>;

type OpenRoundBody = z.infer<typeof openConfirmationRoundSchema>;
type ConfirmBody = z.infer<typeof confirmParticipationSchema>;
type ReopenBody = z.infer<typeof reopenGroupSchema>;

interface ConfirmationRow {
  id: string;
  group_id: string;
  round_id: string;
  participation_id: string;
  offer_version_id: string;
  quantity: number;
  total_minor: bigint;
  confirmed_at: Date;
  invalidated_at: Date | null;
}

const CONFIRMATION_COLUMNS =
  "id, group_id, round_id, participation_id, offer_version_id, quantity, total_minor, confirmed_at, invalidated_at";

const PARTICIPATION_COLUMNS =
  "id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at, waitlisted_at, created_at, updated_at";

function roundDto(round: RoundRow): ConfirmationRoundDto {
  return confirmationRoundDtoSchema.parse({
    id: round.id,
    groupId: round.group_id,
    offerVersionId: round.offer_version_id,
    status: round.status,
    deadline: round.deadline.toISOString(),
    closedAt: round.closed_at?.toISOString() ?? null,
    createdAt: round.created_at.toISOString(),
  });
}

function confirmationDto(row: ConfirmationRow): ConfirmationDto {
  return confirmationDtoSchema.parse({
    id: row.id,
    participationId: row.participation_id,
    groupId: row.group_id,
    roundId: row.round_id,
    offerVersionId: row.offer_version_id,
    quantity: row.quantity,
    totalMinor: minorToString(BigInt(row.total_minor)),
    currency: "EGP",
    state: row.invalidated_at ? "INVALIDATED" : "CONFIRMED",
    confirmedAt: row.confirmed_at.toISOString(),
  });
}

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

async function fetchLiveConfirmation(
  client: PoolClient,
  roundId: string,
  participationId: string,
): Promise<ConfirmationRow | null> {
  const res = await client.query<ConfirmationRow>(
    `SELECT ${CONFIRMATION_COLUMNS} FROM confirmations
      WHERE round_id = $1 AND participation_id = $2 AND invalidated_at IS NULL`,
    [roundId, participationId],
  );
  return res.rows[0] ?? null;
}

async function fetchConfirmationRow(
  client: PoolClient,
  confirmationId: string,
): Promise<ConfirmationRow | null> {
  const res = await client.query<ConfirmationRow>(
    `SELECT ${CONFIRMATION_COLUMNS} FROM confirmations WHERE id = $1`,
    [confirmationId],
  );
  return res.rows[0] ?? null;
}

async function buildConfirmationStatus(
  client: PoolClient,
  group: GroupRow,
  now: Date,
): Promise<ConfirmationStatus> {
  const round = await fetchOpenRound(client, group.id);
  const reserved = await reservedUnits(client, group.id, group.current_offer_version_id);
  const confirmed = round
    ? await confirmedUnits(client, group.id, round.id, group.current_offer_version_id)
    : 0;
  let confirmedParticipants = 0;
  if (round) {
    const res = await client.query<{ n: string }>(
      `SELECT COUNT(DISTINCT p.user_id) AS n FROM participations p
         JOIN confirmations c
           ON c.participation_id = p.id AND c.round_id = $2 AND c.invalidated_at IS NULL
        WHERE p.group_id = $1 AND p.state = 'CONFIRMED'
          AND p.accepted_offer_version_id = $3`,
      [group.id, round.id, group.current_offer_version_id],
    );
    confirmedParticipants = Number(res.rows[0].n);
  }
  // The lifecycle shown here is the STORED one (the dashboard page
  // derives the effective lifecycle from the group detail DTO); the
  // round is only ever the OPEN one, so a stale stored CONFIRMING
  // after a passed round deadline is settled by expireGroupIfDue
  // before any command — the status read itself never writes.
  void now;
  return confirmationStatusDtoSchema.parse({
    groupId: group.id,
    lifecycle: group.lifecycle,
    round: round ? roundDto(round) : null,
    confirmedUnits: confirmed,
    confirmedParticipants,
    reservedUnits: reserved,
    minUnits: group.min_units,
  });
}

/**
 * Confirmation status for one group — organizer dashboard + the
 * participant's own reservation page. Owner or approved member only;
 * anyone else gets a neutral NOT_FOUND. Read-only: never settles or
 * persists expiry (commands do that before they run).
 */
export async function getConfirmationStatus(
  actor: Actor,
  groupId: string,
): Promise<ConfirmationStatus> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Group not found");
    if (group.owner_id !== actorId) {
      // B02c §5 rule 8: a draft's confirmation status is owner-only —
      // a non-owner never reads it, even with a stale membership row.
      if (group.lifecycle === "DRAFT") {
        throw new ApiError("NOT_FOUND", "Group not found");
      }
      // B02c §5 rule 2: membership alone is not enough — a withdrawn
      // / terminal member keeps APPROVED membership but no longer
      // reads the CURRENT round's status. Their own history (their
      // confirmation rows) is unaffected by this read gate.
      const membershipRes = await client.query<{ status: string }>(
        `SELECT status FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
        [groupId, actorId],
      );
      if (membershipRes.rows[0]?.status !== "APPROVED") {
        throw new ApiError("NOT_FOUND", "Group not found");
      }
      const participationRes = await client.query<{ state: string }>(
        `SELECT state FROM participations WHERE group_id = $1 AND user_id = $2`,
        [groupId, actorId],
      );
      if (!isActiveParticipationState(participationRes.rows[0]?.state ?? null)) {
        throw new ApiError("NOT_FOUND", "Group not found");
      }
    }
    return buildConfirmationStatus(client, group, new Date());
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------- open a round */

export async function openConfirmationRound(
  actor: Actor,
  groupId: string,
  body: OpenRoundBody,
  key: string,
): Promise<ConfirmationRoundDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const rate = await checkRateLimit(RATE_LIMITS.roundOpenPerAccount, actorId);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many confirmation rounds — try again later");
  }
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `groups.confirmationRounds.open:${groupId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const round = await fetchRoundRow(client, idem.resultResourceId);
      if (round) return roundDto(round);
    }
    checkRevision(group, body.expectedRevision);
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "COLLECTING") {
      throw new ApiError("INVALID_STATE", "Confirmation rounds open only while collecting");
    }
    if (body.offerVersionId !== group.current_offer_version_id) {
      throw new ApiError("STALE_OFFER", "The offer has changed — refresh and retry");
    }
    const { offer } = await fetchCurrentOffer(client, group);
    if (!offer) throw new ApiError("INVALID_STATE", "Group has no offer");
    if (offer.pricing_kind !== "FINAL" || offer.unit_price_minor === null) {
      throw new ApiError("INVALID_STATE", "Only a FINAL offer can be confirmed");
    }
    if (group.visibility === "PUBLIC_LINK" && !offer.supplier_acceptance_source) {
      throw new ApiError(
        "POLICY_DISABLED",
        "A public group requires a supplier acceptance source",
      );
    }
    const executionPolicy = validateExecution({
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
    if (!executionPolicy.ok) {
      throw new ApiError("POLICY_DISABLED", executionPolicy.reason);
    }
    const deadline = new Date(body.deadline);
    if (deadline.getTime() <= locked.now.getTime()) {
      throw new ApiError("DEADLINE_PASSED", "Confirmation deadline must be in the future");
    }
    if (deadline.getTime() > group.collection_deadline.getTime()) {
      throw new ApiError(
        "VALIDATION",
        "Confirmation deadline must be within the collection period",
      );
    }
    const reserved = await reservedUnits(client, groupId, group.current_offer_version_id);
    if (reserved < group.min_units) {
      throw new ApiError(
        "INVALID_STATE",
        "The minimum quantity has not been reached yet",
      );
    }
    const existing = await fetchOpenRound(client, groupId);
    if (existing) {
      throw new ApiError("INVALID_STATE", "A confirmation round is already open");
    }

    const roundId = randomUUID();
    await client.query(
      `INSERT INTO confirmation_rounds (id, group_id, offer_version_id, status, deadline, opened_by)
       VALUES ($1, $2, $3, 'OPEN', $4, $5)`,
      [roundId, groupId, group.current_offer_version_id, deadline, actorId],
    );
    await client.query(
      `UPDATE groups SET lifecycle = 'CONFIRMING', confirmation_deadline = $2, revision = revision + 1, updated_at = $3 WHERE id = $1`,
      [groupId, deadline, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "confirmation_round_opened",
      entityType: "confirmation_round",
      entityId: roundId,
      safeAfter: {
        lifecycle: "CONFIRMING",
        offerVersionId: group.current_offer_version_id,
        deadline: deadline.toISOString(),
        reservedUnits: reserved,
        minUnits: group.min_units,
      },
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "confirmation_round_opened",
      dedupeKey: `confirmation_round_opened:${groupId}:${roundId}`,
      safeProperties: { minUnits: group.min_units, reservedUnits: reserved },
    });
    // Outbox (same transaction): every RESERVED/CONFIRMED member gets
    // one CONFIRMATION_OPENED notification. Dedupe key is per user +
    // round, so a replayed open notifies nobody twice.
    await notifyGroupMembersInTx(client, {
      groupId,
      eventType: "CONFIRMATION_OPENED",
      entityId: roundId,
      deepLink: groupDeepLink(group.public_slug),
    });
    // Deadline reminder (in-app only — Vercel Hobby has no scheduler):
    // when the round opens with a deadline within 24h, the still-
    // unconfirmed (RESERVED) members also get one
    // CONFIRMATION_DEADLINE_SOON notification at open time, keyed per
    // user + round.
    if (deadline.getTime() - locked.now.getTime() <= 24 * 60 * 60 * 1000) {
      await notifyGroupMembersInTx(client, {
        groupId,
        eventType: "CONFIRMATION_DEADLINE_SOON",
        entityId: roundId,
        deepLink: groupDeepLink(group.public_slug),
        recipientStates: ["RESERVED"],
      });
    }
    await recordIdempotency(client, {
      actorId,
      command: `groups.confirmationRounds.open:${groupId}`,
      key,
      requestHash,
      resultCode: "201",
      resultResourceId: roundId,
    });
    const round = (await fetchRoundRow(client, roundId)) as RoundRow;
    return roundDto(round);
  });
}

/* ------------------------------------------------------------- confirm */

export async function confirmParticipation(
  actor: Actor,
  participationId: string,
  body: ConfirmBody,
  key: string,
): Promise<ConfirmationDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const rate = await checkRateLimit(RATE_LIMITS.confirmPerAccount, actorId);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many confirmations — try again later");
  }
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
      command: `participations.confirm:${participationId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const row = await fetchConfirmationRow(client, idem.resultResourceId);
      if (row) return confirmationDto(row);
    }
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "CONFIRMING") {
      throw new ApiError("INVALID_STATE", "The group is not in a confirmation round");
    }
    const round = await fetchRoundRow(client, body.roundId);
    if (!round || round.group_id !== groupId) {
      throw new ApiError("NOT_FOUND", "Confirmation round not found");
    }
    const open = await fetchOpenRound(client, groupId);
    if (!open || open.id !== round.id || !isRoundOpen(round.status, round.deadline, locked.now)) {
      throw new ApiError("DEADLINE_PASSED", "The confirmation round is no longer open");
    }
    if (
      body.offerVersionId !== round.offer_version_id ||
      body.offerVersionId !== group.current_offer_version_id
    ) {
      throw new ApiError("STALE_OFFER", "The offer has changed — refresh and retry");
    }
    const offer = (await fetchOfferRow(client, body.offerVersionId)) as OfferRow | null;
    if (!offer || offer.pricing_kind !== "FINAL" || offer.unit_price_minor === null) {
      throw new ApiError("INVALID_STATE", "Only a FINAL offer can be confirmed");
    }

    // Already confirmed in this round: the same snapshot returns the
    // stored confirmation (a second confirm with a new key is not a
    // second confirmation); a different quantity is a stale snapshot.
    const existing = await fetchLiveConfirmation(client, round.id, part.id);
    if (existing) {
      if (existing.quantity !== body.quantity || existing.offer_version_id !== body.offerVersionId) {
        throw new ApiError("STALE_OFFER", "The confirmation no longer matches the current snapshot");
      }
      await recordIdempotency(client, {
        actorId,
        command: `participations.confirm:${participationId}`,
        key,
        requestHash,
        resultCode: "200",
        resultResourceId: existing.id,
      });
      return confirmationDto(existing);
    }
    if (part.state !== "RESERVED") {
      throw new ApiError("INVALID_STATE", "Only a reserved participation can be confirmed");
    }
    if (part.accepted_offer_version_id !== body.offerVersionId) {
      throw new ApiError("STALE_OFFER", "Accept the current offer before confirming");
    }
    // The quantity is frozen during confirmation: it must equal the
    // reserved quantity exactly (quantity changes are COLLECTING-only).
    if (body.quantity !== part.quantity) {
      throw new ApiError(
        "STALE_OFFER",
        "The quantity does not match the current reservation",
      );
    }

    let total: bigint;
    try {
      const computed = computeTotal(body.quantity, {
        unitPriceMinor: BigInt(offer.unit_price_minor),
        extraPerUnitMinor: BigInt(offer.extra_per_unit_minor),
        extraPerParticipantMinor: BigInt(offer.extra_per_participant_minor),
      });
      if (computed === null) throw new ApiError("INVALID_STATE", "The offer has no final price");
      total = computed;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError("VALIDATION", "The confirmed total exceeds the allowed cap");
    }

    const confirmationId = randomUUID();
    await client.query(
      `INSERT INTO confirmations
         (id, group_id, round_id, participation_id, offer_version_id, quantity, total_minor, confirmed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        confirmationId,
        groupId,
        round.id,
        part.id,
        body.offerVersionId,
        body.quantity,
        total,
        locked.now,
      ],
    );
    await client.query(
      `UPDATE participations SET state = 'CONFIRMED', updated_at = $2 WHERE id = $1`,
      [part.id, locked.now],
    );
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "confirmation_completed",
      dedupeKey: `confirmation_completed:${part.id}:${round.id}`,
      safeProperties: { quantity: body.quantity },
    });
    await writeAudit(client, {
      groupId,
      actorId,
      action: "participation_confirmed",
      entityType: "confirmation",
      entityId: confirmationId,
      safeAfter: {
        state: "CONFIRMED",
        quantity: body.quantity,
        totalMinor: minorToString(total),
        roundId: round.id,
      },
    });
    await recordIdempotency(client, {
      actorId,
      command: `participations.confirm:${participationId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: confirmationId,
    });
    const row = (await fetchConfirmationRow(client, confirmationId)) as ConfirmationRow;
    return confirmationDto(row);
  });
}

/* -------------------------------------------------------------- reopen */

export async function reopenGroup(
  actor: Actor,
  groupId: string,
  body: ReopenBody,
  key: string,
): Promise<GroupDetailDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const rate = await checkRateLimit(RATE_LIMITS.reopenPerAccount, actorId);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many reopens — try again later");
  }
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `groups.reopen:${groupId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      return buildGroupDetail(client, group, locked.now);
    }
    checkRevision(group, body.expectedRevision);
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "CONFIRMING") {
      throw new ApiError("INVALID_STATE", "Only a confirming group can be reopened");
    }
    const round = await fetchOpenRound(client, groupId);
    if (!round) {
      throw new ApiError("INVALID_STATE", "No open confirmation round to invalidate");
    }
    let collectionDeadline = group.collection_deadline;
    if (body.collectionDeadline !== undefined) {
      const next = new Date(body.collectionDeadline);
      if (next.getTime() <= locked.now.getTime()) {
        throw new ApiError("DEADLINE_PASSED", "collectionDeadline must be in the future");
      }
      collectionDeadline = next;
    }
    await invalidateRound(client, round.id, "CANCELLED", locked.now);
    await client.query(
      `UPDATE participations SET state = 'RESERVED', updated_at = $2
        WHERE group_id = $1 AND state = 'CONFIRMED'`,
      [groupId, locked.now],
    );
    await client.query(
      `UPDATE groups
          SET lifecycle = 'COLLECTING', confirmation_deadline = NULL,
              collection_deadline = $2, revision = revision + 1, updated_at = $3
        WHERE id = $1`,
      [groupId, collectionDeadline, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "group_reopened",
      entityType: "group",
      entityId: groupId,
      safeAfter: {
        lifecycle: "COLLECTING",
        roundId: round.id,
        roundStatus: "CANCELLED",
        collectionDeadline: collectionDeadline.toISOString(),
      },
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "confirmation_round_cancelled",
      dedupeKey: `confirmation_round_cancelled:${groupId}:${round.id}`,
      safeProperties: {},
    });
    await recordIdempotency(client, {
      actorId,
      command: `groups.reopen:${groupId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: groupId,
    });
    const updated = (await fetchGroupRow(client, groupId)) as GroupRow;
    return buildGroupDetail(client, updated, locked.now);
  });
}
