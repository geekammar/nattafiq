/**
 * Historical agreement reads — B02 final closure, §4.
 *
 * Resolves one of the two MEDIUM FAILs from the focused security
 * review: there was NO read path for historical agreements (only the
 * current offer was returned; GET /groups/:id/offers is POST-only;
 * getConfirmationStatus returns only the OPEN round). History was
 * unavailable to anyone — missing, not access-controlled.
 *
 * This module adds the minimal authorized read models over the
 * immutable records that already exist; it stores nothing new and
 * needs NO schema change (no migration):
 *  - accepted offer versions: offer_versions (immutable, 0003 trigger)
 *  - previous confirmation rounds: confirmation_rounds (all statuses)
 *  - the participant's own historical confirmations: confirmations
 *    (never deleted; invalidated_at stamps the superseded ones)
 *  - executed order snapshots: fulfillment_orders (frozen supplier +
 *    terms snapshots) + fulfillment_items (final agreed quantity and
 *    total per participant, delivery / receipt outcomes)
 *
 * Access (mirrors src/modules/groups/access.ts — same decisions, so
 * the history view can never disagree with the group view):
 *  1. Unknown group -> neutral NOT_FOUND (no existence leak).
 *  2. Owner (eligible, verified, non-suspended) -> full history:
 *     offers, rounds, order, own confirmations, per-participant
 *     agreement records. Any lifecycle, any moderation — suspension
 *     blocks commercial writes but preserves historical access.
 *  3. Approved member -> offers, rounds, order, OWN confirmations
 *     only. No other participant's records (no `participants`
 *     section at all). Private groups included.
 *  4. Published public group (PUBLIC_LINK + ACTIVE + not DRAFT) ->
 *     the same aggregate history for anyone, guests included:
 *     offers, rounds, order aggregate. A signed-in viewer also gets
 *     their OWN confirmations when they hold a participation.
 *  5. Anything else (private group for a stranger, draft for a
 *     non-owner, suspended public group, revoked/rejected applicant,
 *     pending applicant with no agreement yet) -> NOT_FOUND.
 *
 * A suspended account is never eligible: it gets the public view of
 * a public group at most, never member/owner history.
 *
 * NEVER in any response: private payment instructions (they live
 * only behind their own authorized endpoint), private contact,
 * invitation tokens. The order's externalReference is owner-only and
 * is nulled for every other audience.
 *
 * Reads only — no locks, no writes, no expiry settling (commands do
 * that before they run). Money is bigint minor units server-side,
 * decimal strings on the wire.
 */
import type { PoolClient } from "pg";
import type { z } from "zod";
import {
  confirmationDtoSchema,
  confirmationRoundDtoSchema,
} from "@/shared/contracts";
import { ApiError } from "@/shared/errors";
import { minorToString } from "@/shared/money";
import { encodeCursor, type PageParams } from "@/shared/pagination";
import { effectiveLifecycle, type GroupLifecycle } from "@/shared/transitions";
import { getPool } from "@/infra/db/client";
import { requireVerifiedActor, type Actor } from "@/infra/auth/adapter";
import {
  fetchGroupRow,
  isActorEligible,
  offerDtoFromRow,
  type OfferRow,
  type SupplierRow,
} from "@/modules/groups/access";
import { fulfillmentItemDtoSchema } from "@/modules/fulfillment/dtos";
import {
  executedOrderSnapshotDtoSchema,
  groupHistoryDtoSchema,
  myHistoryDtoSchema,
  myHistoryEntryDtoSchema,
  type ExecutedOrderSnapshotDto,
  type GroupHistoryDto,
  type HistoryParticipantDto,
  type MyHistoryDto,
} from "./dtos";

export type ConfirmationDto = z.infer<typeof confirmationDtoSchema>;
type RoundDto = z.infer<typeof confirmationRoundDtoSchema>;

/** Owner participant section is capped: the roster endpoint (with
 *  cursor pagination) is the complete list; history carries the
 *  agreement records, newest participants first by creation. */
export const HISTORY_PARTICIPANT_LIMIT = 200;

interface RoundRow {
  id: string;
  group_id: string;
  offer_version_id: string;
  status: string;
  deadline: Date;
  closed_at: Date | null;
  created_at: Date;
}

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

