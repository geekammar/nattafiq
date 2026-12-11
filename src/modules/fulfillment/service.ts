/**
 * Fulfillment service — B02 workstream A (order execution) + workstream B
 * (item-level fulfillment), combined at the B02 integration merge.
 *
 * Owns: executeGroup (records the external order ONCE — no automatic
 * purchase call is ever made), start-fulfillment (ORDERED → FULFILLING),
 * delivery reporting, participant receipt confirmation, issue reporting /
 * resolution, and the transactional derivation of group completion from
 * actual item outcomes (deriveGroupCompletion — all RECEIVED → COMPLETED;
 * all terminal with ≥1 FAILED → CLOSED_WITH_ISSUES).
 *
 * Hard rules (Database Design §4, Technical Design §5):
 *  - Execution requires: group CONFIRMING, the round OPEN and valid, the
 *    exact current offer version, and a valid confirmed roster whose
 *    confirmed units reach the minimum. Stale or invalid confirmations
 *    can never execute: eligibility is re-derived inside the locked
 *    transaction from live confirmations, never trusted from the body.
 *    Exactly one fulfillment_orders row per group (unique index
 *    fulfillment_orders_group_unique) + one fulfillment_items row per
 *    eligible confirmed participant; other reserved/confirmed
 *    participations become NOT_SELECTED. Confirmations in the executed
 *    round stay live as the agreement record (they are NOT stamped
 *    invalidated; only the round closes, to EXECUTED).
 *  - Participant-level delivery tracking; no generic status PATCH.
 *  - A delivery report is NOT proof of receipt — only the buyer
 *    confirms their own receipt.
 *  - Organizers and admins must NEVER confirm receipt on behalf of
 *    buyers: receive / report-issue / resolve-issue resolve the item
 *    through its participation row and require the actor to BE the
 *    participation owner. An organizer/admin attempt is rejected
 *    (NOT_FOUND — the item is not theirs).
 *  - receive is allowed even while the group is suspended, and
 *    reporting an issue / resolving it is reporting, also preserved
 *    under suspension. Organizer writes (start-fulfillment,
 *    report-delivery) are blocked while suspended.
 *  - Group completion is derived transactionally after item outcomes,
 *    inside the same transaction, with a revision bump and audit.
 *  - fulfillment_items carries issue_details (migration 0005) alongside
 *    the audit trail (safe_after), so reported issue details stay
 *    queryable without reading audit.
 *  - All sensitive mutations run under withGroupLock, check
 *    idempotency in-transaction, authorize from the session, and
 *    write audit + product events inside the same transaction.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { z } from "zod";
import {
  executionOrderDtoSchema,
  type executeGroupSchema,
  type reportDeliverySchema,
  type reportIssueSchema,
  type resolveIssueSchema,
  type startFulfillmentSchema,
  type receiveItemSchema,
} from "@/shared/contracts";
import { fulfillmentItemDtoSchema, type FulfillmentItemDto } from "./dtos";
import { ApiError } from "@/shared/errors";
import { minorToString } from "@/shared/money";
import { validateExecution } from "@/shared/policy";
import { isRoundOpen } from "@/modules/commitment";
import {
  canTransitionGroup,
  canTransitionItem,
  type FulfillmentItemState,
  type GroupLifecycle,
} from "@/shared/transitions";
import { getPool } from "@/infra/db/client";
import {
  canonicalBodyHash,
  checkIdempotency,
  recordIdempotency,
} from "@/infra/idempotency";
import { pseudonymousActorId, writeAudit, writeProductEvent } from "@/infra/audit";
import { checkRateLimit, RATE_LIMITS } from "@/infra/rate-limit";
import { requireVerifiedActor, type Actor } from "@/infra/auth/adapter";
import { groupDeepLink, organizerDeepLink, reservationDeepLink } from "@/modules/notifications/index";
import {
  createNotificationInTx,
  notifyGroupMembersInTx,
} from "@/modules/notifications/service";
import {
  assertGroupWritable,
  checkRevision,
  expireGroupIfDue,
  fetchCurrentOffer,
  fetchGroupRow,
  fetchOpenRound,
  fetchRoundRow,
  requireOwner,
  withGroupLockChecked,
  type GroupRow,
} from "@/modules/groups/service";
import { deriveGroupCompletion } from "./index";

export type ExecutionOrderDto = z.infer<typeof executionOrderDtoSchema>;

type ExecuteBody = z.infer<typeof executeGroupSchema>;

interface OrderRow {
  id: string;
  group_id: string;
  offer_version_id: string;
  round_id: string;
  external_reference: string | null;
  quantity_total: number;
  total_minor: bigint;
  executed_at: Date;
}

interface EligibleRow {
  participation_id: string;
  quantity: number;
  total_minor: bigint;
}

function orderDto(row: OrderRow, itemCount: number): ExecutionOrderDto {
  return executionOrderDtoSchema.parse({
    id: row.id,
    groupId: row.group_id,
    offerVersionId: row.offer_version_id,
    roundId: row.round_id,
    externalReference: row.external_reference,
    quantityTotal: row.quantity_total,
    totalMinor: minorToString(BigInt(row.total_minor)),
    currency: "EGP",
    itemCount,
    executedAt: row.executed_at.toISOString(),
  });
}

async function fetchOrderRow(
  client: PoolClient,
  orderId: string,
): Promise<OrderRow | null> {
  const res = await client.query<OrderRow>(
    `SELECT id, group_id, offer_version_id, round_id, external_reference,
            quantity_total, total_minor, executed_at
       FROM fulfillment_orders WHERE id = $1`,
    [orderId],
  );
  return res.rows[0] ?? null;
}

async function countOrderItems(client: PoolClient, orderId: string): Promise<number> {
  const res = await client.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM fulfillment_items WHERE order_id = $1`,
    [orderId],
  );
  return Number(res.rows[0].n);
}

/** The recorded order for a group, if any. Owner only. */
export async function getOrderForGroup(
  actor: Actor,
  groupId: string,
): Promise<ExecutionOrderDto | null> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupRow(client, groupId);
    if (!group || group.owner_id !== verified.userId) {
      throw new ApiError("NOT_FOUND", "Group not found");
    }
    const res = await client.query<OrderRow>(
      `SELECT id, group_id, offer_version_id, round_id, external_reference,
              quantity_total, total_minor, executed_at
         FROM fulfillment_orders WHERE group_id = $1`,
      [groupId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return orderDto(row, await countOrderItems(client, row.id));
  } finally {
    client.release();
  }
}

