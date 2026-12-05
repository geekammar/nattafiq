/**
 * B02 integrated repair — quantity amendment (ADR-004).
 *
 * Real PostgreSQL. Requires DATABASE_URL (and MIGRATION_DATABASE_URL,
 * defaulting to DATABASE_URL). Applies migrations in beforeAll and
 * seeds the fixture users. Skips gracefully when DATABASE_URL is
 * unset — CI must set it.
 *
 * Covers the amendment contract end to end at the service layer:
 * increase / decrease preserving acceptance and reserved units,
 * fee-inclusive server totals, exhausted capacity, concurrent
 * amendments racing for the last unit, stale offers, missing consent,
 * suspended groups, idempotent duplicates, INTERESTED / WAITLISTED
 * quantities never becoming reservations, re-join preserving
 * acceptance, threshold crossing on increase, and invalidation of an
 * obsolete final confirmation. Every failed amendment asserts the
 * previous valid reservation is untouched.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { FIXTURE_IDS, makeGroup, makeOffer, makeUser, seedFixtureUsers } from "./b01-helpers";
import type { Actor } from "@/infra/auth/adapter";
import { closePool } from "@/infra/db/client";
import { getGroupDetail } from "@/modules/groups/service";
import { publishOffer } from "@/modules/offers/service";
import {
  acceptOffer,
  getMyParticipation,
  joinGroup,
  updateQuantity,
  withdrawParticipation,
} from "@/modules/participation/service";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const MIGRATION_URL = process.env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
const hasDb = Boolean(DATABASE_URL);

if (!hasDb) {
  console.warn("[integration] DATABASE_URL is not set — integration tests are SKIPPED (CI must set it).");
}

function actor(userId: string, subject: string, displayName: string): Actor {
  return {
    userId,
    issuer: "dev-fixture",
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

const key = () => `key-${randomUUID()}`;

describe.runIf(hasDb)("B02R quantity amendment (real PostgreSQL)", () => {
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
    pool = new Pool({ connectionString: DATABASE_URL, max: 5 });
    await seedFixtureUsers(pool);
    process.env.CONTACT_ENCRYPTION_KEY_V1 = randomBytes(32).toString("base64");
  });

  afterAll(async () => {
    await pool.end();
    await closePool();
  });

  async function freshActor(): Promise<Actor> {
    const id = await makeUser(pool);
    return actor(id, `subject-${id}`, "test user");
  }

  /** A COLLECTING public group with a FINAL offer (unit price 1000). */
  async function collectingGroup(
    ownerId: string,
    options: { maxUnits?: number | null; minUnits?: number } = {},
  ): Promise<{ groupId: string; offerId: string }> {
    const groupId = await makeGroup(pool, ownerId, options);
    const offerId = await makeOffer(pool, groupId, ownerId);
    return { groupId, offerId };
  }

  /** FINAL offer with fees: unit 1000 + 100/unit + 50/participant. */
  async function makeOfferWithFees(groupId: string, ownerId: string): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO offer_versions (id, group_id, version_no, title, unit_label, currency, pricing_kind, unit_price_minor, extra_per_unit_minor, extra_per_participant_minor, created_by)
       VALUES ($1, $2, 1, 'test offer', 'unit', 'EGP', 'FINAL', 1000, 100, 50, $3)`,
      [id, groupId, ownerId],
    );
    await pool.query(`UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`, [id, groupId]);
    return id;
  }

  async function makeOfferKind(
    groupId: string,
    ownerId: string,
    pricingKind: "FINAL" | "ESTIMATE" | "UNKNOWN",
    unitPriceMinor: number | null,
  ): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO offer_versions (id, group_id, version_no, title, unit_label, currency, pricing_kind, unit_price_minor, extra_per_unit_minor, extra_per_participant_minor, created_by)
       VALUES ($1, $2, 1, 'test offer', 'unit', 'EGP', $3, $4, 0, 0, $5)`,
      [id, groupId, pricingKind, unitPriceMinor, ownerId],
    );
    await pool.query(`UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`, [id, groupId]);
    return id;
  }

  async function joinAs(
    a: Actor,
    groupId: string,
    offerId: string,
    quantity: number,
    waitlistIfFull = false,
  ) {
    return joinGroup(
      a,
      groupId,
      {
        quantity,
        offerVersionId: offerId,
        acceptedTerms: true,
        ...(waitlistIfFull ? { waitlistIfFull: true } : {}),
      },
      key(),
    );
  }

  async function amendAs(a: Actor, participationId: string, offerId: string, quantity: number) {
    return updateQuantity(
      a,
      participationId,
      { quantity, offerVersionId: offerId, amendmentConsent: true },
      key(),
    );
  }

  async function reservedUnitsOf(groupId: string): Promise<number> {
    const full = await getGroupDetail(organizer(), groupId);
    return (full as { reservedUnits: number }).reservedUnits;
  }

  async function auditCount(participationId: string): Promise<number> {
    const res = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM audit_events WHERE entity_id = $1 AND action = 'participation_quantity_amended'`,
      [participationId],
    );
    return Number(res.rows[0].n);
  }

  it("increase preserves acceptance, reserved units, and the fee-inclusive server total", async () => {
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, { maxUnits: 10, minUnits: 1 });
    const offerId = await makeOfferWithFees(groupId, FIXTURE_IDS.organizer);
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    expect(joined.state).toBe("RESERVED");
    // 1 × (1000 + 100) + 50 = 1150.
    expect(joined.totalMinor).toBe("1150");

    const amended = await amendAs(b, joined.participationId, offerId, 3);
    expect(amended.state).toBe("RESERVED");
    expect(amended.quantity).toBe(3);
    expect(amended.acceptedOfferVersionId).toBe(offerId);
    expect(amended.acceptedAt).not.toBeNull();
    // 3 × (1000 + 100) + 50 = 3350 — server-recalculated, fees included.
    expect(amended.totalMinor).toBe("3350");
    expect(await reservedUnitsOf(groupId)).toBe(3);
    expect(await auditCount(joined.participationId)).toBe(1);

    // Same-quantity amendment is a no-op success: no second audit row.
    const same = await amendAs(b, joined.participationId, offerId, 3);
    expect(same.quantity).toBe(3);
    expect(await auditCount(joined.participationId)).toBe(1);
  });

  it("decrease preserves acceptance and lowers reserved units", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 4);
    expect(await reservedUnitsOf(groupId)).toBe(4);
    const amended = await amendAs(b, joined.participationId, offerId, 2);
    expect(amended.quantity).toBe(2);
    expect(amended.acceptedOfferVersionId).toBe(offerId);
    expect(amended.totalMinor).toBe("2000");
    expect(await reservedUnitsOf(groupId)).toBe(2);
  });

  it("exhausted capacity rejects with CAPACITY_FULL and leaves the old reservation untouched", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 3 });
    const b = await freshActor();
    const other = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 2);
    await joinAs(other, groupId, offerId, 1);
    expect(await reservedUnitsOf(groupId)).toBe(3);

    await expect(
      updateQuantity(
        b,
        joined.participationId,
        { quantity: 3, offerVersionId: offerId, amendmentConsent: true },
        key(),
      ),
    ).rejects.toMatchObject({ code: "CAPACITY_FULL" });

    const after = await getMyParticipation(b, joined.participationId);
    expect(after.quantity).toBe(2);
    expect(after.state).toBe("RESERVED");
    expect(after.acceptedOfferVersionId).toBe(offerId);
    expect(after.totalMinor).toBe("2000");
    expect(await reservedUnitsOf(groupId)).toBe(3);
    expect(await auditCount(joined.participationId)).toBe(0);
  });

  it("concurrent amendments racing for the last unit: exactly one wins", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 3 });
    const a = await freshActor();
    const b = await freshActor();
    const pa = await joinAs(a, groupId, offerId, 1);
    const pb = await joinAs(b, groupId, offerId, 1);
    expect(await reservedUnitsOf(groupId)).toBe(2);

    const results = await Promise.allSettled([
      updateQuantity(
        a,
        pa.participationId,
        { quantity: 2, offerVersionId: offerId, amendmentConsent: true },
        key(),
      ),
      updateQuantity(
        b,
        pb.participationId,
        { quantity: 2, offerVersionId: offerId, amendmentConsent: true },
        key(),
      ),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: "CAPACITY_FULL",
    });
    // Exactly 3 units reserved: the winner's 2 + the loser's unchanged 1.
    expect(await reservedUnitsOf(groupId)).toBe(3);
  });

  it("stale offer rejects with STALE_OFFER and leaves the old reservation untouched", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    await expect(
      updateQuantity(
        b,
        joined.participationId,
        { quantity: 2, offerVersionId: randomUUID(), amendmentConsent: true },
        key(),
      ),
    ).rejects.toMatchObject({ code: "STALE_OFFER" });
    const after = await getMyParticipation(b, joined.participationId);
    expect(after.quantity).toBe(1);
    expect(after.acceptedOfferVersionId).toBe(offerId);
    expect(await auditCount(joined.participationId)).toBe(0);
  });

  it("missing amendment consent is refused server-side and changes nothing", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    // A caller that omits the consent field entirely (bypassing the
    // route schema) must still be refused by the service.
    const noConsentBody = { quantity: 2, offerVersionId: offerId } as unknown as {
      quantity: number;
      offerVersionId: string;
      amendmentConsent: true;
    };
    await expect(
      updateQuantity(b, joined.participationId, noConsentBody, key()),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const after = await getMyParticipation(b, joined.participationId);
    expect(after.quantity).toBe(1);
    expect(after.acceptedOfferVersionId).toBe(offerId);
    expect(await auditCount(joined.participationId)).toBe(0);
  });

  it("suspended group refuses the amendment with FORBIDDEN and changes nothing", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    await pool.query(`UPDATE groups SET moderation = 'SUSPENDED' WHERE id = $1`, [groupId]);
    await expect(amendAs(b, joined.participationId, offerId, 2)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const after = await getMyParticipation(b, joined.participationId);
    expect(after.quantity).toBe(1);
    expect(after.acceptedOfferVersionId).toBe(offerId);
    expect(await auditCount(joined.participationId)).toBe(0);
  });

  it("duplicate (idempotent) amendment applies once; a reused key with a different payload conflicts", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    const dupKey = key();
    const body = { quantity: 2, offerVersionId: offerId, amendmentConsent: true as const };
    const first = await updateQuantity(b, joined.participationId, body, dupKey);
    expect(first.quantity).toBe(2);
    const replay = await updateQuantity(b, joined.participationId, body, dupKey);
    expect(replay.quantity).toBe(2);
    expect(replay.acceptedOfferVersionId).toBe(offerId);
    expect(await auditCount(joined.participationId)).toBe(1);
    expect(await reservedUnitsOf(groupId)).toBe(2);
    await expect(
      updateQuantity(
        b,
        joined.participationId,
        { quantity: 3, offerVersionId: offerId, amendmentConsent: true },
        dupKey,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("INTERESTED amendment stores the quantity but never becomes a reservation", async () => {
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, { maxUnits: 10 });
    const offerId = await makeOfferKind(groupId, FIXTURE_IDS.organizer, "UNKNOWN", null);
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    expect(joined.state).toBe("INTERESTED");
    const amended = await amendAs(b, joined.participationId, offerId, 2);
    expect(amended.state).toBe("INTERESTED");
    expect(amended.quantity).toBe(2);
    expect(amended.acceptedOfferVersionId).toBeNull();
    expect(amended.totalMinor).toBeNull();
    expect(await reservedUnitsOf(groupId)).toBe(0);
  });

  it("WAITLISTED amendment stores the quantity, keeps FIFO, and never becomes a reservation", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 2 });
    const filler = await freshActor();
    await joinAs(filler, groupId, offerId, 2);
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1, true);
    expect(joined.state).toBe("WAITLISTED");
    const before = await pool.query<{ waitlisted_at: Date }>(
      `SELECT waitlisted_at FROM participations WHERE id = $1`,
      [joined.participationId],
    );
    const amended = await amendAs(b, joined.participationId, offerId, 2);
    expect(amended.state).toBe("WAITLISTED");
    expect(amended.quantity).toBe(2);
    expect(amended.acceptedOfferVersionId).toBeNull();
    const after = await pool.query<{ waitlisted_at: Date }>(
      `SELECT waitlisted_at FROM participations WHERE id = $1`,
      [joined.participationId],
    );
    expect(after.rows[0].waitlisted_at.getTime()).toBe(before.rows[0].waitlisted_at.getTime());
    expect(await reservedUnitsOf(groupId)).toBe(2);
  });

  it("re-join with a new quantity (joinGroup path) preserves acceptance", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    expect(joined.state).toBe("RESERVED");
    const rejoined = await joinAs(b, groupId, offerId, 3);
    expect(rejoined.state).toBe("RESERVED");
    expect(rejoined.quantity).toBe(3);
    expect(rejoined.totalMinor).toBe("3000");
    const part = await getMyParticipation(b, joined.participationId);
    expect(part.acceptedOfferVersionId).toBe(offerId);
    expect(part.acceptedAt).not.toBeNull();
    expect(await reservedUnitsOf(groupId)).toBe(3);
  });

  it("amendment crossing the minimum fires the threshold event once", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, {
      maxUnits: 10,
      minUnits: 2,
    });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    let events = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM product_events WHERE group_id = $1 AND event_name = 'threshold_reached'`,
      [groupId],
    );
    expect(Number(events.rows[0].n)).toBe(0);
    await amendAs(b, joined.participationId, offerId, 2);
    events = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM product_events WHERE group_id = $1 AND event_name = 'threshold_reached'`,
      [groupId],
    );
    expect(Number(events.rows[0].n)).toBe(1);
  });

  it("amendment invalidates an obsolete live final confirmation and demotes to RESERVED", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    // Defensive-invariant setup (not reachable through the normal
    // flow, where a CONFIRMED participation lives in a CONFIRMING
    // group and the lifecycle check rejects the amendment): a live
    // confirmation on a COLLECTING group, built with direct SQL.
    const roundId = randomUUID();
    await pool.query(
      `INSERT INTO confirmation_rounds (id, group_id, offer_version_id, status, deadline, opened_by)
       VALUES ($1, $2, $3, 'OPEN', now() + interval '1 day', $4)`,
      [roundId, groupId, offerId, FIXTURE_IDS.organizer],
    );
    const confirmationId = randomUUID();
    await pool.query(
      `INSERT INTO confirmations (id, group_id, round_id, participation_id, offer_version_id, quantity, total_minor, confirmed_at)
       VALUES ($1, $2, $3, $4, $5, 1, 1000, now())`,
      [confirmationId, groupId, roundId, joined.participationId, offerId],
    );
    await pool.query(`UPDATE participations SET state = 'CONFIRMED' WHERE id = $1`, [
      joined.participationId,
    ]);

    const amended = await amendAs(b, joined.participationId, offerId, 2);
    expect(amended.state).toBe("RESERVED");
    expect(amended.quantity).toBe(2);
    expect(amended.acceptedOfferVersionId).toBe(offerId);
    const conf = await pool.query<{ invalidated_at: Date | null }>(
      `SELECT invalidated_at FROM confirmations WHERE id = $1`,
      [confirmationId],
    );
    expect(conf.rows[0].invalidated_at).not.toBeNull();
    const audit = await pool.query<{ safe_after: { confirmationInvalidated: boolean } }>(
      `SELECT safe_after FROM audit_events WHERE entity_id = $1 AND action = 'participation_quantity_amended'`,
      [joined.participationId],
    );
    expect(audit.rows[0].safe_after.confirmationInvalidated).toBe(true);
  });

  it("amendment in a CONFIRMING group is rejected (quantity frozen during confirmation)", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    await pool.query(`UPDATE groups SET lifecycle = 'CONFIRMING' WHERE id = $1`, [groupId]);
    await expect(amendAs(b, joined.participationId, offerId, 2)).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
    const after = await getMyParticipation(b, joined.participationId);
    expect(after.quantity).toBe(1);
    expect(after.acceptedOfferVersionId).toBe(offerId);
  });

  it("a new offer version still resets acceptance; the amendment then requires the new version", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    const revRes = await pool.query<{ revision: number }>(
      `SELECT revision FROM groups WHERE id = $1`,
      [groupId],
    );
    const offer2 = await publishOffer(
      organizer(),
      groupId,
      {
        expectedRevision: revRes.rows[0].revision,
        offer: {
          title: "عرض جديد",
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
    // The old version is stale now, and the participation is INTERESTED.
    await expect(amendAs(b, joined.participationId, offerId, 2)).rejects.toMatchObject({
      code: "STALE_OFFER",
    });
    const part = await getMyParticipation(b, joined.participationId);
    expect(part.state).toBe("INTERESTED");
    expect(part.acceptedOfferVersionId).toBeNull();
    // Amending on the new version stores the quantity — and does NOT
    // restore acceptance without an explicit accept-offer.
    const amended = await amendAs(b, joined.participationId, offer2.id, 2);
    expect(amended.state).toBe("INTERESTED");
    expect(amended.acceptedOfferVersionId).toBeNull();
    const accepted = await acceptOffer(
      b,
      joined.participationId,
      { offerVersionId: offer2.id, acceptedTerms: true },
      key(),
    );
    expect(accepted.state).toBe("RESERVED");
    expect(accepted.acceptedOfferVersionId).toBe(offer2.id);
    expect(accepted.totalMinor).toBe("4000");
  });

  it("withdraw after amendment still works; withdrawn units leave progress", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    await amendAs(b, joined.participationId, offerId, 3);
    expect(await reservedUnitsOf(groupId)).toBe(3);
    const withdrawn = await withdrawParticipation(b, joined.participationId, key());
    expect(withdrawn.state).toBe("WITHDRAWN");
    expect(await reservedUnitsOf(groupId)).toBe(0);
  });
});
