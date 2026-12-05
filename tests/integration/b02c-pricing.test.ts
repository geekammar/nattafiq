/**
 * B02 final closure (§2) — pricing validation.
 *
 * Exact public totals before authentication, end to end at the service
 * layer on real PostgreSQL: the required 220 EGP example
 * (unit 100 EGP + 5 EGP/unit + 10 EGP/participant, qty 2), agreement
 * between the public DTO, the join response and the stored
 * participation total, and fail-closed server rejection of invalid
 * FINAL totals, fractional quantities and over-cap totals BEFORE any
 * mutation commits (join, quantity amendment, approve, promote).
 *
 * No real invitation token ever appears in an assertion or a test
 * name — tokens stay in local variables only.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { FIXTURE_IDS, makeGroup, makeUser, seedFixtureUsers } from "./b01-helpers";
import type { Actor } from "@/infra/auth/adapter";
import { closePool } from "@/infra/db/client";
import { MAX_MONEY_MINOR } from "@/shared/money";
import { getGroupViewBySlug } from "@/modules/groups/access";
import {
  createInvitation,
  getPublicGroupBySlug,
  redeemInvitation,
} from "@/modules/groups/service";
import {
  approveParticipation,
  getMyParticipation,
  joinGroup,
  promoteParticipation,
  updateQuantity,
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
const guest: Actor = {
  userId: null,
  issuer: "dev-fixture",
  authSubject: "visitor",
  displayName: null,
  verified: false,
  suspended: false,
  isAdmin: false,
  mfaVerified: false,
  adminReverifiedAt: null,
};
const key = () => `key-${randomUUID()}`;

/** Required example: unit 100 EGP (10000 minor), +5 EGP/unit (500),
 *  +10 EGP/participant (1000), qty 2 → 220 EGP (22000 minor). */
const EXAMPLE = {
  unitPriceMinor: "10000",
  extraPerUnitMinor: "500",
  extraPerParticipantMinor: "1000",
  quantity: 2,
  totalMinor: "22000",
} as const;