interface OrderRow {
  id: string;
  group_id: string;
  offer_version_id: string;
  round_id: string;
  external_reference: string | null;
  quantity_total: number;
  total_minor: bigint;
  supplier_snapshot: unknown;
  terms_snapshot: unknown;
  executed_at: Date;
}

interface FulfillmentItemRow {
  id: string;
  group_id: string;
  order_id: string;
  participation_id: string;
  quantity: number;
  total_minor: bigint;
  state: string;
  reported_at: Date | null;
  received_at: Date | null;
  issue_code: string | null;
  issue_details: string | null;
  resolved_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const ROUND_COLUMNS =
  "id, group_id, offer_version_id, status, deadline, closed_at, created_at";
const CONFIRMATION_COLUMNS =
  "id, group_id, round_id, participation_id, offer_version_id, quantity, total_minor, confirmed_at, invalidated_at";
const ORDER_COLUMNS =
  "id, group_id, offer_version_id, round_id, external_reference, quantity_total, total_minor, supplier_snapshot, terms_snapshot, executed_at";
const ITEM_COLUMNS =
  "id, group_id, order_id, participation_id, quantity, total_minor, state, reported_at, received_at, issue_code, issue_details, resolved_at, created_at, updated_at";

function roundDto(round: RoundRow): RoundDto {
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

function itemDto(row: FulfillmentItemRow) {
  // Validated through the fulfillment DTO schema (strict): the state
  // enum narrows `string` to the allowed item states.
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

function orderDto(
  row: OrderRow,
  itemCount: number,
  includeExternalReference: boolean,
): ExecutedOrderSnapshotDto {
  return executedOrderSnapshotDtoSchema.parse({
    id: row.id,
    groupId: row.group_id,
    offerVersionId: row.offer_version_id,
    roundId: row.round_id,
    externalReference: includeExternalReference ? row.external_reference : null,
    quantityTotal: row.quantity_total,
    totalMinor: minorToString(BigInt(row.total_minor)),
    currency: "EGP",
    itemCount,
    supplierSnapshot: row.supplier_snapshot,
    termsSnapshot: row.terms_snapshot,
    executedAt: row.executed_at.toISOString(),
  });
}

async function fetchOrderRow(
  client: PoolClient,
  groupId: string,
): Promise<OrderRow | null> {
  const res = await client.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM fulfillment_orders WHERE group_id = $1`,
    [groupId],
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

async function fetchConfirmationsForParticipation(
  client: PoolClient,
  participationId: string,
): Promise<ConfirmationDto[]> {
  const res = await client.query<ConfirmationRow>(
    `SELECT ${CONFIRMATION_COLUMNS} FROM confirmations
      WHERE participation_id = $1 ORDER BY confirmed_at ASC, id ASC`,
    [participationId],
  );
  return res.rows.map(confirmationDto);
}

/** The caller's own participation id in this group, if any. */
async function fetchMyParticipationId(
  client: PoolClient,
  groupId: string,
  userId: string,
): Promise<string | null> {
  const res = await client.query<{ id: string }>(
    `SELECT id FROM participations WHERE group_id = $1 AND user_id = $2`,
    [groupId, userId],
  );
  return res.rows[0]?.id ?? null;
}

/**
 * Group agreement history — owner, approved member, or anyone on a
 * published public group. Anyone else gets a neutral NOT_FOUND.
 * Read-only.
 */
export async function getGroupHistory(
  actor: Actor | null | undefined,
  groupId: string,
): Promise<GroupHistoryDto> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Group not found");
    const eligible = isActorEligible(actor);
    const now = new Date();

    let isOwner = false;
    let isMember = false;
    if (eligible && group.owner_id === actor.userId) {
      isOwner = true;
    } else if (eligible) {
      const membershipRes = await client.query<{ status: string }>(
        `SELECT status FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
        [group.id, actor.userId],
      );
      isMember = membershipRes.rows[0]?.status === "APPROVED";
    }
    const isPubliclyViewable =
      group.visibility === "PUBLIC_LINK" &&
      group.moderation === "ACTIVE" &&
      group.lifecycle !== "DRAFT";
    if (!isOwner && !isMember && !isPubliclyViewable) {
      throw new ApiError("NOT_FOUND", "Group not found");
    }

    // All immutable offer versions, oldest first. Supplier names come
    // from the live supplier row when present, else the per-version
    // snapshot (offerDtoFromRow already prefers the live row).
    const offersRes = await client.query<OfferRow>(
      `SELECT id, group_id, version_no, title, description, unit_label, currency,
              pricing_kind, unit_price_minor, reference_price_minor,
              extra_per_unit_minor, extra_per_participant_minor,
              supplier_reference_id, supplier_snapshot, supplier_acceptance_source,
              supplier_acceptance_at, delivery_terms, cancellation_terms, created_at
         FROM offer_versions WHERE group_id = $1 ORDER BY version_no ASC`,
      [group.id],
    );
    const suppliersRes = await client.query<SupplierRow>(
      `SELECT id, group_id, name, public_reference_url FROM supplier_references WHERE group_id = $1`,
      [group.id],
    );
    const supplierById = new Map(suppliersRes.rows.map((s) => [s.id, s]));
    const offers = offersRes.rows.map((o) =>
      offerDtoFromRow(o, o.supplier_reference_id ? (supplierById.get(o.supplier_reference_id) ?? null) : null),
    );

    // All confirmation rounds, newest first — not just the open one.
    const roundsRes = await client.query<RoundRow>(
      `SELECT ${ROUND_COLUMNS} FROM confirmation_rounds
        WHERE group_id = $1 ORDER BY created_at DESC, id DESC`,
      [group.id],
    );
    const rounds = roundsRes.rows.map(roundDto);

    // The executed order snapshot, if the group was executed.
    const orderRow = await fetchOrderRow(client, group.id);
    const order = orderRow
      ? orderDto(orderRow, await countOrderItems(client, orderRow.id), isOwner)
      : null;

    // The caller's OWN confirmations across all rounds — never anyone
    // else's. Guests and actors without a participation get [].
    let myConfirmations: ConfirmationDto[] = [];
    if (eligible) {
      const myParticipationId = await fetchMyParticipationId(client, group.id, actor.userId);
      if (myParticipationId) {
        myConfirmations = await fetchConfirmationsForParticipation(client, myParticipationId);
      }
    }

    // Owner-only: per-participant agreement records (participants
    // with at least one confirmation or an executed-order line).
    let participants: HistoryParticipantDto[] | undefined;
    let participantsTruncated = false;
    if (isOwner) {
      const rosterRes = await client.query<{
        id: string;
        user_id: string;
        display_name: string;
        state: string;
        quantity: number;
        accepted_offer_version_id: string | null;
      }>(
        `SELECT p.id, p.user_id, u.display_name, p.state, p.quantity,
                p.accepted_offer_version_id
           FROM participations p
           JOIN users u ON u.id = p.user_id
          WHERE p.group_id = $1
            AND (EXISTS (SELECT 1 FROM confirmations c WHERE c.participation_id = p.id)
              OR EXISTS (SELECT 1 FROM fulfillment_items fi WHERE fi.participation_id = p.id))
          ORDER BY p.created_at ASC, p.id ASC
          LIMIT $2`,
        [group.id, HISTORY_PARTICIPANT_LIMIT + 1],
      );
      participantsTruncated = rosterRes.rows.length > HISTORY_PARTICIPANT_LIMIT;
      const rosterRows = participantsTruncated
        ? rosterRes.rows.slice(0, HISTORY_PARTICIPANT_LIMIT)
        : rosterRes.rows;
      participants = [];
      for (const r of rosterRows) {
        const confirmations = await fetchConfirmationsForParticipation(client, r.id);
        const itemRes = await client.query<FulfillmentItemRow>(
          `SELECT ${ITEM_COLUMNS} FROM fulfillment_items WHERE participation_id = $1`,
          [r.id],
        );
        const itemRow = itemRes.rows[0] ?? null;
        participants.push({
          participationId: r.id,
          userId: r.user_id,
          displayName: r.display_name,
          state: r.state,
          quantity: r.quantity,
          acceptedOfferVersionId: r.accepted_offer_version_id,
          confirmations,
          fulfillmentItem: itemRow ? itemDto(itemRow) : null,
        });
      }
    }

    return groupHistoryDtoSchema.parse({
      groupId: group.id,
      lifecycle: effectiveLifecycle(
        group.lifecycle as GroupLifecycle,
        group.collection_deadline,
        group.confirmation_deadline,
        now,
      ),
      visibility: group.visibility,
      offers,
      rounds,
      order,
      myConfirmations,
      ...(participants !== undefined ? { participants } : {}),
      participantsTruncated,
    });
  } finally {
    client.release();
  }
}

