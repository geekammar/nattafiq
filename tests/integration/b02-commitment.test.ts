/**
 * B02 workstream A — integration tests on REAL PostgreSQL.
 *
 * Requires DATABASE_URL pointing at a disposable test database (the
 * suite applies migrations itself and skips gracefully when it is
 * unset — run with inline env, e.g.
 * `DATABASE_URL=postgresql://root:verify-only-local@127.0.0.1:5432/nattafiq_b02_a pnpm test:db`).
 *
 * Every test builds its own users/groups with random ids (see
 * tests/integration/b01-helpers.ts), so tests are isolated from each
 * other and from the B01 suites sharing the database, and no
 * per-account rate-limit budget is shared between tests.
 *
 * Concurrency is tested with real parallel transactions: parallel
 * confirms, parallel executes, confirm-vs-withdraw, confirm-vs-offer
 * -change, and a last-unit join race. The invariant in every race is
 * a consistent final state — never a duplicate effect and never a
 * stale confirmation surviving as live.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { ApiError } from "@/shared/errors";
import type { Actor } from "@/infra/auth/adapter";
import { makeGroup, makeUser } from "./b01-helpers";
import {
  confirmParticipation,
  getConfirmationStatus,
  openConfirmationRound,
  reopenGroup,
} from "@/modules/commitment/service";
import { executeGroup, getOrderForGroup } from "@/modules/fulfillment/service";
import { publishOffer } from "@/modules/offers/service";
import { joinGroup, withdrawParticipation } from "@/modules/participation/service";

const DATABASE_URL = process.env.DATABASE_URL;
const MIGRATION_URL = process.env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
const hasDb = Boolean(DATABASE_URL);

if (!hasDb) {
  console.warn("[integration] DATABASE_URL is not set — integration tests are SKIPPED (CI must set it).");
}

function actor(userId: string): Actor {
  return {
    userId,
    issuer: "test",
    authSubject: `subject-${userId}`,
    displayName: "test user",
    verified: true,
    suspended: false,
    isAdmin: false,
    mfaVerified: false,
    adminReverifiedAt: null,
  };
}

async function expectApiError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
    throw new Error(`expected ApiError ${code}, but the call succeeded`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("expected ApiError")) throw err;
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe(code);
  }
}

function futureIso(days = 7): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function roundDeadlineIso(days = 2): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

describe.runIf(hasDb)("B02 confirmation + execution (real PostgreSQL)", () => {
  let pool: Pool;

  beforeAll(async () => {
    const client = new Client({ connectionString: MIGRATION_URL });
    await client.connect();
    try {
      const db = drizzle(client);
      await migrate(db, { migrationsFolder: "./drizzle" });
    } finally {
      await client.end();
    }
    pool = new Pool({ connectionString: DATABASE_URL, max: 10 });
  });

  async function getRevision(groupId: string): Promise<number> {
    const res = await pool.query<{ revision: number }>(
      `SELECT revision FROM groups WHERE id = $1`,
      [groupId],
    );
    return res.rows[0].revision;
  }

  async function getGroupLifecycle(groupId: string): Promise<string> {
    const res = await pool.query<{ lifecycle: string }>(
      `SELECT lifecycle FROM groups WHERE id = $1`,
      [groupId],
    );
    return res.rows[0].lifecycle;
  }

  /** Like makeOffer, but with a supplier acceptance source set at
   *  INSERT time — offer_versions are immutable (0003 trigger), so
   *  the source can never be added with an UPDATE afterwards. */
  async function makeOfferWithSource(
    groupId: string,
    ownerId: string,
    unitPriceMinor = 1000,
  ): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO offer_versions (id, group_id, version_no, title, unit_label, currency, pricing_kind, unit_price_minor, extra_per_unit_minor, extra_per_participant_minor, supplier_acceptance_source, created_by)
       VALUES ($1, $2, 1, 'test offer', 'unit', 'EGP', 'FINAL', $3, 0, 0, 'رسالة واتساب من المورد', $4)`,
      [id, groupId, unitPriceMinor, ownerId],
    );
    await pool.query(`UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`, [
      id,
      groupId,
    ]);
    return id;
  }

  async function setupCollectingGroup(options: {
    minUnits?: number;
    maxUnits?: number | null;
    unitPrice?: number;
  } = {}): Promise<{ ownerId: string; groupId: string; offerId: string }> {
    const ownerId = await makeUser(pool);
    const groupId = await makeGroup(pool, ownerId, {
      minUnits: options.minUnits ?? 2,
      maxUnits: options.maxUnits ?? 100,
      lifecycle: "COLLECTING",
    });
    const offerId = await makeOfferWithSource(groupId, ownerId, options.unitPrice ?? 1000);
    return { ownerId, groupId, offerId };
  }

  async function addReserved(
    groupId: string,
    offerId: string,
    quantity: number,
  ): Promise<{ userId: string; participationId: string }> {
    const userId = await makeUser(pool);
    const participationId = randomUUID();
    await pool.query(
      `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at)
       VALUES ($1, $2, $3, 'RESERVED', $4, $5, now())`,
      [participationId, groupId, userId, quantity, offerId],
    );
    await pool.query(
      `INSERT INTO group_memberships (group_id, user_id, status, approved_at)
       VALUES ($1, $2, 'APPROVED', now())`,
      [groupId, userId],
    );
    return { userId, participationId };
  }

  async function openRound(
    ownerId: string,
    groupId: string,
    offerId: string,
  ): Promise<{ id: string }> {
    return openConfirmationRound(
      actor(ownerId),
      groupId,
      {
        expectedRevision: await getRevision(groupId),
        offerVersionId: offerId,
        deadline: roundDeadlineIso(),
      },
      randomUUID(),
    );
  }

  /** A group with two RESERVED participations (qty 2 each) and an open round. */
  async function setupConfirmingGroup(): Promise<{
    ownerId: string;
    groupId: string;
    offerId: string;
    roundId: string;
    buyer1: { userId: string; participationId: string };
    buyer2: { userId: string; participationId: string };
  }> {
    const { ownerId, groupId, offerId } = await setupCollectingGroup({ minUnits: 2 });
    const buyer1 = await addReserved(groupId, offerId, 2);
    const buyer2 = await addReserved(groupId, offerId, 2);
    const round = await openRound(ownerId, groupId, offerId);
    return { ownerId, groupId, offerId, roundId: round.id, buyer1, buyer2 };
  }

  async function confirm(
    buyer: { userId: string; participationId: string },
    roundId: string,
    offerId: string,
    quantity = 2,
  ) {
    return confirmParticipation(
      actor(buyer.userId),
      buyer.participationId,
      { roundId, offerVersionId: offerId, quantity, acceptedTerms: true as const },
      randomUUID(),
    );
  }

  /* ------------------------------------------------------- open round */

  it("opens a round: COLLECTING -> CONFIRMING, freezes the offer, replay returns the same round", async () => {
    const { ownerId, groupId, offerId } = await setupCollectingGroup({ minUnits: 2 });
    await addReserved(groupId, offerId, 2);
    await addReserved(groupId, offerId, 2);
    const key = randomUUID();
    // A replay resends the byte-identical body (same revision, same
    // deadline) — a different payload on the same key is a CONFLICT.
    const openBody = {
      expectedRevision: 0,
      offerVersionId: offerId,
      deadline: roundDeadlineIso(),
    };
    const round = await openConfirmationRound(actor(ownerId), groupId, openBody, key);
    expect(round.status).toBe("OPEN");
    expect(round.offerVersionId).toBe(offerId);
    expect(await getGroupLifecycle(groupId)).toBe("CONFIRMING");
    const replay = await openConfirmationRound(actor(ownerId), groupId, openBody, key);
    expect(replay.id).toBe(round.id);
    const rounds = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM confirmation_rounds WHERE group_id = $1`,
      [groupId],
    );
    expect(Number(rounds.rows[0].n)).toBe(1);
    // A second round with a fresh key is refused while CONFIRMING.
    await expectApiError(
      openConfirmationRound(
        actor(ownerId),
        groupId,
        { expectedRevision: 1, offerVersionId: offerId, deadline: roundDeadlineIso() },
        randomUUID(),
      ),
      "INVALID_STATE",
    );
  });

  it("open-round validation: revision, owner, stale offer, minimum, deadline, FINAL offer, suspension", async () => {
    // Below minimum.
    const low = await setupCollectingGroup({ minUnits: 10 });
    await addReserved(low.groupId, low.offerId, 2);
    await expectApiError(openRound(low.ownerId, low.groupId, low.offerId), "INVALID_STATE");

    // Wrong revision.
    const { ownerId, groupId, offerId } = await setupCollectingGroup({ minUnits: 2 });
    await addReserved(groupId, offerId, 2);
    await addReserved(groupId, offerId, 2);
    await expectApiError(
      openConfirmationRound(
        actor(ownerId),
        groupId,
        { expectedRevision: 99, offerVersionId: offerId, deadline: roundDeadlineIso() },
        randomUUID(),
      ),
      "CONFLICT",
    );
    // Non-owner gets a neutral NOT_FOUND.
    const stranger = await makeUser(pool);
    await expectApiError(
      openConfirmationRound(
        actor(stranger),
        groupId,
        { expectedRevision: 0, offerVersionId: offerId, deadline: roundDeadlineIso() },
        randomUUID(),
      ),
      "NOT_FOUND",
    );
    // Stale offer version.
    await expectApiError(
      openConfirmationRound(
        actor(ownerId),
        groupId,
        { expectedRevision: 0, offerVersionId: randomUUID(), deadline: roundDeadlineIso() },
        randomUUID(),
      ),
      "STALE_OFFER",
    );
    // Past deadline.
    await expectApiError(
      openConfirmationRound(
        actor(ownerId),
        groupId,
        {
          expectedRevision: 0,
          offerVersionId: offerId,
          deadline: new Date(Date.now() - 60_000).toISOString(),
        },
        randomUUID(),
      ),
      "DEADLINE_PASSED",
    );
    // Deadline after the collection deadline (7 days out).
    await expectApiError(
      openConfirmationRound(
        actor(ownerId),
        groupId,
        { expectedRevision: 0, offerVersionId: offerId, deadline: futureIso(30) },
        randomUUID(),
      ),
      "VALIDATION",
    );
    // Suspended group fails closed.
    await pool.query(`UPDATE groups SET moderation = 'SUSPENDED' WHERE id = $1`, [groupId]);
    await expectApiError(openRound(ownerId, groupId, offerId), "FORBIDDEN");
    await pool.query(`UPDATE groups SET moderation = 'ACTIVE' WHERE id = $1`, [groupId]);
    // A non-FINAL offer cannot open a round.
    const owner2 = await makeUser(pool);
    const group2 = await makeGroup(pool, owner2, { minUnits: 1, lifecycle: "COLLECTING" });
    const estimateId = randomUUID();
    await pool.query(
      `INSERT INTO offer_versions (id, group_id, version_no, title, unit_label, currency, pricing_kind, created_by)
       VALUES ($1, $2, 1, 'estimate offer', 'unit', 'EGP', 'ESTIMATE', $3)`,
      [estimateId, group2, owner2],
    );
    await pool.query(`UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`, [
      estimateId,
      group2,
    ]);
    await addReserved(group2, estimateId, 1);
    await expectApiError(openRound(owner2, group2, estimateId), "INVALID_STATE");
  });

  /* ------------------------------------------------------------ confirm */

  it("confirms with the server-computed total; replay and same-snapshot re-confirm return the stored confirmation", async () => {
    const { buyer1, roundId, offerId } = await setupConfirmingGroup();
    const key = randomUUID();
    const done = await confirmParticipation(
      actor(buyer1.userId),
      buyer1.participationId,
      { roundId, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const },
      key,
    );
    expect(done.totalMinor).toBe("2000");
    expect(done.state).toBe("CONFIRMED");
    const replay = await confirmParticipation(
      actor(buyer1.userId),
      buyer1.participationId,
      { roundId, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const },
      key,
    );
    expect(replay.id).toBe(done.id);
    // A fresh key with the same snapshot returns the same confirmation,
    // it does not create a second one.
    const again = await confirm(buyer1, roundId, offerId, 2);
    expect(again.id).toBe(done.id);
    const rows = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM confirmations WHERE participation_id = $1`,
      [buyer1.participationId],
    );
    expect(Number(rows.rows[0].n)).toBe(1);
    const part = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE id = $1`,
      [buyer1.participationId],
    );
    expect(part.rows[0].state).toBe("CONFIRMED");
  });

  it("confirm rejects a stale snapshot, another user's participation, and a non-reserved state", async () => {
    const { buyer1, buyer2, roundId, offerId, groupId } = await setupConfirmingGroup();
    // Wrong quantity (frozen during confirmation).
    await expectApiError(confirm(buyer1, roundId, offerId, 3), "STALE_OFFER");
    // Wrong offer version.
    await expectApiError(confirm(buyer1, roundId, randomUUID(), 2), "STALE_OFFER");
    // Wrong round.
    await expectApiError(confirm(buyer1, randomUUID(), offerId, 2), "NOT_FOUND");
    // Another participant cannot confirm someone else's row.
    await expectApiError(
      confirmParticipation(
        actor(buyer2.userId),
        buyer1.participationId,
        { roundId, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const },
        randomUUID(),
      ),
      "NOT_FOUND",
    );
    // An INTERESTED (never reserved) participation cannot confirm.
    const interested = await makeUser(pool);
    const interestedId = randomUUID();
    await pool.query(
      `INSERT INTO participations (id, group_id, user_id, state, quantity)
       VALUES ($1, $2, $3, 'INTERESTED', 2)`,
      [interestedId, groupId, interested],
    );
    // A real INTERESTED participation always carries an APPROVED
    // membership (join creates both rows) — the fixture includes it
    // so this asserts the state rule, not the membership gate
    // (B02c §5: the membership recheck runs before the state checks).
    await pool.query(
      `INSERT INTO group_memberships (group_id, user_id, status, approved_at)
       VALUES ($1, $2, 'APPROVED', now())`,
      [groupId, interested],
    );
    await expectApiError(
      confirmParticipation(
        actor(interested),
        interestedId,
        { roundId, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const },
        randomUUID(),
      ),
      "INVALID_STATE",
    );
    // Suspended group blocks confirmation.
    await pool.query(`UPDATE groups SET moderation = 'SUSPENDED' WHERE id = $1`, [groupId]);
    await expectApiError(confirm(buyer2, roundId, offerId, 2), "FORBIDDEN");
  });

  it("round expiry settles the group back to COLLECTING and invalidates the confirmation (history kept)", async () => {
    const { buyer1, buyer2, roundId, offerId, groupId } = await setupConfirmingGroup();
    await confirm(buyer1, roundId, offerId, 2);
    await pool.query(
      `UPDATE confirmation_rounds SET deadline = now() - interval '1 hour' WHERE id = $1`,
      [roundId],
    );
    // Any later command settles the expired round first.
    await expectApiError(confirm(buyer2, roundId, offerId, 2), "INVALID_STATE");
    expect(await getGroupLifecycle(groupId)).toBe("COLLECTING");
    const round = await pool.query<{ status: string }>(
      `SELECT status FROM confirmation_rounds WHERE id = $1`,
      [roundId],
    );
    expect(round.rows[0].status).toBe("EXPIRED");
    const part = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE id = $1`,
      [buyer1.participationId],
    );
    expect(part.rows[0].state).toBe("RESERVED");
    const conf = await pool.query<{ invalidated_at: Date | null }>(
      `SELECT invalidated_at FROM confirmations WHERE round_id = $1`,
      [roundId],
    );
    expect(conf.rows.length).toBe(1);
    expect(conf.rows[0].invalidated_at).not.toBeNull();
  });

  /* ------------------------------------------------------------- reopen */

  it("reopens: round CANCELLED, CONFIRMED -> RESERVED, confirmations invalidated, deadline extended", async () => {
    const { ownerId, buyer1, roundId, offerId, groupId } = await setupConfirmingGroup();
    await confirm(buyer1, roundId, offerId, 2);
    const key = randomUUID();
    // A replay resends the byte-identical body.
    const reopenBody = {
      expectedRevision: await getRevision(groupId),
      collectionDeadline: futureIso(14),
    };
    const reopened = await reopenGroup(actor(ownerId), groupId, reopenBody, key);
    expect(reopened.lifecycle).toBe("COLLECTING");
    expect(await getGroupLifecycle(groupId)).toBe("COLLECTING");
    const round = await pool.query<{ status: string }>(
      `SELECT status FROM confirmation_rounds WHERE id = $1`,
      [roundId],
    );
    expect(round.rows[0].status).toBe("CANCELLED");
    const part = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE id = $1`,
      [buyer1.participationId],
    );
    expect(part.rows[0].state).toBe("RESERVED");
    const conf = await pool.query<{ invalidated_at: Date | null }>(
      `SELECT invalidated_at FROM confirmations WHERE round_id = $1`,
      [roundId],
    );
    expect(conf.rows[0].invalidated_at).not.toBeNull();
    const group = await pool.query<{ collection_deadline: Date }>(
      `SELECT collection_deadline FROM groups WHERE id = $1`,
      [groupId],
    );
    expect(group.rows[0].collection_deadline.getTime()).toBeGreaterThan(
      Date.now() + 13 * 24 * 60 * 60 * 1000,
    );
    // Replay returns the same group state; a second reopen is refused.
    const replay = await reopenGroup(actor(ownerId), groupId, reopenBody, key);
    expect(replay.lifecycle).toBe("COLLECTING");
    await expectApiError(
      reopenGroup(
        actor(ownerId),
        groupId,
        { expectedRevision: await getRevision(groupId) },
        randomUUID(),
      ),
      "INVALID_STATE",
    );
  });

  /* ------------------------------------------------------------ execute */

  it("executes once: one order + one item per confirmed participant, others NOT_SELECTED, confirmations kept live", async () => {
    const { ownerId, buyer1, buyer2, roundId, offerId, groupId } = await setupConfirmingGroup();
    // A third participant reserves but never confirms.
    const buyer3 = await addReserved(groupId, offerId, 2);
    await confirm(buyer1, roundId, offerId, 2);
    await confirm(buyer2, roundId, offerId, 2);
    const key = randomUUID();
    // A replay resends the byte-identical body.
    const executeBody = {
      expectedRevision: await getRevision(groupId),
      roundId,
      offerVersionId: offerId,
      externalReference: "SUP-123",
    };
    const order = await executeGroup(actor(ownerId), groupId, executeBody, key);
    expect(order.quantityTotal).toBe(4);
    expect(order.totalMinor).toBe("4000");
    expect(order.itemCount).toBe(2);
    expect(order.externalReference).toBe("SUP-123");
    expect(await getGroupLifecycle(groupId)).toBe("ORDERED");
    const orders = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM fulfillment_orders WHERE group_id = $1`,
      [groupId],
    );
    expect(Number(orders.rows[0].n)).toBe(1);
    const items = await pool.query<{ state: string; n: string }>(
      `SELECT state, COUNT(*) AS n FROM fulfillment_items WHERE order_id = $1 GROUP BY state`,
      [order.id],
    );
    expect(items.rows).toEqual([{ state: "PENDING", n: "2" }]);
    const states = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE group_id = $1 ORDER BY created_at`,
      [groupId],
    );
    expect(states.rows.map((r) => r.state).sort()).toEqual(["NOT_SELECTED", "ORDERED", "ORDERED"]);
    void buyer3;
    const round = await pool.query<{ status: string }>(
      `SELECT status FROM confirmation_rounds WHERE id = $1`,
      [roundId],
    );
    expect(round.rows[0].status).toBe("EXECUTED");
    // The executed confirmations stay live as the agreement record.
    const conf = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM confirmations WHERE round_id = $1 AND invalidated_at IS NULL`,
      [roundId],
    );
    expect(Number(conf.rows[0].n)).toBe(2);
    // Replay returns the same order; a fresh key is refused (ORDERED).
    const replay = await executeGroup(actor(ownerId), groupId, executeBody, key);
    expect(replay.id).toBe(order.id);
    await expectApiError(
      executeGroup(
        actor(ownerId),
        groupId,
        {
          expectedRevision: await getRevision(groupId),
          roundId,
          offerVersionId: offerId,
        },
        randomUUID(),
      ),
      "INVALID_STATE",
    );
  });

  it("execute refuses below-minimum confirmations, a stale round, and a suspended group", async () => {
    const { ownerId, buyer1, roundId, offerId, groupId } = await setupConfirmingGroup();
    await confirm(buyer1, roundId, offerId, 2);
    // Unknown round id.
    await expectApiError(
      executeGroup(
        actor(ownerId),
        groupId,
        {
          expectedRevision: await getRevision(groupId),
          roundId: randomUUID(),
          offerVersionId: offerId,
        },
        randomUUID(),
      ),
      "NOT_FOUND",
    );
    await pool.query(`UPDATE groups SET moderation = 'SUSPENDED' WHERE id = $1`, [groupId]);
    await expectApiError(
      executeGroup(
        actor(ownerId),
        groupId,
        { expectedRevision: await getRevision(groupId), roundId, offerVersionId: offerId },
        randomUUID(),
      ),
      "FORBIDDEN",
    );
    await pool.query(`UPDATE groups SET moderation = 'ACTIVE' WHERE id = $1`, [groupId]);

    // Below minimum: min 6 units, only 2 confirmed.
    const g2 = await setupCollectingGroup({ minUnits: 6 });
    const b1 = await addReserved(g2.groupId, g2.offerId, 2);
    await addReserved(g2.groupId, g2.offerId, 2);
    await addReserved(g2.groupId, g2.offerId, 2);
    const r2 = await openRound(g2.ownerId, g2.groupId, g2.offerId);
    await confirm(b1, r2.id, g2.offerId, 2);
    await expectApiError(
      executeGroup(
        actor(g2.ownerId),
        g2.groupId,
        { expectedRevision: await getRevision(g2.groupId), roundId: r2.id, offerVersionId: g2.offerId },
        randomUUID(),
      ),
      "INVALID_STATE",
    );
  });

  it("confirmation status read separates confirmed from reserved units; order read is owner-only", async () => {
    const { ownerId, buyer1, buyer2, roundId, offerId, groupId } = await setupConfirmingGroup();
    await addReserved(groupId, offerId, 2);
    await confirm(buyer1, roundId, offerId, 2);
    const status = await getConfirmationStatus(actor(ownerId), groupId);
    expect(status.lifecycle).toBe("CONFIRMING");
    expect(status.round?.id).toBe(roundId);
    expect(status.confirmedUnits).toBe(2);
    expect(status.confirmedParticipants).toBe(1);
    // Reserved counts every RESERVED/CONFIRMED row on the current
    // offer: 2 + 2 (the confirming group) + 2 (the third reservation).
    expect(status.reservedUnits).toBe(6);
    expect(status.minUnits).toBe(2);
    // A participant can read the status; a stranger cannot.
    const memberStatus = await getConfirmationStatus(actor(buyer2.userId), groupId);
    expect(memberStatus.confirmedUnits).toBe(2);
    const stranger = await makeUser(pool);
    await expectApiError(getConfirmationStatus(actor(stranger), groupId), "NOT_FOUND");
    // No order yet.
    expect(await getOrderForGroup(actor(ownerId), groupId)).toBeNull();
    await expectApiError(getOrderForGroup(actor(buyer1.userId), groupId), "NOT_FOUND");
  });

  /* --------------------------------------------------------- offer change */

  it("a material offer change during CONFIRMING supersedes the round and returns participants to INTERESTED", async () => {
    const { ownerId, buyer1, buyer2, roundId, offerId, groupId } = await setupConfirmingGroup();
    await confirm(buyer1, roundId, offerId, 2);
    const revision = await getRevision(groupId);
    await publishOffer(
      actor(ownerId),
      groupId,
      {
        expectedRevision: revision,
        offer: {
          title: "عرض جديد",
          unitLabel: "قطعة",
          pricingKind: "FINAL",
          currency: "EGP",
          unitPriceMinor: "1200",
          extraPerUnitMinor: "0",
          extraPerParticipantMinor: "0",
          supplierAcceptanceSource: "رسالة واتساب من المورد",
        },
      },
      randomUUID(),
    );
    expect(await getGroupLifecycle(groupId)).toBe("COLLECTING");
    const round = await pool.query<{ status: string }>(
      `SELECT status FROM confirmation_rounds WHERE id = $1`,
      [roundId],
    );
    expect(round.rows[0].status).toBe("SUPERSEDED");
    const states = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE group_id = $1 ORDER BY created_at`,
      [groupId],
    );
    expect(states.rows.map((r) => r.state)).toEqual(["INTERESTED", "INTERESTED"]);
    const conf = await pool.query<{ invalidated_at: Date | null }>(
      `SELECT invalidated_at FROM confirmations WHERE round_id = $1`,
      [roundId],
    );
    expect(conf.rows[0].invalidated_at).not.toBeNull();
    // The new offer can be confirmed in a fresh round.
    const group = await pool.query<{ current_offer_version_id: string }>(
      `SELECT current_offer_version_id FROM groups WHERE id = $1`,
      [groupId],
    );
    const newOfferId = group.rows[0].current_offer_version_id;
    expect(newOfferId).not.toBe(offerId);
    void buyer2;
  });

  /* ---------------------------------------------------------- concurrency */

  it("parallel confirms of one participation create exactly one confirmation", async () => {
    const { buyer1, roundId, offerId } = await setupConfirmingGroup();
    const results = await Promise.allSettled([
      confirm(buyer1, roundId, offerId, 2),
      confirm(buyer1, roundId, offerId, 2),
    ]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(2);
    const ids = results
      .filter(
        (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof confirm>>> =>
          r.status === "fulfilled",
      )
      .map((r) => r.value.id);
    expect(ids[0]).toBe(ids[1]);
    const rows = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM confirmations WHERE participation_id = $1`,
      [buyer1.participationId],
    );
    expect(Number(rows.rows[0].n)).toBe(1);
  });

  it("parallel executes create exactly one order", async () => {
    const { ownerId, buyer1, buyer2, roundId, offerId, groupId } = await setupConfirmingGroup();
    await confirm(buyer1, roundId, offerId, 2);
    await confirm(buyer2, roundId, offerId, 2);
    const revision = await getRevision(groupId);
    const results = await Promise.allSettled([
      executeGroup(
        actor(ownerId),
        groupId,
        { expectedRevision: revision, roundId, offerVersionId: offerId },
        randomUUID(),
      ),
      executeGroup(
        actor(ownerId),
        groupId,
        { expectedRevision: revision, roundId, offerVersionId: offerId },
        randomUUID(),
      ),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    const code = (rejected[0] as PromiseRejectedResult).reason?.code as string;
    expect(["CONFLICT", "INVALID_STATE"]).toContain(code);
    const orders = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM fulfillment_orders WHERE group_id = $1`,
      [groupId],
    );
    expect(Number(orders.rows[0].n)).toBe(1);
  });

  it("confirm vs withdraw race ends consistent: never WITHDRAWN with a live confirmation", async () => {
    const { buyer1, roundId, offerId, groupId } = await setupConfirmingGroup();
    const results = await Promise.allSettled([
      confirm(buyer1, roundId, offerId, 2),
      withdrawParticipation(actor(buyer1.userId), buyer1.participationId, randomUUID()),
    ]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    const part = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE id = $1`,
      [buyer1.participationId],
    );
    const state = part.rows[0].state;
    const live = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM confirmations WHERE participation_id = $1 AND invalidated_at IS NULL`,
      [buyer1.participationId],
    );
    const liveCount = Number(live.rows[0].n);
    if (state === "WITHDRAWN") {
      expect(liveCount).toBe(0);
    } else {
      expect(state).toBe("CONFIRMED");
      expect(liveCount).toBe(1);
    }
    void groupId;
  });

  it("confirm vs offer-change race ends consistent: no live confirmation on a superseded round", async () => {
    const { ownerId, buyer1, roundId, offerId, groupId } = await setupConfirmingGroup();
    const revision = await getRevision(groupId);
    const results = await Promise.allSettled([
      confirm(buyer1, roundId, offerId, 2),
      publishOffer(
        actor(ownerId),
        groupId,
        {
          expectedRevision: revision,
          offer: {
            title: "عرض جديد",
            unitLabel: "قطعة",
            pricingKind: "FINAL",
            currency: "EGP",
            unitPriceMinor: "1200",
            extraPerUnitMinor: "0",
            extraPerParticipantMinor: "0",
            supplierAcceptanceSource: "رسالة واتساب من المورد",
          },
        },
        randomUUID(),
      ),
    ]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect(await getGroupLifecycle(groupId)).toBe("COLLECTING");
    const round = await pool.query<{ status: string }>(
      `SELECT status FROM confirmation_rounds WHERE id = $1`,
      [roundId],
    );
    expect(round.rows[0].status).toBe("SUPERSEDED");
    const live = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM confirmations WHERE round_id = $1 AND invalidated_at IS NULL`,
      [roundId],
    );
    expect(Number(live.rows[0].n)).toBe(0);
    const part = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE id = $1`,
      [buyer1.participationId],
    );
    expect(part.rows[0].state).toBe("INTERESTED");
  });

  it("last-unit join race: with maxUnits 2, three parallel joins yield exactly two reservations", async () => {
    const ownerId = await makeUser(pool);
    const groupId = await makeGroup(pool, ownerId, {
      minUnits: 1,
      maxUnits: 2,
      lifecycle: "COLLECTING",
    });
    const offerId = await makeOfferWithSource(groupId, ownerId, 1000);
    const joiners = [await makeUser(pool), await makeUser(pool), await makeUser(pool)];
    const results = await Promise.allSettled(
      joiners.map((userId) =>
        joinGroup(
          actor(userId),
          groupId,
          { quantity: 1, offerVersionId: offerId, acceptedTerms: true as const },
          randomUUID(),
        ),
      ),
    );
    const reserved = results.filter(
      (r) => r.status === "fulfilled" && r.value.state === "RESERVED",
    ).length;
    const failed = results.filter(
      (r) => r.status === "rejected" && (r.reason as ApiError)?.code === "CAPACITY_FULL",
    ).length;
    expect(reserved).toBe(2);
    expect(failed).toBe(1);
    const total = await pool.query<{ total: string }>(
      `SELECT COALESCE(SUM(quantity), 0) AS total FROM participations WHERE group_id = $1 AND state = 'RESERVED'`,
      [groupId],
    );
    expect(Number(total.rows[0].total)).toBe(2);
  });
});