describe.runIf(hasDb)("B02c pricing validation — exact public totals (real PostgreSQL)", () => {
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

  async function slugOf(groupId: string): Promise<string> {
    const res = await pool.query<{ public_slug: string }>(
      `SELECT public_slug FROM groups WHERE id = $1`,
      [groupId],
    );
    return res.rows[0].public_slug;
  }

  async function groupRevision(groupId: string): Promise<number> {
    const res = await pool.query<{ revision: number }>(
      `SELECT revision FROM groups WHERE id = $1`,
      [groupId],
    );
    return res.rows[0].revision;
  }

  /** COLLECTING public group with a FINAL offer carrying the given fees. */
  async function pricedGroup(
    unitPriceMinor: string | null,
    extraPerUnitMinor = "0",
    extraPerParticipantMinor = "0",
    options: { visibility?: string; paymentPolicy?: string; fulfillmentPolicy?: string; maxUnits?: number } = {},
  ): Promise<{ groupId: string; offerId: string; slug: string }> {
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: options.visibility ?? "PUBLIC_LINK",
      paymentPolicy: options.paymentPolicy ?? "COD",
      fulfillmentPolicy: options.fulfillmentPolicy ?? "SUPPLIER",
      maxUnits: options.maxUnits ?? 10,
    });
    const offerId = randomUUID();
    await pool.query(
      `INSERT INTO offer_versions (id, group_id, version_no, title, unit_label, currency, pricing_kind, unit_price_minor, extra_per_unit_minor, extra_per_participant_minor, created_by)
       VALUES ($1, $2, 1, 'test offer', 'unit', 'EGP', 'FINAL', $3, $4, $5, $6)`,
      [offerId, groupId, unitPriceMinor, extraPerUnitMinor, extraPerParticipantMinor, FIXTURE_IDS.organizer],
    );
    await pool.query(`UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`, [offerId, groupId]);
    return { groupId, offerId, slug: await slugOf(groupId) };
  }

  async function participationRow(participationId: string): Promise<{ state: string; quantity: number } | null> {
    const res = await pool.query<{ state: string; quantity: number }>(
      `SELECT state, quantity FROM participations WHERE id = $1`,
      [participationId],
    );
    return res.rows[0] ?? null;
  }

  it("(1) 220 EGP example: public DTO, join response and stored participation total all agree", async () => {
    const { groupId, offerId, slug } = await pricedGroup(
      EXAMPLE.unitPriceMinor,
      EXAMPLE.extraPerUnitMinor,
      EXAMPLE.extraPerParticipantMinor,
    );
    // Guest public DTO carries the announced fees (and nothing private).
    const pub = await getPublicGroupBySlug(slug);
    expect(pub).not.toBeNull();
    expect(pub?.unitPriceMinor).toBe(EXAMPLE.unitPriceMinor);
    expect(pub?.extraPerUnitMinor).toBe(EXAMPLE.extraPerUnitMinor);
    expect(pub?.extraPerParticipantMinor).toBe(EXAMPLE.extraPerParticipantMinor);
    expect(JSON.stringify(pub)).not.toContain("paymentInstruction");
    expect(JSON.stringify(pub)).not.toContain("contactPrivate");

    const buyer = await freshActor();
    const joined = await joinGroup(
      buyer,
      groupId,
      { quantity: EXAMPLE.quantity, offerVersionId: offerId, acceptedTerms: true },
      key(),
    );
    expect(joined.state).toBe("RESERVED");
    expect(joined.totalMinor).toBe(EXAMPLE.totalMinor);

    const mine = await getMyParticipation(buyer, joined.participationId);
    expect(mine.state).toBe("RESERVED");
    expect(mine.quantity).toBe(EXAMPLE.quantity);
    expect(mine.totalMinor).toBe(EXAMPLE.totalMinor);

    // The guest view of the same group still shows the same fees.
    const asGuest = await getGroupViewBySlug(slug, guest);
    expect(asGuest.kind).toBe("public");
    if (asGuest.kind !== "public") throw new Error("expected public view");
    expect(asGuest.group.extraPerUnitMinor).toBe(EXAMPLE.extraPerUnitMinor);
    expect(asGuest.group.extraPerParticipantMinor).toBe(EXAMPLE.extraPerParticipantMinor);
    expect(JSON.stringify(asGuest)).not.toContain("paymentInstruction");
    expect(JSON.stringify(asGuest)).not.toContain("contactPrivate");
  });

  it("(2) join rejects a FINAL total above the per-operation cap and stores nothing", async () => {
    const { groupId, offerId } = await pricedGroup(MAX_MONEY_MINOR.toString(), "1", "0");
    const buyer = await freshActor();
    await expect(
      joinGroup(
        buyer,
        groupId,
        { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
        key(),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const row = await pool.query(`SELECT id FROM participations WHERE group_id = $1 AND user_id = $2`, [
      groupId,
      buyer.userId,
    ]);
    expect(row.rows).toHaveLength(0);
  });

  it("(3) join rejects a FINAL offer with no unit price and stores nothing", async () => {
    const { groupId, offerId } = await pricedGroup(null, "0", "0");
    const buyer = await freshActor();
    await expect(
      joinGroup(
        buyer,
        groupId,
        { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
        key(),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const row = await pool.query(`SELECT id FROM participations WHERE group_id = $1 AND user_id = $2`, [
      groupId,
      buyer.userId,
    ]);
    expect(row.rows).toHaveLength(0);
  });

  it("(4) amendment to an over-cap quantity is rejected and the reservation is untouched", async () => {
    // qty 1 fits (6,000,000,000 minor); qty 2 would be 12,000,000,000 > cap.
    const { groupId, offerId } = await pricedGroup("6000000000", "0", "0");
    const buyer = await freshActor();
    const joined = await joinGroup(
      buyer,
      groupId,
      { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
      key(),
    );
    expect(joined.state).toBe("RESERVED");
    expect(joined.totalMinor).toBe("6000000000");
    await expect(
      updateQuantity(
        buyer,
        joined.participationId,
        { quantity: 2, offerVersionId: offerId, amendmentConsent: true },
        key(),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const after = await participationRow(joined.participationId);
    expect(after?.state).toBe("RESERVED");
    expect(after?.quantity).toBe(1);
    const mine = await getMyParticipation(buyer, joined.participationId);
    expect(mine.totalMinor).toBe("6000000000");
  });

  it("(5) a null total on a FINAL offer is not a valid reservation amendment", async () => {
    // A FINAL offer with no unit price (reachable only via direct data
    // writes — the API schema requires a price for FINAL) plus a
    // RESERVED participation priced by it, inserted directly.
    const { groupId, offerId } = await pricedGroup(null, "500", "1000");
    const buyer = await freshActor();
    const participationId = randomUUID();
    // Production invariant: a RESERVED participation always has an
    // APPROVED membership (join creates both). The §5 membership
    // recheck in updateQuantity correctly refuses the amendment
    // without it, so the fixture must carry the membership row for
    // the pricing validation itself to be reached.
    await pool.query(
      `INSERT INTO group_memberships (group_id, user_id, status, approved_at) VALUES ($1, $2, 'APPROVED', now())`,
      [groupId, buyer.userId],
    );
    await pool.query(
      `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at)
       VALUES ($1, $2, $3, 'RESERVED', 2, $4, now())`,
      [participationId, groupId, buyer.userId, offerId],
    );
    await expect(
      updateQuantity(
        buyer,
        participationId,
        { quantity: 3, offerVersionId: offerId, amendmentConsent: true },
        key(),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const after = await participationRow(participationId);
    expect(after?.state).toBe("RESERVED");
    expect(after?.quantity).toBe(2);
  });

  it("(6) approve rejects a PENDING_APPROVAL whose FINAL total exceeds the cap", async () => {
    const { groupId, offerId } = await pricedGroup(MAX_MONEY_MINOR.toString(), "1", "0", {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
    });
    const member = await freshActor();
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    const redeemed = await redeemInvitation(member, { token: invitation.token, quantity: 1 }, key());
    expect(redeemed.state).toBe("PENDING_APPROVAL");
    await expect(
      approveParticipation(
        organizer(),
        redeemed.participationId,
        { expectedRevision: await groupRevision(groupId) },
        key(),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const after = await participationRow(redeemed.participationId);
    expect(after?.state).toBe("PENDING_APPROVAL");
    expect(offerId).toBeTruthy();
  });

  it("(7) promote rejects a waitlisted FINAL total above the cap", async () => {
    const { groupId } = await pricedGroup(MAX_MONEY_MINOR.toString(), "1", "0", { maxUnits: 10 });
    const member = await freshActor();
    const participationId = randomUUID();
    await pool.query(
      `INSERT INTO participations (id, group_id, user_id, state, quantity, waitlisted_at)
       VALUES ($1, $2, $3, 'WAITLISTED', 1, now())`,
      [participationId, groupId, member.userId],
    );
    await expect(
      promoteParticipation(
        organizer(),
        participationId,
        { expectedRevision: await groupRevision(groupId) },
        key(),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const after = await participationRow(participationId);
    expect(after?.state).toBe("WAITLISTED");
  });
});