/**
 * The caller's OWN agreement history across groups — one entry per
 * participation that holds at least one confirmation or an
 * executed-order line. A participant sees only their own rows: the
 * query is keyed on their user id throughout, and no other
 * participant's confirmation or item is ever selected. Verified
 * account required (guests have no history to inspect).
 */
export async function getMyHistory(
  actor: Actor,
  params: PageParams,
): Promise<MyHistoryDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const client = await pool.connect();
  try {
    const values: unknown[] = [actorId];
    let cursorClause = "";
    if (params.cursor) {
      values.push(new Date(params.cursor.createdAt), params.cursor.id);
      cursorClause = `AND (p.updated_at < $2 OR (p.updated_at = $2 AND p.id < $3))`;
    }
    const limit = params.limit + 1;
    values.push(limit);
    const limitParam = `$${values.length}`;
    const res = await client.query<{
      participation_id: string;
      group_id: string;
      slug: string;
      lifecycle: string;
      collection_deadline: Date;
      confirmation_deadline: Date | null;
      title: string | null;
      state: string;
      quantity: number;
      accepted_offer_version_id: string | null;
      accepted_offer_version_no: number | null;
      updated_at: Date;
    }>(
      `SELECT p.id AS participation_id, p.group_id, g.public_slug AS slug,
              g.lifecycle, g.collection_deadline, g.confirmation_deadline,
              o.title AS title, p.state, p.quantity,
              p.accepted_offer_version_id, o.version_no AS accepted_offer_version_no,
              p.updated_at
         FROM participations p
         JOIN groups g ON g.id = p.group_id
         LEFT JOIN offer_versions o ON o.id = p.accepted_offer_version_id
        WHERE p.user_id = $1
          AND (EXISTS (SELECT 1 FROM confirmations c WHERE c.participation_id = p.id)
            OR EXISTS (SELECT 1 FROM fulfillment_items fi WHERE fi.participation_id = p.id))
          ${cursorClause}
        ORDER BY p.updated_at DESC, p.id DESC
        LIMIT ${limitParam}`,
      values,
    );
    const hasMore = res.rows.length > params.limit;
    const rows = hasMore ? res.rows.slice(0, params.limit) : res.rows;
    const now = new Date();
    const entries = [];
    for (const r of rows) {
      const myConfirmations = await fetchConfirmationsForParticipation(client, r.participation_id);
      const itemRes = await client.query<FulfillmentItemRow>(
        `SELECT ${ITEM_COLUMNS} FROM fulfillment_items WHERE participation_id = $1`,
        [r.participation_id],
      );
      const itemRow = itemRes.rows[0] ?? null;
      const orderRow = await fetchOrderRow(client, r.group_id);
      entries.push(
        myHistoryEntryDtoSchema.parse({
          groupId: r.group_id,
          slug: r.slug,
          lifecycle: effectiveLifecycle(
            r.lifecycle as GroupLifecycle,
            r.collection_deadline,
            r.confirmation_deadline,
            now,
          ),
          title: r.title ?? "",
          participationId: r.participation_id,
          state: r.state,
          quantity: r.quantity,
          acceptedOfferVersionId: r.accepted_offer_version_id,
          acceptedOfferVersionNo: r.accepted_offer_version_no,
          myConfirmations,
          fulfillmentItem: itemRow ? itemDto(itemRow) : null,
          // The order snapshot here is the group aggregate (the same
          // aggregate the public group view already shows); the
          // externalReference is nulled — only the owner sees it, via
          // the group history endpoint.
          order: orderRow ? orderDto(orderRow, await countOrderItems(client, orderRow.id), false) : null,
        }),
      );
    }
    const nextCursor = hasMore
      ? encodeCursor({ createdAt: rows[rows.length - 1].updated_at, id: rows[rows.length - 1].participation_id })
      : null;
    return myHistoryDtoSchema.parse({ entries, page: { nextCursor } });
  } finally {
    client.release();
  }
}
