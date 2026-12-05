/**
 * B02 final closure (§4) — historical agreement reads on REAL PostgreSQL.
 *
 * Requires DATABASE_URL pointing at a disposable test database (the
 * suite applies migrations itself and skips gracefully when it is
 * unset — run with the database URL set inline, e.g.
 * `DATABASE_URL=postgres://user:pass@localhost:5432/db pnpm test:db`.
 *
 * Covers, through the real service layer (join/accept/offer/round/
 * confirm/execute/deliver/receive):
 *  - GET-equivalent getGroupHistory: owner sees all offer versions,
 *    all rounds, the executed order snapshot (incl. the owner-only
 *    externalReference), and per-participant agreement records;
 *    an approved member sees the same aggregates but ONLY their own
 *    confirmations (no `participants` section at all); a guest on a
 *    public group sees the aggregate history; a stranger/guest on a
 *    private group gets neutral NOT_FOUND.
 *  - GET-equivalent getMyHistory: a participant sees only their own
 *    confirmations and their own fulfillment item (final agreed
 *    quantity/total, delivery/receipt outcome); a guest is refused.
 *  - The misleading-zero fix: after execution (and after completion),
 *    group detail, the public DTO, and my-groups summaries show the
 *    executed order's quantities (4 units / 2 participants), not 0.
 *  - No payment instructions, private contact, or invitation tokens
 *    appear anywhere in a history DTO.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { ApiError } from "@/shared/errors";
import { decodeCursor } from "@/shared/pagination";
import type { Actor } from "@/infra/auth/adapter";
import { makeGroup, makeOffer, makeUser } from "./b01-helpers";
import { confirmParticipation, openConfirmationRound } from "@/modules/commitment/service";
import {
  executeGroup,
  listFulfillmentItemsForGroup,
  receiveItem,
  reportDelivery,
  startFulfillment,
} from "@/modules/fulfillment/service";
import { getGroupHistory, getMyHistory } from "@/modules/history/service";
import { publishOffer } from "@/modules/offers/service";
import { acceptOffer, listMyParticipations } from "@/modules/participation/service";
import { getGroupDetail, getPublicGroupBySlug, listMyGroups } from "@/modules/groups/service";

const DATABASE_URL = process.env["DATABASE_URL"];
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

function guestActor(): Actor {
  return {
    userId: null,
    issuer: "test",
    authSubject: "",
    displayName: null,
    verified: false,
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

describe.runIf(hasDb)("B02c historical agreement reads (real PostgreSQL)", () => {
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

  /** Like makeOffer, but with a supplier acceptance source set at
   *  INSERT time — offer_versions are immutable (0003 trigger), so
   *  the source can never be added with an UPDATE afterwards. */
  async function makeOfferWithSource(
    groupId: string,
    ownerId: string,
    unitPriceMinor = 1000,
    title = "test offer",
  ): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO offer_versions (id, group_id, version_no, title, unit_label, currency, pricing_kind, unit_price_minor, extra_per_unit_minor, extra_per_participant_minor, supplier_acceptance_source, created_by)
       VALUES ($1, $2, 1, $5, 'unit', 'EGP', 'FINAL', $3, 0, 0, 'رسالة واتساب من المورد', $4)`,
      [id, groupId, unitPriceMinor, ownerId, title],
    );
    await pool.query(`UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`, [
      id,
      groupId,
    ]);
    return id;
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

  /** A PUBLIC group, executed once: offer v1 (1000) superseded by v2
   *  (1200) via the real publish path, two buyers (qty 2 each) who
   *  re-accepted v2, confirmed in the round, and were executed into
   *  one order (4 units, 4800 minor). */
  async function setupExecutedGroup(): Promise<{
    ownerId: string;
    groupId: string;
    slug: string;
    offerV1: string;
    offerV2: string;
    roundId: string;
    orderId: string;
    buyer1: { userId: string; participationId: string };
    buyer2: { userId: string; participationId: string };
  }> {
    const ownerId = await makeUser(pool);
    const groupId = await makeGroup(pool, ownerId, {
      minUnits: 2,
      maxUnits: 100,
      lifecycle: "COLLECTING",
    });
    const slugRes = await pool.query<{ public_slug: string }>(
      `SELECT public_slug FROM groups WHERE id = $1`,
      [groupId],
    );
    const slug = slugRes.rows[0].public_slug;
    const offerV1 = await makeOfferWithSource(groupId, ownerId, 1000);
    const buyer1 = await addReserved(groupId, offerV1, 2);
    const buyer2 = await addReserved(groupId, offerV1, 2);
    // Publish v2 through the real service (resets acceptances to
    // INTERESTED); both buyers re-accept it.
    const offerV2 = await publishOffer(
      actor(ownerId),
      groupId,
      {
        expectedRevision: await getRevision(groupId),
        offer: {
          title: "test offer v2",
          unitLabel: "unit",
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
    expect(offerV2.versionNo).toBe(2);
    for (const buyer of [buyer1, buyer2]) {
      await acceptOffer(
        actor(buyer.userId),
        buyer.participationId,
        { offerVersionId: offerV2.id, acceptedTerms: true as const },
        randomUUID(),
      );
    }
    const round = await openConfirmationRound(
      actor(ownerId),
      groupId,
      {
        expectedRevision: await getRevision(groupId),
        offerVersionId: offerV2.id,
        deadline: futureIso(2),
      },
      randomUUID(),
    );
    for (const buyer of [buyer1, buyer2]) {
      await confirmParticipation(
        actor(buyer.userId),
        buyer.participationId,
        { roundId: round.id, offerVersionId: offerV2.id, quantity: 2, acceptedTerms: true as const },
        randomUUID(),
      );
    }
    const order = await executeGroup(
      actor(ownerId),
      groupId,
      {
        expectedRevision: await getRevision(groupId),
        roundId: round.id,
        offerVersionId: offerV2.id,
        externalReference: "EXT-123",
      },
      randomUUID(),
    );
    expect(order.quantityTotal).toBe(4);
    expect(order.totalMinor).toBe("4800");
    return { ownerId, groupId, slug, offerV1, offerV2: offerV2.id, roundId: round.id, orderId: order.id, buyer1, buyer2 };
  }

  it("owner history: both offer versions, executed round, order snapshot, per-participant records", async () => {
    const g = await setupExecutedGroup();
    const history = await getGroupHistory(actor(g.ownerId), g.groupId);

    expect(history.groupId).toBe(g.groupId);
    expect(history.lifecycle).toBe("ORDERED");
    expect(history.offers.map((o) => o.versionNo)).toEqual([1, 2]);
    expect(history.offers[0].unitPriceMinor).toBe("1000");
    expect(history.offers[1].unitPriceMinor).toBe("1200");
    expect(history.rounds).toHaveLength(1);
    expect(history.rounds[0].id).toBe(g.roundId);
    expect(history.rounds[0].status).toBe("EXECUTED");
    expect(history.rounds[0].offerVersionId).toBe(g.offerV2);
    expect(history.order).not.toBeNull();
    expect(history.order?.id).toBe(g.orderId);
    expect(history.order?.offerVersionId).toBe(g.offerV2);
    expect(history.order?.roundId).toBe(g.roundId);
    expect(history.order?.quantityTotal).toBe(4);
    expect(history.order?.totalMinor).toBe("4800");
    expect(history.order?.itemCount).toBe(2);
    // Frozen snapshots: the executed terms are the v2 terms.
    expect(history.order?.termsSnapshot.versionNo).toBe(2);
    expect(history.order?.termsSnapshot.unitPriceMinor).toBe("1200");
    // Owner-only field.
    expect(history.order?.externalReference).toBe("EXT-123");
    // Owner has no participation, so no own confirmations.
    expect(history.myConfirmations).toEqual([]);
    // Per-participant agreement records.
    expect(history.participants).toHaveLength(2);
    expect(history.participantsTruncated).toBe(false);
    for (const p of history.participants ?? []) {
      expect(p.confirmations).toHaveLength(1);
      expect(p.confirmations[0].quantity).toBe(2);
      expect(p.confirmations[0].totalMinor).toBe("2400");
      expect(p.confirmations[0].offerVersionId).toBe(g.offerV2);
      expect(p.confirmations[0].state).toBe("CONFIRMED");
      expect(p.fulfillmentItem).not.toBeNull();
      expect(p.fulfillmentItem?.quantity).toBe(2);
      expect(p.fulfillmentItem?.totalMinor).toBe("2400");
      expect(p.fulfillmentItem?.state).toBe("PENDING");
    }
    // No sensitive material anywhere in the DTO.
    const serialized = JSON.stringify(history);
    expect(serialized).not.toContain("paymentInstructions");
    expect(serialized).not.toContain("contactPrivate");
    expect(serialized).not.toContain("tokenHash");
    expect(serialized).not.toContain("ciphertext");
    expect(serialized).not.toContain("instructions");
  });

  it("member history: aggregates + ONLY their own confirmations; guest sees aggregates; no participants section", async () => {
    const g = await setupExecutedGroup();

    const member = await getGroupHistory(actor(g.buyer1.userId), g.groupId);
    expect(member.offers.map((o) => o.versionNo)).toEqual([1, 2]);
    expect(member.rounds).toHaveLength(1);
    expect(member.rounds[0].status).toBe("EXECUTED");
    expect(member.order?.quantityTotal).toBe(4);
    expect(member.order?.totalMinor).toBe("4800");
    // externalReference is owner-only.
    expect(member.order?.externalReference).toBeNull();
    // Only the caller's own confirmation — never buyer2's.
    expect(member.myConfirmations).toHaveLength(1);
    expect(member.myConfirmations[0].participationId).toBe(g.buyer1.participationId);
    expect(member.myConfirmations[0].quantity).toBe(2);
    // The per-participant section is ABSENT for non-owners.
    expect("participants" in member).toBe(false);

    const guest = await getGroupHistory(null, g.groupId);
    expect(guest.offers).toHaveLength(2);
    expect(guest.rounds).toHaveLength(1);
    expect(guest.order?.quantityTotal).toBe(4);
    expect(guest.order?.externalReference).toBeNull();
    expect(guest.myConfirmations).toEqual([]);
    expect("participants" in guest).toBe(false);
  });

  it("private group history: stranger and guest get neutral NOT_FOUND; approved member sees it", async () => {
    const ownerId = await makeUser(pool);
    const groupId = await makeGroup(pool, ownerId, {
      visibility: "PRIVATE",
      lifecycle: "COLLECTING",
    });
    const offerId = await makeOffer(pool, groupId, ownerId, 1, 5000);
    const member = await addReserved(groupId, offerId, 1);
    const strangerId = await makeUser(pool);

    await expectApiError(getGroupHistory(actor(strangerId), groupId), "NOT_FOUND");
    await expectApiError(getGroupHistory(null, groupId), "NOT_FOUND");
    await expectApiError(getGroupHistory(guestActor(), groupId), "NOT_FOUND");

    const memberHistory = await getGroupHistory(actor(member.userId), groupId);
    expect(memberHistory.offers).toHaveLength(1);
    expect(memberHistory.offers[0].unitPriceMinor).toBe("5000");
    expect(memberHistory.rounds).toEqual([]);
    expect(memberHistory.order).toBeNull();
    expect(memberHistory.myConfirmations).toEqual([]);
    expect("participants" in memberHistory).toBe(false);
  });

  it("unknown group: neutral NOT_FOUND for owner-shaped and guest actors alike", async () => {
    const missing = randomUUID();
    await expectApiError(getGroupHistory(actor(await makeUser(pool)), missing), "NOT_FOUND");
    await expectApiError(getGroupHistory(null, missing), "NOT_FOUND");
  });

  it("my history: each participant sees only their own confirmations, item, and delivery/receipt outcome", async () => {
    const g = await setupExecutedGroup();
    const items = await listFulfillmentItemsForGroup(actor(g.ownerId), g.groupId);
    expect(items).toHaveLength(2);
    const item1 = items.find((i) => i.participationId === g.buyer1.participationId);
    const item2 = items.find((i) => i.participationId === g.buyer2.participationId);
    expect(item1).toBeDefined();
    expect(item2).toBeDefined();
    // Delivery can only be reported while fulfillment is in progress:
    // ORDERED -> FULFILLING first.
    await startFulfillment(actor(g.ownerId), g.orderId, {}, randomUUID());
    // Buyer1's item: delivered then received. Buyer2's stays PENDING.
    await reportDelivery(actor(g.ownerId), item1!.id, {}, randomUUID());
    await receiveItem(actor(g.buyer1.userId), item1!.id, {}, randomUUID());

    const mine1 = await getMyHistory(actor(g.buyer1.userId), { limit: 20, cursor: null });
    expect(mine1.entries).toHaveLength(1);
    const e1 = mine1.entries[0];
    expect(e1.groupId).toBe(g.groupId);
    expect(e1.slug).toBe(g.slug);
    expect(e1.participationId).toBe(g.buyer1.participationId);
    expect(e1.state).toBe("ORDERED");
    expect(e1.quantity).toBe(2);
    expect(e1.acceptedOfferVersionId).toBe(g.offerV2);
    expect(e1.acceptedOfferVersionNo).toBe(2);
    expect(e1.myConfirmations).toHaveLength(1);
    expect(e1.myConfirmations[0].totalMinor).toBe("2400");
    expect(e1.fulfillmentItem?.state).toBe("RECEIVED");
    expect(e1.fulfillmentItem?.receivedAt).not.toBeNull();
    expect(e1.fulfillmentItem?.quantity).toBe(2);
    expect(e1.fulfillmentItem?.totalMinor).toBe("2400");
    expect(e1.order?.quantityTotal).toBe(4);
    expect(e1.order?.totalMinor).toBe("4800");
    expect(e1.order?.externalReference).toBeNull();

    const mine2 = await getMyHistory(actor(g.buyer2.userId), { limit: 20, cursor: null });
    expect(mine2.entries).toHaveLength(1);
    const e2 = mine2.entries[0];
    expect(e2.participationId).toBe(g.buyer2.participationId);
    expect(e2.fulfillmentItem?.state).toBe("PENDING");
    expect(e2.fulfillmentItem?.receivedAt).toBeNull();
    // No trace of buyer1 anywhere in buyer2's history.
    expect(JSON.stringify(mine2)).not.toContain(g.buyer1.participationId);
    expect(JSON.stringify(mine2)).not.toContain(g.buyer1.userId);

    // A stranger with no agreement history gets an empty list.
    const stranger = await getMyHistory(actor(await makeUser(pool)), { limit: 20, cursor: null });
    expect(stranger.entries).toEqual([]);
    expect(stranger.page.nextCursor).toBeNull();

    // Guests have no history to inspect.
    await expectApiError(
      getMyHistory(guestActor(), { limit: 20, cursor: null }),
      "UNAUTHORIZED",
    );
  });

  it("my history pagination: cursor pages through entries without repeats", async () => {
    const g1 = await setupExecutedGroup();
    // Buyer1 of g1 participates only in g1; give the SAME user a
    // confirmed participation in another group, so one actor has two
    // history entries.
    const buyerId = g1.buyer1.userId;
    const ownerId = await makeUser(pool);
    const groupId = await makeGroup(pool, ownerId, { minUnits: 1, maxUnits: 100, lifecycle: "COLLECTING" });
    const offerId = await makeOfferWithSource(groupId, ownerId, 700);
    const participationId = randomUUID();
    await pool.query(
      `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at)
       VALUES ($1, $2, $3, 'RESERVED', 1, $4, now())`,
      [participationId, groupId, buyerId, offerId],
    );
    await pool.query(
      `INSERT INTO group_memberships (group_id, user_id, status, approved_at)
       VALUES ($1, $2, 'APPROVED', now())`,
      [groupId, buyerId],
    );
    const round = await openConfirmationRound(
      actor(ownerId),
      groupId,
      { expectedRevision: await getRevision(groupId), offerVersionId: offerId, deadline: futureIso(2) },
      randomUUID(),
    );
    await confirmParticipation(
      actor(buyerId),
      participationId,
      { roundId: round.id, offerVersionId: offerId, quantity: 1, acceptedTerms: true as const },
      randomUUID(),
    );

    const page1 = await getMyHistory(actor(buyerId), { limit: 1, cursor: null });
    expect(page1.entries).toHaveLength(1);
    expect(page1.page.nextCursor).not.toBeNull();
    const page2 = await getMyHistory(actor(buyerId), {
      limit: 1,
      cursor: page1.page.nextCursor ? decodeCursor(page1.page.nextCursor) : null,
    });
    expect(page2.entries).toHaveLength(1);
    expect(page2.entries[0].participationId).not.toBe(page1.entries[0].participationId);
    expect(page2.page.nextCursor).toBeNull();
  });

  it("ordered and completed groups display accurate historical quantities, not zero", async () => {
    const g = await setupExecutedGroup();

    // ORDERED: live reservation counts are 0 (participations moved
    // to ORDERED / NOT_SELECTED); the displays must show the frozen
    // order totals instead.
    const detail = await getGroupDetail(actor(g.ownerId), g.groupId);
    expect((detail as { reservedUnits: number }).reservedUnits).toBe(4);
    expect((detail as { participantCount: number }).participantCount).toBe(2);
    const pub = await getPublicGroupBySlug(g.slug);
    expect(pub?.reservedUnits).toBe(4);
    expect(pub?.participantCount).toBe(2);
    const mine = await listMyGroups(actor(g.ownerId), { limit: 20, cursor: null });
    const entry = mine.data.find((d) => d.id === g.groupId);
    expect(entry?.reservedUnits).toBe(4);

    // COMPLETED: start fulfillment, both items delivered + received
    // -> group completes, quantities must stay accurate.
    await startFulfillment(actor(g.ownerId), g.orderId, {}, randomUUID());
    const items = await listFulfillmentItemsForGroup(actor(g.ownerId), g.groupId);
    for (const item of items) {
      const buyer = item.participationId === g.buyer1.participationId ? g.buyer1 : g.buyer2;
      await reportDelivery(actor(g.ownerId), item.id, {}, randomUUID());
      await receiveItem(actor(buyer.userId), item.id, {}, randomUUID());
    }
    const completed = await getGroupDetail(actor(g.ownerId), g.groupId);
    expect((completed as { lifecycle: string }).lifecycle).toBe("COMPLETED");
    expect((completed as { reservedUnits: number }).reservedUnits).toBe(4);
    expect((completed as { participantCount: number }).participantCount).toBe(2);
    const pubCompleted = await getPublicGroupBySlug(g.slug);
    expect(pubCompleted?.reservedUnits).toBe(4);
    expect(pubCompleted?.participantCount).toBe(2);
    expect(pubCompleted?.lifecycle).toBe("COMPLETED");
  });

  it("listMyParticipations: shows the ACCEPTED offer title, not the current one (B02c §4 follow-up)", async () => {
    const ownerId = await makeUser(pool);
    const groupId = await makeGroup(pool, ownerId, {
      minUnits: 2,
      maxUnits: 100,
      lifecycle: "COLLECTING",
    });
    const offerV1 = await makeOfferWithSource(groupId, ownerId, 1000, "test offer v1");
    // Buyer 1 accepted v1 (RESERVED). Buyer 2 only expressed interest
    // (INTERESTED, no accepted version).
    const buyer1 = await addReserved(groupId, offerV1, 2);
    const buyer2Id = await makeUser(pool);
    await pool.query(
      `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at)
       VALUES ($1, $2, $3, 'INTERESTED', 2, NULL, NULL)`,
      [randomUUID(), groupId, buyer2Id],
    );
    await pool.query(
      `INSERT INTO group_memberships (group_id, user_id, status, approved_at)
       VALUES ($1, $2, 'APPROVED', now())`,
      [groupId, buyer2Id],
    );
    // A later version exists (v2) and is now current; buyer 1's
    // agreement is still v1. (Through the service, publishOffer clears
    // RESERVED acceptances, so this state is pinned here with a direct
    // write to cover the read-model invariant: a participation that
    // holds an accepted version is shown under that version's title.)
    const offerV2 = randomUUID();
    await pool.query(
      `INSERT INTO offer_versions (id, group_id, version_no, title, unit_label, currency, pricing_kind, unit_price_minor, extra_per_unit_minor, extra_per_participant_minor, supplier_acceptance_source, created_by)
       VALUES ($1, $2, 2, 'test offer v2', 'unit', 'EGP', 'FINAL', 1200, 0, 0, 'رسالة واتساب من المورد', $3)`,
      [offerV2, groupId, ownerId],
    );
    await pool.query(`UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`, [
      offerV2,
      groupId,
    ]);

    const mine1 = await listMyParticipations(actor(buyer1.userId));
    expect(mine1).toHaveLength(1);
    expect(mine1[0].groupTitle).toBe("test offer v1");
    expect(mine1[0].acceptedOfferVersionId).toBe(offerV1);
    expect(mine1[0].currentOfferVersionId).toBe(offerV2);

    // No accepted version -> the current offer's title (the fallback).
    const mine2 = await listMyParticipations(actor(buyer2Id));
    expect(mine2).toHaveLength(1);
    expect(mine2[0].groupTitle).toBe("test offer v2");
    expect(mine2[0].acceptedOfferVersionId).toBeNull();
  });
});