export async function executeGroup(
  actor: Actor,
  groupId: string,
  body: ExecuteBody,
  key: string,
): Promise<ExecutionOrderDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const rate = await checkRateLimit(RATE_LIMITS.executePerAccount, actorId);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many executions — try again later");
  }
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `groups.execute:${groupId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const row = await fetchOrderRow(client, idem.resultResourceId);
      if (row) return orderDto(row, await countOrderItems(client, row.id));
    }
    checkRevision(group, body.expectedRevision);
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "CONFIRMING") {
      throw new ApiError("INVALID_STATE", "Only a confirming group can be executed");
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
    const { offer, supplier } = await fetchCurrentOffer(client, group);
    if (!offer) throw new ApiError("INVALID_STATE", "Group has no offer");

    // Eligibility is re-derived here, under the lock, from live
    // confirmations — never trusted from the request body. A CONFIRMED
    // participation counts only when its confirmation in this round is
    // live, matches the offer version, and matches its quantity.
    const eligibleRes = await client.query<EligibleRow>(
      `SELECT p.id AS participation_id, p.quantity, c.total_minor
         FROM participations p
         JOIN confirmations c
           ON c.participation_id = p.id
          AND c.round_id = $2
          AND c.invalidated_at IS NULL
          AND c.offer_version_id = $3
          AND c.quantity = p.quantity
        WHERE p.group_id = $1 AND p.state = 'CONFIRMED'
          AND p.accepted_offer_version_id = $3
        ORDER BY p.created_at ASC, p.id ASC`,
      [groupId, round.id, group.current_offer_version_id],
    );
    const eligible = eligibleRes.rows;
    const confirmedUnits = eligible.reduce((sum, r) => sum + r.quantity, 0);
    if (confirmedUnits < group.min_units) {
      throw new ApiError(
        "INVALID_STATE",
        "Confirmed quantity has not reached the minimum yet",
      );
    }
    const totalMinor = eligible.reduce((sum, r) => sum + BigInt(r.total_minor), 0n);

    // The order freezes the agreed roster and terms. Money in the
    // JSON snapshots is a decimal string (bigint on the wire is a
    // string); the authoritative totals live in the numeric columns.
    const supplierSnapshot = {
      name: supplier?.name ?? offer.supplier_snapshot?.name ?? null,
      publicReferenceUrl:
        supplier?.public_reference_url ?? offer.supplier_snapshot?.publicReferenceUrl ?? null,
      supplierAcceptanceSource: offer.supplier_acceptance_source,
    };
    const termsSnapshot = {
      title: offer.title,
      versionNo: offer.version_no,
      unitPriceMinor:
        offer.unit_price_minor === null ? null : minorToString(offer.unit_price_minor),
      extraPerUnitMinor: minorToString(offer.extra_per_unit_minor),
      extraPerParticipantMinor: minorToString(offer.extra_per_participant_minor),
      deliveryTerms: offer.delivery_terms,
      cancellationTerms: offer.cancellation_terms,
    };
    const orderId = randomUUID();
    const orderRes = await client.query<OrderRow>(
      `INSERT INTO fulfillment_orders
         (id, group_id, offer_version_id, round_id, executed_by, external_reference,
          quantity_total, total_minor, currency, supplier_snapshot, terms_snapshot, executed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'EGP', $9, $10, $11)
       RETURNING id, group_id, offer_version_id, round_id, external_reference,
                 quantity_total, total_minor, executed_at`,
      [
        orderId,
        groupId,
        group.current_offer_version_id,
        round.id,
        actorId,
        body.externalReference ?? null,
        confirmedUnits,
        totalMinor,
        JSON.stringify(supplierSnapshot),
        JSON.stringify(termsSnapshot),
        locked.now,
      ],
    );
    for (const row of eligible) {
      await client.query(
        `INSERT INTO fulfillment_items
           (group_id, order_id, participation_id, quantity, total_minor, state)
         VALUES ($1, $2, $3, $4, $5, 'PENDING')`,
        [groupId, orderId, row.participation_id, row.quantity, BigInt(row.total_minor)],
      );
    }
    // Freeze the roster: eligible CONFIRMED → ORDERED; every other
    // RESERVED or CONFIRMED participation (never confirmed, or with a
    // stale/invalid confirmation) → NOT_SELECTED. INTERESTED,
    // WAITLISTED and PENDING_APPROVAL hold no reservation and stay as
    // they are (the transition table has no NOT_SELECTED exit for them).
    const eligibleIds = eligible.map((r) => r.participation_id);
    await client.query(
      `UPDATE participations SET state = 'ORDERED', updated_at = $2
        WHERE group_id = $1 AND state = 'CONFIRMED' AND id = ANY($3::uuid[])`,
      [groupId, locked.now, eligibleIds],
    );
    await client.query(
      `UPDATE participations SET state = 'NOT_SELECTED', updated_at = $2
        WHERE group_id = $1 AND state IN ('RESERVED', 'CONFIRMED')`,
      [groupId, locked.now],
    );
    // Close the round WITHOUT invalidating its confirmations: they are
    // the executed agreement record for this order (history preserved).
    await client.query(
      `UPDATE confirmation_rounds SET status = 'EXECUTED', closed_at = $2 WHERE id = $1`,
      [round.id, locked.now],
    );
    await client.query(
      `UPDATE groups SET lifecycle = 'ORDERED', revision = revision + 1, updated_at = $2 WHERE id = $1`,
      [groupId, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "order_recorded",
      entityType: "fulfillment_order",
      entityId: orderId,
      safeAfter: {
        lifecycle: "ORDERED",
        quantityTotal: confirmedUnits,
        totalMinor: minorToString(totalMinor),
        itemCount: eligible.length,
        roundId: round.id,
      },
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "order_recorded",
      dedupeKey: `order_recorded:${groupId}`,
      safeProperties: { quantityTotal: confirmedUnits, itemCount: eligible.length },
    });
    // Outbox (same transaction, AFTER the roster freeze above — the
    // fan-out selects on ORDERED): every selected member + the
    // organizer gets one ORDER_EXECUTED notification, keyed per user
    // + order, so a replayed execute notifies nobody twice.
    await notifyGroupMembersInTx(client, {
      groupId,
      eventType: "ORDER_EXECUTED",
      entityId: orderId,
      deepLink: groupDeepLink(group.public_slug),
      recipientStates: ["ORDERED"],
      includeOrganizer: true,
    });
    await recordIdempotency(client, {
      actorId,
      command: `groups.execute:${groupId}`,
      key,
      requestHash,
      resultCode: "201",
      resultResourceId: orderId,
    });
    return orderDto(orderRes.rows[0], eligible.length);
  });
}

type StartFulfillmentBody = z.infer<typeof startFulfillmentSchema>;
type ReportDeliveryBody = z.infer<typeof reportDeliverySchema>;
type ReceiveBody = z.infer<typeof receiveItemSchema>;
type ReportIssueBody = z.infer<typeof reportIssueSchema>;
type ResolveIssueBody = z.infer<typeof resolveIssueSchema>;

const ITEM_COLUMNS =
  "id, group_id, order_id, participation_id, quantity, total_minor, state, reported_at, received_at, issue_code, issue_details, resolved_at, created_at, updated_at";

interface ItemRow {
  id: string;
  group_id: string;
  order_id: string;
  participation_id: string;
  quantity: number;
  total_minor: bigint | string;
  state: string;
  reported_at: Date | null;
  received_at: Date | null;
  issue_code: string | null;
  issue_details: string | null;
  resolved_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function itemDto(row: ItemRow): FulfillmentItemDto {
  return fulfillmentItemDtoSchema.parse({
    id: row.id,
    groupId: row.group_id,
    orderId: row.order_id,
    participationId: row.participation_id,
    quantity: row.quantity,
    totalMinor: minorToString(BigInt(row.total_minor)),
    state: row.state,
    reportedAt: row.reported_at?.toISOString() ?? null,
    receivedAt: row.received_at?.toISOString() ?? null,
    issueCode: row.issue_code,
    issueDetails: row.issue_details,
    resolvedAt: row.resolved_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

async function fetchItemRow(
  client: PoolClient,
  itemId: string,
  forUpdate = false,
): Promise<ItemRow | null> {
  const res = await client.query<ItemRow>(
    `SELECT ${ITEM_COLUMNS} FROM fulfillment_items WHERE id = $1${forUpdate ? " FOR UPDATE" : ""}`,
    [itemId],
  );
  return res.rows[0] ?? null;
}

async function itemGroupId(itemId: string): Promise<string> {
  const pool = getPool();
  const res = await pool.query<{ group_id: string }>(
    `SELECT group_id FROM fulfillment_items WHERE id = $1`,
    [itemId],
  );
  if (!res.rows[0]) throw new ApiError("NOT_FOUND", "Item not found");
  return res.rows[0].group_id;
}

async function orderGroupId(orderId: string): Promise<string> {
  const pool = getPool();
  const res = await pool.query<{ group_id: string }>(
    `SELECT group_id FROM fulfillment_orders WHERE id = $1`,
    [orderId],
  );
  if (!res.rows[0]) throw new ApiError("NOT_FOUND", "Order not found");
  return res.rows[0].group_id;
}

/** Derive group completion from the order's item states and apply it
 *  transactionally (with a revision bump + audit + product event)
 *  when the current lifecycle allows the transition. */
async function maybeCompleteGroup(
  client: PoolClient,
  group: GroupRow,
  orderId: string,
  now: Date,
  actorId: string,
): Promise<void> {
  const res = await client.query<{ state: string }>(
    `SELECT state FROM fulfillment_items WHERE order_id = $1`,
    [orderId],
  );
  const derived = deriveGroupCompletion(res.rows.map((r) => r.state as FulfillmentItemState));
  if (!derived) return;
  if (!canTransitionGroup(group.lifecycle as GroupLifecycle, derived)) return;
  await client.query(
    `UPDATE groups SET lifecycle = $2, revision = revision + 1, updated_at = $3 WHERE id = $1`,
    [group.id, derived, now],
  );
  await writeAudit(client, {
    groupId: group.id,
    actorId,
    action: derived === "COMPLETED" ? "group_completed" : "group_closed_with_issues",
    entityType: "group",
    entityId: group.id,
    safeBefore: { lifecycle: group.lifecycle },
    safeAfter: { lifecycle: derived, revision: group.revision + 1 },
  });
  await writeProductEvent(client, {
    groupId: group.id,
    pseudonymousActor: pseudonymousActorId(actorId),
    eventName: derived === "COMPLETED" ? "group_completed" : "group_closed_with_issues",
    dedupeKey: `${derived === "COMPLETED" ? "group_completed" : "group_closed_with_issues"}:${group.id}`,
    safeProperties: {},
  });
}

/** The item's participation owner — the ONLY actor who may receive /
 *  report / resolve that item. Anyone else (including the organizer
 *  and admins) gets NOT_FOUND: the item is not theirs. */
async function requireOwnItem(
  client: PoolClient,
  item: ItemRow,
  actorId: string,
): Promise<void> {
  const part = await client.query<{ user_id: string }>(
    `SELECT user_id FROM participations WHERE id = $1`,
    [item.participation_id],
  );
  if (!part.rows[0] || part.rows[0].user_id !== actorId) {
    throw new ApiError("NOT_FOUND", "Item not found");
  }
}

async function checkFulfillmentRateLimit(actorId: string): Promise<void> {
  const rate = await checkRateLimit(RATE_LIMITS.fulfillmentActionPerAccount, actorId);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many fulfillment actions — try again later");
  }
}

/* ------------------------------------------------------ start fulfillment */

export async function startFulfillment(
  actor: Actor,
  orderId: string,
  _body: StartFulfillmentBody,
  key: string,
): Promise<{ orderId: string; lifecycle: string; revision: number }> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await checkFulfillmentRateLimit(actorId);
  const groupId = await orderGroupId(orderId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash({});
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Order not found");
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `orders.startFulfillment:${orderId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay") {
      const g = await fetchGroupRow(client, groupId);
      return {
        orderId,
        lifecycle: (g as GroupRow).lifecycle,
        revision: (g as GroupRow).revision,
      };
    }
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "ORDERED") {
      throw new ApiError("INVALID_STATE", "Fulfillment can only start after the order is recorded");
    }
    const order = await client.query<{ id: string }>(
      `SELECT id FROM fulfillment_orders WHERE id = $1 AND group_id = $2`,
      [orderId, groupId],
    );
    if (order.rows.length === 0) throw new ApiError("NOT_FOUND", "Order not found");
    await client.query(
      `UPDATE groups SET lifecycle = 'FULFILLING', revision = revision + 1, updated_at = $2 WHERE id = $1`,
      [groupId, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "fulfillment_started",
      entityType: "order",
      entityId: orderId,
      safeBefore: { lifecycle: "ORDERED" },
      safeAfter: { lifecycle: "FULFILLING", revision: group.revision + 1 },
    });
    // Items may already all be RECEIVED (receipt is allowed while
    // ORDERED) — derive completion immediately in that case.
    const refreshed = (await fetchGroupRow(client, groupId)) as GroupRow;
    await maybeCompleteGroup(client, refreshed, orderId, locked.now, actorId);
    // Outbox (same transaction): every selected (ORDERED) member gets
    // one FULFILLMENT_READY notification, keyed per user + order.
    await notifyGroupMembersInTx(client, {
      groupId,
      eventType: "FULFILLMENT_READY",
      entityId: orderId,
      deepLink: groupDeepLink(group.public_slug),
      recipientStates: ["ORDERED"],
    });
    await recordIdempotency(client, {
      actorId,
      command: `orders.startFulfillment:${orderId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: orderId,
    });
    const final = (await fetchGroupRow(client, groupId)) as GroupRow;
    return { orderId, lifecycle: final.lifecycle, revision: final.revision };
  });
}

/* -------------------------------------------------------- report delivery */

export async function reportDelivery(
  actor: Actor,
  itemId: string,
  _body: ReportDeliveryBody,
  key: string,
): Promise<FulfillmentItemDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await checkFulfillmentRateLimit(actorId);
  const groupId = await itemGroupId(itemId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash({});
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Item not found");
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `items.reportDelivery:${itemId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchItemRow(client, idem.resultResourceId);
      if (replayed) return itemDto(replayed);
    }
    assertGroupWritable(group, locked.now);
    if (group.lifecycle !== "FULFILLING") {
      throw new ApiError("INVALID_STATE", "Delivery can only be reported while fulfillment is in progress");
    }
    const item = await fetchItemRow(client, itemId, true);
    if (!item) throw new ApiError("NOT_FOUND", "Item not found");
    if (!canTransitionItem(item.state as FulfillmentItemState, "REPORTED_DELIVERED")) {
      throw new ApiError("INVALID_STATE", "Delivery cannot be reported for this item now");
    }
    await client.query(
      `UPDATE fulfillment_items SET state = 'REPORTED_DELIVERED', reported_at = $2, updated_at = $2 WHERE id = $1`,
      [item.id, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "item_delivery_reported",
      entityType: "fulfillment_item",
      entityId: item.id,
      safeBefore: { state: item.state },
      safeAfter: { state: "REPORTED_DELIVERED", notProofOfReceipt: true },
    });
    await recordIdempotency(client, {
      actorId,
      command: `items.reportDelivery:${itemId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: item.id,
    });
    const updated = (await fetchItemRow(client, item.id)) as ItemRow;
    return itemDto(updated);
  });
}

/* ------------------------------------------------------------- receive */

export async function receiveItem(
  actor: Actor,
  itemId: string,
  _body: ReceiveBody,
  key: string,
): Promise<FulfillmentItemDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await checkFulfillmentRateLimit(actorId);
  const groupId = await itemGroupId(itemId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash({});
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Item not found");
    const item = await fetchItemRow(client, itemId, true);
    if (!item) throw new ApiError("NOT_FOUND", "Item not found");
    // NEVER on behalf of the buyer: only the participation owner.
    await requireOwnItem(client, item, actorId);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `items.receive:${itemId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchItemRow(client, idem.resultResourceId);
      if (replayed) return itemDto(replayed);
    }
    // Receipt is allowed even while the group is suspended — no
    // assertGroupWritable here.
    if (!["ORDERED", "FULFILLING"].includes(group.lifecycle)) {
      throw new ApiError("INVALID_STATE", "Receipt can only be confirmed after the order is recorded");
    }
    if (!canTransitionItem(item.state as FulfillmentItemState, "RECEIVED")) {
      throw new ApiError("INVALID_STATE", "Receipt cannot be confirmed for this item now");
    }
    await client.query(
      `UPDATE fulfillment_items SET state = 'RECEIVED', received_at = $2, updated_at = $2 WHERE id = $1`,
      [item.id, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "item_received",
      entityType: "fulfillment_item",
      entityId: item.id,
      safeBefore: { state: item.state },
      safeAfter: { state: "RECEIVED" },
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "item_received",
      dedupeKey: `item_received:${item.id}`,
      safeProperties: {},
    });
    await maybeCompleteGroup(client, group, item.order_id, locked.now, actorId);
    await recordIdempotency(client, {
      actorId,
      command: `items.receive:${itemId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: item.id,
    });
    const updated = (await fetchItemRow(client, item.id)) as ItemRow;
    return itemDto(updated);
  });
}

/* ---------------------------------------------------------- report issue */

export async function reportIssue(
  actor: Actor,
  itemId: string,
  body: ReportIssueBody,
  key: string,
): Promise<FulfillmentItemDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await checkFulfillmentRateLimit(actorId);
  const groupId = await itemGroupId(itemId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Item not found");
    const item = await fetchItemRow(client, itemId, true);
    if (!item) throw new ApiError("NOT_FOUND", "Item not found");
    await requireOwnItem(client, item, actorId);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `items.reportIssue:${itemId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchItemRow(client, idem.resultResourceId);
      if (replayed) return itemDto(replayed);
    }
    // Reporting an issue is reporting — preserved under suspension.
    if (!["ORDERED", "FULFILLING"].includes(group.lifecycle)) {
      throw new ApiError("INVALID_STATE", "An issue can only be reported after the order is recorded");
    }
    if (!canTransitionItem(item.state as FulfillmentItemState, "ISSUE_OPEN")) {
      throw new ApiError("INVALID_STATE", "An issue cannot be reported for this item now");
    }
    await client.query(
      `UPDATE fulfillment_items SET state = 'ISSUE_OPEN', issue_code = $2, issue_details = $3, updated_at = $4 WHERE id = $1`,
      [item.id, body.issueCode, body.details ?? null, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "item_issue_reported",
      entityType: "fulfillment_item",
      entityId: item.id,
      reasonCode: body.issueCode,
      safeBefore: { state: item.state },
      safeAfter: { state: "ISSUE_OPEN", issueCode: body.issueCode, details: body.details ?? null },
    });
    // Outbox (same transaction): the affected member + the organizer
    // each get one DELIVERY_ISSUE notification, keyed per user + item.
    await createNotificationInTx(client, {
      userId: actorId,
      eventType: "DELIVERY_ISSUE",
      entityId: item.id,
      groupId,
      participationId: item.participation_id,
      deepLink: reservationDeepLink(item.participation_id),
    });
    await createNotificationInTx(client, {
      userId: group.owner_id,
      eventType: "DELIVERY_ISSUE",
      entityId: item.id,
      groupId,
      participationId: item.participation_id,
      deepLink: organizerDeepLink(groupId),
    });
    await recordIdempotency(client, {
      actorId,
      command: `items.reportIssue:${itemId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: item.id,
    });
    const updated = (await fetchItemRow(client, item.id)) as ItemRow;
    return itemDto(updated);
  });
}

/* ---------------------------------------------------------- resolve issue */

export async function resolveIssue(
  actor: Actor,
  itemId: string,
  body: ResolveIssueBody,
  key: string,
): Promise<FulfillmentItemDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await checkFulfillmentRateLimit(actorId);
  const groupId = await itemGroupId(itemId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Item not found");
    const item = await fetchItemRow(client, itemId, true);
    if (!item) throw new ApiError("NOT_FOUND", "Item not found");
    // The buyer records their OWN outcome — never forced by the
    // organizer, and never on their behalf.
    await requireOwnItem(client, item, actorId);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `items.resolveIssue:${itemId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchItemRow(client, idem.resultResourceId);
      if (replayed) return itemDto(replayed);
    }
    if (!["ORDERED", "FULFILLING"].includes(group.lifecycle)) {
      throw new ApiError("INVALID_STATE", "An issue can only be resolved after the order is recorded");
    }
    if (!canTransitionItem(item.state as FulfillmentItemState, body.outcome)) {
      throw new ApiError("INVALID_STATE", "Only an open issue can be resolved");
    }
    if (body.outcome === "RECEIVED") {
      await client.query(
        `UPDATE fulfillment_items
            SET state = 'RECEIVED', received_at = $2, resolved_at = $2, updated_at = $2
          WHERE id = $1`,
        [item.id, locked.now],
      );
    } else {
      await client.query(
        `UPDATE fulfillment_items
            SET state = 'FAILED', resolved_at = $2, updated_at = $2
          WHERE id = $1`,
        [item.id, locked.now],
      );
    }
    await writeAudit(client, {
      groupId,
      actorId,
      action: "item_issue_resolved",
      entityType: "fulfillment_item",
      entityId: item.id,
      safeBefore: { state: item.state, issueCode: item.issue_code },
      safeAfter: { state: body.outcome, reason: body.reason ?? null },
    });
    if (body.outcome === "RECEIVED") {
      await writeProductEvent(client, {
        groupId,
        pseudonymousActor: pseudonymousActorId(actorId),
        eventName: "item_received",
        dedupeKey: `item_received:${item.id}`,
        safeProperties: {},
      });
    }
    await maybeCompleteGroup(client, group, item.order_id, locked.now, actorId);
    // Outbox (same transaction): the organizer gets one DELIVERY_ISSUE
    // notification for the resolved outcome (the member recorded their
    // own outcome, so they are not notified about it). The dedupe
    // entity is distinct from the report one, so the resolution is a
    // second, separate notification rather than a deduped no-op.
    await createNotificationInTx(client, {
      userId: group.owner_id,
      eventType: "DELIVERY_ISSUE",
      entityId: `${item.id}:resolved`,
      groupId,
      participationId: item.participation_id,
      deepLink: organizerDeepLink(groupId),
    });
    await recordIdempotency(client, {
      actorId,
      command: `items.resolveIssue:${itemId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: item.id,
    });
    const updated = (await fetchItemRow(client, item.id)) as ItemRow;
    return itemDto(updated);
  });
}

/* ------------------------------------------------------------- lists */

export async function listFulfillmentItemsForGroup(
  actor: Actor,
  groupId: string,
): Promise<FulfillmentItemDto[]> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupRow(client, groupId);
    if (!group || group.owner_id !== verified.userId) {
      throw new ApiError("NOT_FOUND", "Group not found");
    }
    const res = await client.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM fulfillment_items
        WHERE group_id = $1 ORDER BY created_at ASC, id ASC`,
      [groupId],
    );
    return res.rows.map(itemDto);
  } finally {
    client.release();
  }
}

/** The participant's own fulfillment item (one per participation).
 *  Null when the order has not been recorded yet. */
export async function getFulfillmentItemForParticipation(
  actor: Actor,
  participationId: string,
): Promise<FulfillmentItemDto | null> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const client = await pool.connect();
  try {
    const part = await client.query<{ user_id: string }>(
      `SELECT user_id FROM participations WHERE id = $1`,
      [participationId],
    );
    if (!part.rows[0] || part.rows[0].user_id !== actorId) {
      throw new ApiError("NOT_FOUND", "Participation not found");
    }
    const res = await client.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM fulfillment_items WHERE participation_id = $1`,
      [participationId],
    );
    const row = res.rows[0];
    return row ? itemDto(row) : null;
  } finally {
    client.release();
  }
}
