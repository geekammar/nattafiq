/**
 * B02 Workstream D — integration tests (real PostgreSQL).
 *
 *  - notification creation inside the business transaction: committed
 *    → visible, rolled back → absent (outbox pattern);
 *  - dedup: the same event twice → one row;
 *  - read/unread transitions + per-user authorization (user A cannot
 *    read user B's notifications);
 *  - wired triggers: approve → MEMBERSHIP_APPROVED, promote →
 *    WAITLIST_PROMOTED, new offer → FINAL_OFFER_AVAILABLE, threshold →
 *    MINIMUM_REACHED, cancel → GROUP_CANCELLED; round opened →
 *    CONFIRMATION_OPENED (+ CONFIRMATION_DEADLINE_SOON when the
 *    deadline is within 24h), execute → ORDER_EXECUTED, payment
 *    acknowledged → PAYMENT_ACKNOWLEDGED, start-fulfillment →
 *    FULFILLMENT_READY, issue reported/resolved → DELIVERY_ISSUE;
 *  - founder-console aggregations against seeded data (modules/analytics);
 *  - invitation listing: metadata only, no token/hash anywhere in the
 *    returned DTO;
 *  - push-subscription lifecycle: subscribe → revoke → expired cleanup
 *    → re-subscribe revives.
 *
 * Joiners are fresh users (makeUser), not the shared fixture buyers, so
 * these tests never consume the fixture accounts' join rate-limit
 * budget shared with the B01 suites on the same database.
 *
 * Requires DATABASE_URL (and MIGRATION_DATABASE_URL, defaulting to
 * DATABASE_URL). Applies migrations in beforeAll (0001–0004, the
 * integrator's 0004 — uncommitted in this worktree, for local testing)
 * and seeds the fixture users. Skips gracefully when DATABASE_URL is
 * unset — CI must set it.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { FIXTURE_IDS, makeGroup, makeOffer, makeUser, seedFixtureUsers } from "./b01-helpers";
import type { Actor } from "@/infra/auth/adapter";
import { closePool } from "@/infra/db/client";
import { withTransaction } from "@/infra/db/transactions";
import {
  countUnreadNotifications,
  createNotificationInTx,
  createPushSubscription,
  getNotification,
  getPushConfigStatus,
  listGroupInvitations,
  listNotifications,
  listPushSubscriptions,
  markAllNotificationsRead,
  markNotificationRead,
  notifyGroupMembersInTx,
  revokePushEndpoint,
  revokePushSubscription,
} from "@/modules/notifications/service";
import { getFounderConsole } from "@/modules/analytics/service";
import {
  approveParticipation,
  joinGroup,
  promoteParticipation,
  withdrawParticipation,
} from "@/modules/participation/service";
import { cancelGroup, createInvitation, redeemInvitation } from "@/modules/groups/service";
import { publishOffer } from "@/modules/offers/service";
import { confirmParticipation, openConfirmationRound } from "@/modules/commitment/service";
import {
  executeGroup,
  reportDelivery,
  reportIssue,
  resolveIssue,
  startFulfillment,
} from "@/modules/fulfillment/service";
import { acknowledgePaymentReport, createPaymentReport } from "@/modules/payment/service";
import { isExternalPaymentEnabled } from "@/infra/crypto/payment-instructions";
import { ApiError } from "@/shared/errors";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const MIGRATION_URL = process.env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
const hasDb = Boolean(DATABASE_URL);

if (!hasDb) {
  console.warn("[integration] DATABASE_URL is not set — integration tests are SKIPPED (CI must set it).");
}

function actor(userId: string, subject: string, displayName: string, issuer = "dev-fixture"): Actor {
  return {
    userId,
    issuer,
    authSubject: subject,
    displayName,
    verified: true,
    suspended: false,
    isAdmin: false,
    mfaVerified: false,
    adminReverifiedAt: null,
  };
}
const organizer = () => actor(FIXTURE_IDS.organizer, "fixture-organizer", "منظّم تجريبي");
const organizer2 = () => actor(FIXTURE_IDS.organizer2, "fixture-organizer-2", "منظّم تجريبي ثانٍ");
const buyer = () => actor(FIXTURE_IDS.buyer, "fixture-buyer", "مشترٍ تجريبي");
const buyer2 = () => actor(FIXTURE_IDS.buyer2, "fixture-buyer-2", "مشترٍ تجريبي ثانٍ");

const key = () => `key-${randomUUID()}`;

describe.runIf(hasDb)("B02 notifications + founder console (real PostgreSQL)", () => {
  let pool: Pool;

  /** Fresh joiner (own rate-limit budget, own notification scope). */
  async function freshJoiner(): Promise<Actor> {
    const id = await makeUser(pool);
    return actor(id, `subject-${id}`, "مشترٍ تجريبي جديد", "test");
  }

  /** Direct RESERVED participation (test setup only — same pattern as
   *  the b02-commitment suite): the member holds a reservation on the
   *  current offer version. */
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

  beforeAll(async () => {
    // Private-external payment reports need the mode enabled (same
    // test-only key setup as the b02-payments suite — synthetic key,
    // never a real one).
    if (!process.env.PAYMENT_INSTRUCTIONS_KEY_V1) {
      process.env.PAYMENT_INSTRUCTIONS_KEY_V1 = randomBytes(32).toString("base64");
    }
    process.env.FEATURE_PRIVATE_EXTERNAL_PAYMENT = "true";
    const client = new Client({ connectionString: MIGRATION_URL });
    await client.connect();
    try {
      const db = drizzle(client);
      await migrate(db, { migrationsFolder: "./drizzle" });
    } finally {
      await client.end();
    }
    pool = new Pool({ connectionString: DATABASE_URL, max: 5 });
    await seedFixtureUsers(pool);
  });

  afterAll(async () => {
    await pool.end();
    await closePool();
  });

  it("committed notification is visible; rolled-back one is absent", async () => {
    const userId = FIXTURE_IDS.buyer;
    const committed = await withTransaction(async (tx) => {
      const made = await createNotificationInTx(tx, {
        userId,
        eventType: "OFFER_CHANGED",
        entityId: `tx-commit-${randomUUID()}`,
        groupId: null,
        deepLink: "/notifications",
      });
      return made?.id ?? null;
    });
    expect(committed).not.toBeNull();
    const seen = await getNotification(buyer(), committed as string);
    expect(seen.eventType).toBe("OFFER_CHANGED");

    const rolledBackEntity = `tx-rollback-${randomUUID()}`;
    await expect(
      withTransaction(async (tx) => {
        await createNotificationInTx(tx, {
          userId,
          eventType: "OFFER_CHANGED",
          entityId: rolledBackEntity,
          groupId: null,
          deepLink: "/notifications",
        });
        throw new Error("force rollback");
      }),
    ).rejects.toThrow("force rollback");
    const after = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM notifications WHERE dedupe_key = $1`,
      [`OFFER_CHANGED:${userId}:${rolledBackEntity}`],
    );
    expect(Number(after.rows[0].n)).toBe(0);
  });

  it("dedup: the same event twice creates one row", async () => {
    const userId = FIXTURE_IDS.buyer2;
    const entityId = `dedup-${randomUUID()}`;
    const first = await withTransaction((tx) =>
      createNotificationInTx(tx, {
        userId,
        eventType: "MINIMUM_REACHED",
        entityId,
        groupId: null,
        deepLink: "/notifications",
      }),
    );
    const second = await withTransaction((tx) =>
      createNotificationInTx(tx, {
        userId,
        eventType: "MINIMUM_REACHED",
        entityId,
        groupId: null,
        deepLink: "/notifications",
      }),
    );
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    const rows = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM notifications WHERE dedupe_key = $1`,
      [`MINIMUM_REACHED:${userId}:${entityId}`],
    );
    expect(Number(rows.rows[0].n)).toBe(1);
  });

  it("read/unread transitions and per-user authorization", async () => {
    const userId = FIXTURE_IDS.buyer;
    const made = await withTransaction((tx) =>
      createNotificationInTx(tx, {
        userId,
        eventType: "GROUP_CANCELLED",
        entityId: `authz-${randomUUID()}`,
        groupId: null,
        deepLink: "/notifications",
      }),
    );
    expect(made).not.toBeNull();
    const id = made!.id;

    // Another user cannot read it, mark it, or see it in their list.
    await expect(getNotification(buyer2(), id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(markNotificationRead(buyer2(), id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const otherList = await listNotifications(buyer2(), { limit: 50, cursor: null });
    expect(otherList.data.some((n) => n.id === id)).toBe(false);

    // The owner reads it: unread count drops, read_at is set.
    const unreadBefore = await countUnreadNotifications(buyer());
    expect(unreadBefore).toBeGreaterThanOrEqual(1);
    const read = await markNotificationRead(buyer(), id);
    expect(read.readAt).not.toBeNull();
    expect(await countUnreadNotifications(buyer())).toBe(unreadBefore - 1);

    // Read-all marks the rest.
    const marked = await markAllNotificationsRead(buyer());
    expect(marked.marked).toBeGreaterThanOrEqual(0);
    expect(await countUnreadNotifications(buyer())).toBe(0);
  });

  it("fan-out notifies reserved members + organizer, once each", async () => {
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, { minUnits: 5 });
    const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    for (const [userId, qty] of [
      [FIXTURE_IDS.buyer, 1],
      [FIXTURE_IDS.buyer2, 1],
    ] as const) {
      await pool.query(
        `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id)
         VALUES ($1, $2, $3, 'RESERVED', $4, $5)`,
        [randomUUID(), groupId, userId, qty, offerId],
      );
    }
    const entityId = `round-${randomUUID()}`;
    const input = {
      groupId,
      eventType: "CONFIRMATION_OPENED" as const,
      entityId,
      deepLink: "/notifications",
      includeOrganizer: true,
    };
    const created = await withTransaction((tx) => notifyGroupMembersInTx(tx, input));
    expect(created).toBe(3);
    // Replaying the same fan-out creates nothing new.
    const replayed = await withTransaction((tx) => notifyGroupMembersInTx(tx, input));
    expect(replayed).toBe(0);
  });

  it("approve → MEMBERSHIP_APPROVED for the member only", async () => {
    const joiner = await freshJoiner();
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      minUnits: 1,
    });
    await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    const group = await pool.query<{ current_offer_version_id: string; public_slug: string }>(
      `SELECT current_offer_version_id, public_slug FROM groups WHERE id = $1`,
      [groupId],
    );
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    const redeemed = await redeemInvitation(
      joiner,
      { token: invitation.token, quantity: 1 },
      key(),
    );
    expect(redeemed.state).toBe("PENDING_APPROVAL");
    const approved = await approveParticipation(
      organizer(),
      redeemed.participationId,
      { expectedRevision: 0 },
      key(),
    );
    expect(approved.state).toBe("RESERVED");
    const mine = await listNotifications(joiner, { limit: 50, cursor: null });
    const note = mine.data.find(
      (n) => n.eventType === "MEMBERSHIP_APPROVED" && n.participationId === redeemed.participationId,
    );
    expect(note).toBeDefined();
    expect(note!.deepLink).toBe(`/g/${group.rows[0].public_slug}`);
    // The organizer does not receive the member's approval notification.
    const orgList = await listNotifications(organizer(), { limit: 50, cursor: null });
    expect(
      orgList.data.some(
        (n) => n.eventType === "MEMBERSHIP_APPROVED" && n.participationId === redeemed.participationId,
      ),
    ).toBe(false);
  });

  it("new FINAL offer → FINAL_OFFER_AVAILABLE; cancel → GROUP_CANCELLED", async () => {
    const joiner = await freshJoiner();
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer2, { minUnits: 1 });
    const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer2);
    const joined = await joinGroup(
      joiner,
      groupId,
      { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
      key(),
    );
    expect(joined.state).toBe("RESERVED");

    const updated = await publishOffer(
      organizer2(),
      groupId,
      {
        expectedRevision: 0,
        offer: {
          title: "عرض جديد نهائي",
          unitLabel: "قطعة",
          pricingKind: "FINAL",
          currency: "EGP",
          unitPriceMinor: "2000",
          extraPerUnitMinor: "0",
          extraPerParticipantMinor: "0",
          supplierAcceptanceSource: "المورّد أكّد هاتفيًا",
        },
      },
      key(),
    );
    expect(updated.versionNo).toBe(2);
    const afterOffer = await listNotifications(joiner, { limit: 50, cursor: null });
    expect(
      afterOffer.data.some(
        (n) => n.eventType === "FINAL_OFFER_AVAILABLE" && n.participationId === joined.participationId,
      ),
    ).toBe(true);

    await cancelGroup(organizer2(), groupId, { expectedRevision: 1, reason: "اختبار الإلغاء" }, key());
    const afterCancel = await listNotifications(joiner, { limit: 50, cursor: null });
    expect(afterCancel.data.some((n) => n.eventType === "GROUP_CANCELLED" && n.groupId === groupId)).toBe(true);
  });

  it("threshold → MINIMUM_REACHED for organizer + reserved members", async () => {
    const joinerA = await freshJoiner();
    const joinerB = await freshJoiner();
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, { minUnits: 2 });
    const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    await joinGroup(
      joinerA,
      groupId,
      { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
      key(),
    );
    // Second join crosses the minimum of 2.
    await joinGroup(
      joinerB,
      groupId,
      { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
      key(),
    );
    for (const a of [organizer(), joinerA, joinerB]) {
      const list = await listNotifications(a, { limit: 50, cursor: null });
      expect(list.data.some((n) => n.eventType === "MINIMUM_REACHED" && n.groupId === groupId)).toBe(true);
    }
  });

  it("promote → WAITLIST_PROMOTED for the promoted member", async () => {
    const joinerA = await freshJoiner();
    const joinerB = await freshJoiner();
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, { minUnits: 1, maxUnits: 1 });
    const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    const first = await joinGroup(
      joinerA,
      groupId,
      { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
      key(),
    );
    expect(first.state).toBe("RESERVED");
    const second = await joinGroup(
      joinerB,
      groupId,
      { quantity: 1, offerVersionId: offerId, acceptedTerms: true, waitlistIfFull: true },
      key(),
    );
    expect(second.state).toBe("WAITLISTED");
    // Free capacity, then promote the waitlisted member.
    await withdrawParticipation(joinerA, first.participationId, key());
    await promoteParticipation(organizer(), second.participationId, { expectedRevision: 0 }, key());
    const list = await listNotifications(joinerB, { limit: 50, cursor: null });
    expect(
      list.data.some(
        (n) => n.eventType === "WAITLIST_PROMOTED" && n.participationId === second.participationId,
      ),
    ).toBe(true);
  });

  it("confirmation/execution/fulfillment triggers: opened → executed → ready → issue → resolved", async () => {
    const ownerId = await makeUser(pool);
    const owner = actor(ownerId, `subject-${ownerId}`, "منظّم تجريبي", "test");
    const groupId = await makeGroup(pool, ownerId, {
      visibility: "PRIVATE",
      paymentPolicy: "COD",
      fulfillmentPolicy: "SUPPLIER",
      minUnits: 2,
      maxUnits: 10,
    });
    const offerId = await makeOffer(pool, groupId, ownerId);
    const buyer1 = await addReserved(groupId, offerId, 2);
    const buyer2 = await addReserved(groupId, offerId, 1);
    const buyer1Actor = actor(buyer1.userId, `subject-${buyer1.userId}`, "مشترٍ", "test");
    const buyer2Actor = actor(buyer2.userId, `subject-${buyer2.userId}`, "مشترٍ", "test");

    const hasNote = async (a: Actor, eventType: string, gid: string): Promise<boolean> => {
      const list = await listNotifications(a, { limit: 50, cursor: null });
      return list.data.some((n) => n.eventType === eventType && n.groupId === gid);
    };

    // Round opens with a 2-day deadline: CONFIRMATION_OPENED for both
    // reserved members, no deadline-soon (deadline > 24h away), none
    // for the organizer.
    const round = await openConfirmationRound(
      owner,
      groupId,
      {
        expectedRevision: 0,
        offerVersionId: offerId,
        deadline: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      },
      key(),
    );
    expect(await hasNote(buyer1Actor, "CONFIRMATION_OPENED", groupId)).toBe(true);
    expect(await hasNote(buyer2Actor, "CONFIRMATION_OPENED", groupId)).toBe(true);
    expect(await hasNote(owner, "CONFIRMATION_OPENED", groupId)).toBe(false);
    expect(await hasNote(buyer1Actor, "CONFIRMATION_DEADLINE_SOON", groupId)).toBe(false);

    // Only buyer1 confirms (qty 2 = the minimum); buyer2 stays
    // RESERVED and becomes NOT_SELECTED at execution.
    await confirmParticipation(
      buyer1Actor,
      buyer1.participationId,
      { roundId: round.id, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const },
      key(),
    );
    const revision = await pool.query<{ revision: number }>(
      `SELECT revision FROM groups WHERE id = $1`,
      [groupId],
    );
    const order = await executeGroup(
      owner,
      groupId,
      { expectedRevision: revision.rows[0].revision, roundId: round.id, offerVersionId: offerId },
      key(),
    );
    expect(await hasNote(buyer1Actor, "ORDER_EXECUTED", groupId)).toBe(true);
    expect(await hasNote(owner, "ORDER_EXECUTED", groupId)).toBe(true);
    expect(await hasNote(buyer2Actor, "ORDER_EXECUTED", groupId)).toBe(false);

    // Fulfillment starts: readiness goes to the selected member only.
    const started = await startFulfillment(owner, order.id, {}, key());
    expect(started.lifecycle).toBe("FULFILLING");
    expect(await hasNote(buyer1Actor, "FULFILLMENT_READY", groupId)).toBe(true);
    expect(await hasNote(buyer2Actor, "FULFILLMENT_READY", groupId)).toBe(false);

    // Delivery issue: member + organizer each get one; resolving adds
    // a second one for the organizer only (the member recorded their
    // own outcome).
    const item = await pool.query<{ id: string }>(
      `SELECT id FROM fulfillment_items WHERE participation_id = $1`,
      [buyer1.participationId],
    );
    const itemId = item.rows[0].id;
    await reportDelivery(owner, itemId, {}, key());
    await reportIssue(buyer1Actor, itemId, { issueCode: "DAMAGED", details: "test" }, key());
    const countIssues = async (a: Actor): Promise<number> => {
      const list = await listNotifications(a, { limit: 50, cursor: null });
      return list.data.filter((n) => n.eventType === "DELIVERY_ISSUE" && n.groupId === groupId).length;
    };
    expect(await countIssues(buyer1Actor)).toBe(1);
    expect(await countIssues(owner)).toBe(1);
    await resolveIssue(buyer1Actor, itemId, { outcome: "RECEIVED" }, key());
    expect(await countIssues(buyer1Actor)).toBe(1);
    expect(await countIssues(owner)).toBe(2);
  });

  it("round opened with a deadline within 24h also fires CONFIRMATION_DEADLINE_SOON", async () => {
    const ownerId = await makeUser(pool);
    const owner = actor(ownerId, `subject-${ownerId}`, "منظّم تجريبي", "test");
    const groupId = await makeGroup(pool, ownerId, {
      visibility: "PRIVATE",
      paymentPolicy: "COD",
      fulfillmentPolicy: "SUPPLIER",
      minUnits: 1,
      maxUnits: 10,
    });
    const offerId = await makeOffer(pool, groupId, ownerId);
    const buyer1 = await addReserved(groupId, offerId, 1);
    const buyer1Actor = actor(buyer1.userId, `subject-${buyer1.userId}`, "مشترٍ", "test");
    await openConfirmationRound(
      owner,
      groupId,
      {
        expectedRevision: 0,
        offerVersionId: offerId,
        deadline: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
      },
      key(),
    );
    const list = await listNotifications(buyer1Actor, { limit: 50, cursor: null });
    expect(list.data.some((n) => n.eventType === "CONFIRMATION_OPENED" && n.groupId === groupId)).toBe(true);
    expect(list.data.some((n) => n.eventType === "CONFIRMATION_DEADLINE_SOON" && n.groupId === groupId)).toBe(true);
  });

  it("payment report acknowledged → PAYMENT_ACKNOWLEDGED for the reporter only", async () => {
    expect(isExternalPaymentEnabled()).toBe(true);
    // Seed an ORDERED private-external group in SQL (execution is
    // workstream A; same pattern as the b02-payments suite).
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
      minUnits: 1,
    });
    await pool.query(`UPDATE groups SET lifecycle = 'ORDERED' WHERE id = $1`, [groupId]);
    const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer, 1, 15000);
    const roundId = randomUUID();
    await pool.query(
      `INSERT INTO confirmation_rounds (id, group_id, offer_version_id, status, deadline, opened_by, closed_at)
       VALUES ($1, $2, $3, 'EXECUTED', now() + interval '1 day', $4, now())`,
      [roundId, groupId, offerId, FIXTURE_IDS.organizer],
    );
    const orderId = randomUUID();
    await pool.query(
      `INSERT INTO fulfillment_orders
         (id, group_id, offer_version_id, round_id, executed_by, quantity_total, total_minor, currency, supplier_snapshot, terms_snapshot, executed_at)
       VALUES ($1, $2, $3, $4, $5, 1, 15000, 'EGP', '{}'::jsonb, '{}'::jsonb, now())`,
      [orderId, groupId, offerId, roundId, FIXTURE_IDS.organizer],
    );
    const partId = randomUUID();
    await pool.query(
      `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at)
       VALUES ($1, $2, $3, 'ORDERED', 1, $4, now())`,
      [partId, groupId, FIXTURE_IDS.buyer, offerId],
    );
    const report = await createPaymentReport(
      buyer(),
      partId,
      { amountMinor: "15000", kind: "PAYMENT_REPORTED" },
      key(),
    );
    const acked = await acknowledgePaymentReport(organizer(), report.id, {}, key());
    expect(acked.state).toBe("ACKNOWLEDGED");
    const mine = await listNotifications(buyer(), { limit: 50, cursor: null });
    expect(
      mine.data.some((n) => n.eventType === "PAYMENT_ACKNOWLEDGED" && n.participationId === partId),
    ).toBe(true);
    const orgList = await listNotifications(organizer(), { limit: 50, cursor: null });
    expect(
      orgList.data.some((n) => n.eventType === "PAYMENT_ACKNOWLEDGED" && n.participationId === partId),
    ).toBe(false);
  });

  it("founder console aggregates seeded data (modules/analytics)", async () => {
    // Attention fixtures: a CONFIRMING group below minimum, and an
    // ORDERED group past its fulfillment due date.
    await makeGroup(pool, FIXTURE_IDS.organizer, { lifecycle: "CONFIRMING", minUnits: 5 });
    const overdueId = await makeGroup(pool, FIXTURE_IDS.organizer, { lifecycle: "ORDERED" });
    await pool.query(`UPDATE groups SET fulfillment_due_at = now() - interval '1 day' WHERE id = $1`, [overdueId]);

    const consoleData = await getFounderConsole();
    expect(consoleData.publishedGroups).toBeGreaterThanOrEqual(1);
    expect(consoleData.reservations).toBeGreaterThanOrEqual(1);
    expect(consoleData.groupsRequiringAttention).toBeGreaterThanOrEqual(2);
    expect(consoleData.overdueFulfillment).toBeGreaterThanOrEqual(1);
    expect(consoleData.conversionByCohort.length).toBeGreaterThanOrEqual(1);
    const thisMonth = new Date().toISOString().slice(0, 7);
    const cohort = consoleData.conversionByCohort.find((c) => c.cohort === thisMonth);
    expect(cohort).toBeDefined();
    expect(cohort!.groupsPublished).toBeGreaterThanOrEqual(1);
    expect(cohort!.reservations).toBeGreaterThanOrEqual(1);
  });

  it("invitation listing returns metadata only — no token or hash", async () => {
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, { visibility: "PRIVATE" });
    const created = await createInvitation(organizer(), groupId, {}, key());
    expect(created.token).toBeTruthy();
    const tokenHash = createHash("sha256").update(created.token, "utf8").digest("hex");

    const listed = await listGroupInvitations(organizer(), groupId, { limit: 20, cursor: null });
    expect(listed.data.length).toBe(1);
    const row = listed.data[0];
    expect(row.id).toBe(created.id);
    expect(row.groupId).toBe(groupId);
    const serialized = JSON.stringify(listed);
    expect(serialized).not.toContain(created.token);
    expect(serialized).not.toContain(tokenHash);
    expect(serialized).not.toContain("token");

    // Non-organizer and unknown group are refused.
    await expect(listGroupInvitations(buyer(), groupId, { limit: 20, cursor: null })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      listGroupInvitations(organizer(), randomUUID(), { limit: 20, cursor: null }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("push subscriptions: subscribe → list (no keys) → revoke → expired cleanup → revive", async () => {
    const joiner = await freshJoiner();
    const endpoint = `https://push.example.invalid/sub/${randomUUID()}`;
    // Keys are generated per run — never hardcode key-looking literals
    // (the secret scanner flags them, and example keys are not secrets).
    const p256dh = randomBytes(65).toString("base64url");
    const auth = randomBytes(16).toString("base64url");
    const sub = await createPushSubscription(joiner, {
      endpoint,
      p256dh,
      auth,
    });
    expect(sub.endpoint).toBe(endpoint);
    const listed = await listPushSubscriptions(joiner);
    expect(listed.some((s) => s.id === sub.id)).toBe(true);
    expect(JSON.stringify(listed)).not.toContain(p256dh);

    // Another user sees none of them and cannot revoke them.
    expect(await listPushSubscriptions(buyer2())).toHaveLength(0);
    await expect(revokePushSubscription(buyer2(), sub.id)).rejects.toMatchObject({ code: "NOT_FOUND" });

    await revokePushSubscription(joiner, sub.id);
    expect(await listPushSubscriptions(joiner)).toHaveLength(0);
    // Revoking twice is still a success (replay-safe DELETE).
    await revokePushSubscription(joiner, sub.id);

    // Re-subscribe revives the same endpoint; expired-endpoint cleanup
    // (410/404) revokes it again.
    const revived = await createPushSubscription(joiner, {
      endpoint,
      p256dh,
      auth,
    });
    expect(revived.id).toBe(sub.id);
    expect(await revokePushEndpoint(endpoint)).toBe(true);
    expect(await listPushSubscriptions(joiner)).toHaveLength(0);
    expect(await revokePushEndpoint(endpoint)).toBe(false);
  });

  it("push delivery reports PENDING without VAPID keys", async () => {
    const status = getPushConfigStatus();
    expect(status.configured).toBe(false);
    expect(status.reason).toMatch(/pending/i);
  });

  it("notification text never carries amounts or digits; links must be internal", async () => {
    await expect(
      withTransaction((tx) =>
        createNotificationInTx(tx, {
          userId: FIXTURE_IDS.buyer,
          eventType: "PAYMENT_ACKNOWLEDGED",
          entityId: `digits-${randomUUID()}`,
          groupId: null,
          title: "تم تأكيد دفع 500",
          deepLink: "/notifications",
        }),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      withTransaction((tx) =>
        createNotificationInTx(tx, {
          userId: FIXTURE_IDS.buyer,
          eventType: "PAYMENT_ACKNOWLEDGED",
          entityId: `link-${randomUUID()}`,
          groupId: null,
          deepLink: "https://evil.example/x",
        }),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("service errors are ApiError with stable codes", async () => {
    const err = await getNotification(buyer(), randomUUID()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
  });
});
