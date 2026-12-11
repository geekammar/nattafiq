/**
 * B01 commerce-core integration tests (real PostgreSQL).
 *
 * Requires DATABASE_URL (and MIGRATION_DATABASE_URL, defaulting to
 * DATABASE_URL). Applies migrations in beforeAll and seeds the fixture
 * users. Skips gracefully when DATABASE_URL is unset — CI must set it.
 *
 * Covers: create/publish/draft, 20-way concurrent join on the last
 * unit, idempotency, stale offers + acceptance reset, cross-group
 * authorization, private-group privacy, the whole-quantity rule,
 * waitlist FIFO, withdraw freeing capacity, cancel/expiry, invitations,
 * the offer-immutability trigger, and quantity amendment preserving
 * acceptance (ADR-004).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { FIXTURE_IDS, makeGroup, makeOffer, makeUser, seedFixtureUsers } from "./b01-helpers";
import type { Actor } from "@/infra/auth/adapter";
import { closePool } from "@/infra/db/client";
import {
  cancelGroup,
  createGroup,
  createInvitation,
  expireGroupIfDue,
  getGroupDetail,
  getPublicGroupBySlug,
  listMyGroups,
  patchDraft,
  publishGroup,
  redeemInvitation,
  revokeInvitation,
} from "@/modules/groups/service";
import { publishOffer } from "@/modules/offers/service";
import {
  approveParticipation,
  getMyParticipation,
  joinGroup,
  listMyParticipations,
  listParticipants,
  promoteParticipation,
  rejectParticipation,
  updateQuantity,
  withdrawParticipation,
} from "@/modules/participation/service";

const DATABASE_URL = process.env.DATABASE_URL;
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
const organizer2 = () => actor(FIXTURE_IDS.organizer2, "fixture-organizer-2", "منظّم تجريبي ثانٍ");

const key = () => `key-${randomUUID()}`;
const future = (days = 7) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

function finalOffer(overrides: Record<string, unknown> = {}) {
  return {
    title: "عرض تجريبي",
    unitLabel: "قطعة",
    pricingKind: "FINAL" as const,
    currency: "EGP" as const,
    unitPriceMinor: "1000",
    extraPerUnitMinor: "0",
    extraPerParticipantMinor: "0",
    supplierAcceptanceSource: "المورّد أكّد هاتفيًا",
    ...overrides,
  };
}

describe.runIf(hasDb)("B01 commerce core (real PostgreSQL)", () => {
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
    // Contact encryption needs a key in this process (read dynamically).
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

  async function groupRevision(groupId: string): Promise<number> {
    const res = await pool.query<{ revision: number }>(
      `SELECT revision FROM groups WHERE id = $1`,
      [groupId],
    );
    return res.rows[0].revision;
  }

  async function groupLifecycle(groupId: string): Promise<string> {
    const res = await pool.query<{ lifecycle: string }>(
      `SELECT lifecycle FROM groups WHERE id = $1`,
      [groupId],
    );
    return res.rows[0].lifecycle;
  }

  async function participationState(participationId: string): Promise<string> {
    const res = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE id = $1`,
      [participationId],
    );
    return res.rows[0].state;
  }

  /* ------------------------------------------------ create / publish */

  it("creates a DRAFT group with offer v1, then publishes it", async () => {
    const owner = await freshActor();
    const { group, offer } = await createGroup(
      owner,
      {
        intent: "KNOWN_OFFER",
        visibility: "PUBLIC_LINK",
        paymentPolicy: "COD",
        fulfillmentPolicy: "SUPPLIER",
        productKind: "PHYSICAL",
        minUnits: 2,
        maxUnits: 10,
        collectionDeadline: future(),
        offer: finalOffer(),
        supplierReference: { name: "مورّد تجريبي" },
        contactPrivate: "01000000000",
      },
      key(),
    );
    expect(group.lifecycle).toBe("DRAFT");
    expect(group.revision).toBe(0);
    expect(group.slug).toHaveLength(22);
    expect(offer.versionNo).toBe(1);
    expect(offer.supplierName).toBe("مورّد تجريبي");
    expect(offer.unitPriceMinor).toBe("1000");

    // The organizer contact is stored encrypted, never plaintext.
    const contact = await pool.query<{ contact_private: string | null }>(
      `SELECT contact_private FROM users WHERE id = $1`,
      [owner.userId],
    );
    expect(contact.rows[0].contact_private).toMatch(/^v1\.1\./);

    // Wrong revision is a conflict; the right one publishes.
    await expect(
      publishGroup(owner, group.id, { expectedRevision: 99 }, key()),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const published = await publishGroup(owner, group.id, { expectedRevision: 0 }, key());
    expect(published.lifecycle).toBe("COLLECTING");
    expect(published.revision).toBe(1);

    // The public slug read now finds it.
    const pub = await getPublicGroupBySlug(group.slug);
    expect(pub?.title).toBe("عرض تجريبي");
    expect(pub?.minUnits).toBe(2);
  });

  it("rejects invalid creation: known offer without FINAL, public without acceptance, past deadline", async () => {
    const owner = await freshActor();
    const base = {
      intent: "KNOWN_OFFER" as const,
      visibility: "PUBLIC_LINK" as const,
      paymentPolicy: "COD" as const,
      fulfillmentPolicy: "SUPPLIER" as const,
      productKind: "PHYSICAL" as const,
      minUnits: 1,
      collectionDeadline: future(),
    };
    await expect(
      createGroup(owner, { ...base, offer: finalOffer({ pricingKind: "ESTIMATE" }) }, key()),
    ).rejects.toMatchObject({ code: "POLICY_DISABLED" });
    await expect(
      createGroup(
        owner,
        { ...base, offer: finalOffer({ supplierAcceptanceSource: undefined }) },
        key(),
      ),
    ).rejects.toMatchObject({ code: "POLICY_DISABLED" });
    await expect(
      createGroup(
        owner,
        { ...base, collectionDeadline: new Date(Date.now() - 1000).toISOString(), offer: finalOffer() },
        key(),
      ),
    ).rejects.toMatchObject({ code: "DEADLINE_PASSED" });
  });

  it("refuses a private contact when no contact key is configured", async () => {
    const owner = await freshActor();
    const saved = process.env.CONTACT_ENCRYPTION_KEY_V1;
    delete process.env.CONTACT_ENCRYPTION_KEY_V1;
    try {
      await expect(
        createGroup(
          owner,
          {
            intent: "KNOWN_OFFER",
            visibility: "PRIVATE",
            paymentPolicy: "EXTERNAL_ORGANIZER",
            fulfillmentPolicy: "ORGANIZER",
            productKind: "PHYSICAL",
            minUnits: 1,
            collectionDeadline: future(),
            offer: finalOffer(),
            contactPrivate: "01000000000",
          },
          key(),
        ),
      ).rejects.toMatchObject({ code: "POLICY_DISABLED" });
    } finally {
      process.env.CONTACT_ENCRYPTION_KEY_V1 = saved;
    }
  });

  it("patchDraft edits scalars and publishes a new offer version (immutable)", async () => {
    const owner = await freshActor();
    const { group } = await createGroup(
      owner,
      {
        intent: "KNOWN_OFFER",
        visibility: "PUBLIC_LINK",
        paymentPolicy: "COD",
        fulfillmentPolicy: "SUPPLIER",
        productKind: "PHYSICAL",
        minUnits: 1,
        maxUnits: 10,
        collectionDeadline: future(),
        offer: finalOffer(),
      },
      key(),
    );
    const patched = await patchDraft(
      owner,
      group.id,
      { expectedRevision: 0, minUnits: 3, offer: finalOffer({ title: "عرض محدّث" }) },
      key(),
    );
    expect(patched.minUnits).toBe(3);
    expect(patched.revision).toBe(1);
    expect(patched.currentOffer?.versionNo).toBe(2);
    expect(patched.currentOffer?.title).toBe("عرض محدّث");
    // The old version is untouched (immutability anchor).
    const old = await pool.query<{ title: string }>(
      `SELECT title FROM offer_versions WHERE group_id = $1 AND version_no = 1`,
      [group.id],
    );
    expect(old.rows[0].title).toBe("عرض تجريبي");
  });

  it("idempotent createGroup replay returns the same group", async () => {
    const owner = await freshActor();
    const body = {
      intent: "KNOWN_OFFER" as const,
      visibility: "PRIVATE" as const,
      paymentPolicy: "EXTERNAL_ORGANIZER" as const,
      fulfillmentPolicy: "ORGANIZER" as const,
      productKind: "PHYSICAL" as const,
      minUnits: 1,
      collectionDeadline: future(),
      offer: finalOffer(),
    };
    const k = key();
    const first = await createGroup(owner, body, k);
    const replay = await createGroup(owner, body, k);
    expect(replay.group.id).toBe(first.group.id);
    expect(replay.offer.id).toBe(first.offer.id);
  });

  /* ------------------------------------------------------- (1) races */

  it("(1) 20 concurrent joins for the last unit: exactly 1 RESERVED", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 1 });
    const buyers = await Promise.all(Array.from({ length: 20 }, () => freshActor()));
    const results = await Promise.allSettled(
      buyers.map((b) => joinAs(b, groupId, offerId, 1)),
    );
    const reserved = results.filter(
      (r) => r.status === "fulfilled" && r.value.state === "RESERVED",
    );
    const full = results.filter(
      (r) => r.status === "rejected" && (r.reason as { code?: string }).code === "CAPACITY_FULL",
    );
    expect(reserved).toHaveLength(1);
    expect(full).toHaveLength(19);
    const count = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM participations WHERE group_id = $1 AND state = 'RESERVED'`,
      [groupId],
    );
    expect(Number(count.rows[0].n)).toBe(1);
  });

  /* ------------------------------------------------- (2) idempotency */

  it("(2) idempotent join replay returns the same participation; same key + different payload is rejected", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const k = key();
    const body = { quantity: 2, offerVersionId: offerId, acceptedTerms: true as const };
    const first = await joinGroup(b, groupId, body, k);
    const replay = await joinGroup(b, groupId, body, k);
    expect(replay.participationId).toBe(first.participationId);
    expect(replay.state).toBe("RESERVED");
    const count = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM participations WHERE group_id = $1 AND user_id = $2`,
      [groupId, b.userId],
    );
    expect(Number(count.rows[0].n)).toBe(1);
    await expect(
      joinGroup(b, groupId, { ...body, quantity: 3 }, k),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  /* --------------------------------------- (3) stale offer + reset */

  it("(3) stale offerVersionId is rejected; a new offer resets RESERVED to INTERESTED", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    expect(joined.state).toBe("RESERVED");
    expect(joined.totalMinor).toBe("1000");
    await expect(joinAs(b, groupId, randomUUID(), 1)).rejects.toMatchObject({
      code: "STALE_OFFER",
    });
    const rev = await groupRevision(groupId);
    const offer2 = await publishOffer(
      organizer(),
      groupId,
      { expectedRevision: rev, offer: finalOffer({ title: "عرض جديد", unitPriceMinor: "2000" }) },
      key(),
    );
    expect(offer2.versionNo).toBe(2);
    const part = await getMyParticipation(b, joined.participationId);
    expect(part.state).toBe("INTERESTED");
    expect(part.acceptedOfferVersionId).toBeNull();
    // The old offer version id is stale now.
    await expect(joinAs(b, groupId, offerId, 1)).rejects.toMatchObject({ code: "STALE_OFFER" });
  });

  /* ------------------------------------------- (4) cross-group auth */

  it("(4) cross-group authorization: owner A cannot act on B; participant A cannot change B's participation", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b1 = await freshActor();
    const b2 = await freshActor();
    const joined = await joinAs(b1, groupId, offerId, 1);
    const rev = await groupRevision(groupId);
    await expect(
      publishGroup(organizer2(), groupId, { expectedRevision: rev }, key()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      cancelGroup(organizer2(), groupId, { expectedRevision: rev, reason: "x" }, key()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      createInvitation(organizer2(), groupId, {}, key()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      updateQuantity(
        b2,
        joined.participationId,
        { quantity: 2, offerVersionId: offerId, amendmentConsent: true },
        key(),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      withdrawParticipation(b2, joined.participationId, key()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getMyParticipation(b2, joined.participationId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // The rightful owner can still read their own participation.
    expect((await getMyParticipation(b1, joined.participationId)).state).toBe("RESERVED");
  });

  /* ----------------------------------------- (5) private privacy */

  it("(5) private-group privacy: public slug 404s, direct join 404s, pending sees only the minimal shape", async () => {
    // Private collecting group.
    const privateGroupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
    });
    const privateOfferId = await makeOffer(pool, privateGroupId, FIXTURE_IDS.organizer);
    const slugRes = await pool.query<{ public_slug: string }>(
      `SELECT public_slug FROM groups WHERE id = $1`,
      [privateGroupId],
    );
    expect(await getPublicGroupBySlug(slugRes.rows[0].public_slug)).toBeNull();
    const b = await freshActor();
    await expect(joinAs(b, privateGroupId, privateOfferId, 1)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    // Draft public group is not public either.
    const owner = await freshActor();
    const { group: draft } = await createGroup(
      owner,
      {
        intent: "KNOWN_OFFER",
        visibility: "PUBLIC_LINK",
        paymentPolicy: "COD",
        fulfillmentPolicy: "SUPPLIER",
        productKind: "PHYSICAL",
        minUnits: 1,
        collectionDeadline: future(),
        offer: finalOffer(),
      },
      key(),
    );
    expect(await getPublicGroupBySlug(draft.slug)).toBeNull();

    // Suspended public group is not public either.
    const { groupId: suspId } = await collectingGroup(
      FIXTURE_IDS.organizer,
      { maxUnits: 10 },
    );
    const suspSlug = (await pool.query<{ public_slug: string }>(
      `SELECT public_slug FROM groups WHERE id = $1`,
      [suspId],
    )).rows[0].public_slug;
    await pool.query(`UPDATE groups SET moderation = 'SUSPENDED' WHERE id = $1`, [suspId]);
    expect(await getPublicGroupBySlug(suspSlug)).toBeNull();

    // Pending applicant: redeem, then detail is minimal-only.
    const invitation = await createInvitation(organizer(), privateGroupId, {}, key());
    const redeemed = await redeemInvitation(b, { token: invitation.token, quantity: 1 }, key());
    expect(redeemed.state).toBe("PENDING_APPROVAL");
    const detail = await getGroupDetail(b, privateGroupId);
    expect(Object.keys(detail).sort()).toEqual(
      ["id", "lifecycle", "moderation", "myParticipationState", "slug"].sort(),
    );
    expect((detail as { myParticipationState: string }).myParticipationState).toBe(
      "PENDING_APPROVAL",
    );
    // A stranger sees nothing at all.
    await expect(getGroupDetail(await freshActor(), privateGroupId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  /* ----------------------------------------- (6) whole quantity */

  it("(6) whole-quantity rule: no partial fill", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 3 });
    const first = await joinAs(await freshActor(), groupId, offerId, 2);
    expect(first.state).toBe("RESERVED");
    await expect(joinAs(await freshActor(), groupId, offerId, 2)).rejects.toMatchObject({
      code: "CAPACITY_FULL",
    });
    const waitlisted = await joinAs(await freshActor(), groupId, offerId, 2, true);
    expect(waitlisted.state).toBe("WAITLISTED");
  });

  /* --------------------------------------------- (7) waitlist FIFO */

  it("(7) waitlist FIFO: promote the second first is rejected; promote the first works; promote when it no longer fits is 409", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 1 });
    const firstActor = await freshActor();
    const first = await joinAs(firstActor, groupId, offerId, 1); // reserves the only unit
    const bWait = await freshActor();
    const cWait = await freshActor();
    const wB = await joinAs(bWait, groupId, offerId, 1, true);
    const wC = await joinAs(cWait, groupId, offerId, 1, true);
    expect(wB.state).toBe("WAITLISTED");
    expect(wC.state).toBe("WAITLISTED");
    const rev = await groupRevision(groupId);
    await expect(
      promoteParticipation(organizer(), wC.participationId, { expectedRevision: rev }, key()),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    // Promotion needs free capacity: the first reservation must be
    // withdrawn first. Promoting into a full group would overbook
    // (2 reserved > max 1), so the service correctly refuses it.
    await withdrawParticipation(firstActor, first.participationId, key());
    const promoted = await promoteParticipation(
      organizer(),
      wB.participationId,
      { expectedRevision: rev },
      key(),
    );
    expect(promoted.state).toBe("RESERVED");
    expect(promoted.acceptedOfferVersionId).toBe(offerId);

    // Promote when it no longer fits.
    const { groupId: g2, offerId: o2 } = await collectingGroup(FIXTURE_IDS.organizer, {
      maxUnits: 1,
    });
    await joinAs(await freshActor(), g2, o2, 1);
    const big = await joinAs(await freshActor(), g2, o2, 2, true);
    expect(big.state).toBe("WAITLISTED");
    const rev2 = await groupRevision(g2);
    await expect(
      promoteParticipation(organizer(), big.participationId, { expectedRevision: rev2 }, key()),
    ).rejects.toMatchObject({ code: "CAPACITY_FULL" });
  });

  /* ----------------------------------- (8) withdraw frees capacity */

  it("(8) withdraw frees capacity; re-join after withdraw works; rejected cannot re-join via join", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 1 });
    const a = await freshActor();
    const b = await freshActor();
    const joinedA = await joinAs(a, groupId, offerId, 1);
    const joinedB = await joinAs(b, groupId, offerId, 1, true);
    expect(joinedB.state).toBe("WAITLISTED");
    // A withdraws: a new buyer now fits.
    const withdrawn = await withdrawParticipation(a, joinedA.participationId, key());
    expect(withdrawn.state).toBe("WITHDRAWN");
    const c = await freshActor();
    const joinedC = await joinAs(c, groupId, offerId, 1);
    expect(joinedC.state).toBe("RESERVED");
    // B withdraws and re-joins with waitlist (capacity is taken by C).
    await withdrawParticipation(b, joinedB.participationId, key());
    const rejoinedB = await joinAs(b, groupId, offerId, 1, true);
    expect(rejoinedB.state).toBe("WAITLISTED");
    expect(rejoinedB.participationId).toBe(joinedB.participationId);
    // A re-joins after withdrawing (capacity is taken; waitlist opt-in).
    const rejoinedA = await joinAs(a, groupId, offerId, 1, true);
    expect(rejoinedA.state).toBe("WAITLISTED");

    // Rejected participation cannot re-join via join (private group).
    const privateGroupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
    });
    await makeOffer(pool, privateGroupId, FIXTURE_IDS.organizer);
    const invitation = await createInvitation(organizer(), privateGroupId, {}, key());
    const d = await freshActor();
    const redeemed = await redeemInvitation(d, { token: invitation.token, quantity: 1 }, key());
    const rejected = await rejectParticipation(
      organizer(),
      redeemed.participationId,
      { reasonCode: "NOT_ELIGIBLE" },
      key(),
    );
    expect(rejected.state).toBe("REJECTED");
    const privateOffer = (await pool.query<{ current_offer_version_id: string }>(
      `SELECT current_offer_version_id FROM groups WHERE id = $1`,
      [privateGroupId],
    )).rows[0].current_offer_version_id;
    await expect(joinAs(d, privateGroupId, privateOffer, 1)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // ...but a fresh invitation lets them apply again.
    const invitation2 = await createInvitation(organizer(), privateGroupId, {}, key());
    const redeemed2 = await redeemInvitation(d, { token: invitation2.token, quantity: 1 }, key());
    expect(redeemed2.state).toBe("PENDING_APPROVAL");
    expect(redeemed2.participationId).toBe(redeemed.participationId);
  });

  /* ---------------------------------------- (9) cancel and expiry */

  it("(9) cancel closes reservations; an expired group rejects joins", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const a = await freshActor();
    const b = await freshActor();
    const joinedA = await joinAs(a, groupId, offerId, 1);
    const joinedB = await joinAs(b, groupId, offerId, 1);
    const rev = await groupRevision(groupId);
    const cancelled = await cancelGroup(
      organizer(),
      groupId,
      { expectedRevision: rev, reason: "supplier unavailable" },
      key(),
    );
    expect(cancelled.lifecycle).toBe("CANCELLED");
    expect(await participationState(joinedA.participationId)).toBe("CANCELLED");
    expect(await participationState(joinedB.participationId)).toBe("CANCELLED");

    // Expired group: deadline in the past.
    const expiredGroupId = await makeGroup(pool, FIXTURE_IDS.organizer, { deadlineDays: -1 });
    const expiredOfferId = await makeOffer(pool, expiredGroupId, FIXTURE_IDS.organizer);
    const c = await freshActor();
    await expect(joinAs(c, expiredGroupId, expiredOfferId, 1)).rejects.toMatchObject({
      code: "DEADLINE_PASSED",
    });
    expect(await groupLifecycle(expiredGroupId)).toBe("EXPIRED");
    expect(await expireGroupIfDue(expiredGroupId)).toBe(false); // already expired
  });

  /* -------------------------------------------- (10) invitations */

  it("(10) invitation redeem creates PENDING_APPROVAL; revoked invitations cannot be redeemed", async () => {
    const privateGroupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
      minUnits: 2,
    });
    await makeOffer(pool, privateGroupId, FIXTURE_IDS.organizer);
    const invitation = await createInvitation(organizer(), privateGroupId, {}, key());
    expect(invitation.token).toHaveLength(43);
    // The token hash, not the token, is stored.
    const stored = await pool.query<{ token_hash: string }>(
      `SELECT token_hash FROM invitations WHERE id = $1`,
      [invitation.id],
    );
    expect(stored.rows[0].token_hash).not.toContain(invitation.token);
    expect(stored.rows[0].token_hash).toHaveLength(64);

    await expect(
      redeemInvitation(await freshActor(), { token: "nope-nope-nope-nope-nope-nope-1234", quantity: 1 }, key()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const b = await freshActor();
    const redeemed = await redeemInvitation(b, { token: invitation.token, quantity: 2 }, key());
    expect(redeemed.state).toBe("PENDING_APPROVAL");
    // No access before approval: minimal shape only.
    const detail = await getGroupDetail(b, privateGroupId);
    expect((detail as { myParticipationState: string }).myParticipationState).toBe(
      "PENDING_APPROVAL",
    );
    // Approve: FINAL offer fits -> RESERVED, membership APPROVED.
    const rev = await groupRevision(privateGroupId);
    const approved = await approveParticipation(
      organizer(),
      redeemed.participationId,
      { expectedRevision: rev },
      key(),
    );
    expect(approved.state).toBe("RESERVED");
    expect(approved.totalMinor).toBe("2000");
    const full = await getGroupDetail(b, privateGroupId);
    expect((full as { lifecycle: string }).lifecycle).toBe("COLLECTING");
    expect((full as { reservedUnits: number }).reservedUnits).toBe(2);

    // Revoked invitation cannot be redeemed.
    const invitation2 = await createInvitation(organizer(), privateGroupId, {}, key());
    await revokeInvitation(organizer(), invitation2.id, key());
    await expect(
      redeemInvitation(await freshActor(), { token: invitation2.token, quantity: 1 }, key()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("(10b) approving a pending join on an UNKNOWN offer yields INTERESTED, and threshold events fire", async () => {
    const privateGroupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
      minUnits: 2,
    });
    await makeOfferKind(privateGroupId, FIXTURE_IDS.organizer, "UNKNOWN", null);
    const invitation = await createInvitation(organizer(), privateGroupId, {}, key());
    const b = await freshActor();
    const redeemed = await redeemInvitation(b, { token: invitation.token, quantity: 1 }, key());
    const rev = await groupRevision(privateGroupId);
    const approved = await approveParticipation(
      organizer(),
      redeemed.participationId,
      { expectedRevision: rev },
      key(),
    );
    expect(approved.state).toBe("INTERESTED");
    expect(approved.totalMinor).toBeNull();

    // Threshold: a public group with minUnits 2 reaches it on the 2nd reservation.
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, {
      maxUnits: 10,
      minUnits: 2,
    });
    await joinAs(await freshActor(), groupId, offerId, 1);
    let events = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM product_events WHERE group_id = $1 AND event_name = 'threshold_reached'`,
      [groupId],
    );
    expect(Number(events.rows[0].n)).toBe(0);
    await joinAs(await freshActor(), groupId, offerId, 1);
    events = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM product_events WHERE group_id = $1 AND event_name = 'threshold_reached'`,
      [groupId],
    );
    expect(Number(events.rows[0].n)).toBe(1);
  });

  /* --------------------------------- (11) offer immutability trigger */

  it("(11) the offer-immutability trigger rejects raw SQL UPDATEs on offer_versions", async () => {
    const { offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    await expect(
      pool.query(`UPDATE offer_versions SET title = 'tampered' WHERE id = $1`, [offerId]),
    ).rejects.toThrow(/immutable/);
    await expect(
      pool.query(`DELETE FROM offer_versions WHERE id = $1`, [offerId]),
    ).rejects.toThrow(/immutable/);
  });

  /* ----------------- (12) quantity amendment preserves acceptance (ADR-004) */

  it("(12) quantity amendment preserves acceptance and reserved units; no re-accept needed", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    expect(joined.state).toBe("RESERVED");
    const changed = await updateQuantity(
      b,
      joined.participationId,
      { quantity: 2, offerVersionId: offerId, amendmentConsent: true },
      key(),
    );
    expect(changed.quantity).toBe(2);
    // ADR-004 (supersedes the old "quantity change clears acceptance"
    // rule): the explicit amendment preserves the acceptance on the
    // current offer at the new quantity — no silent revocation, no
    // re-accept step — and the server recalculates the total.
    expect(changed.acceptedOfferVersionId).toBe(offerId);
    expect(changed.acceptedAt).not.toBeNull();
    expect(changed.totalMinor).toBe("2000");
    // The amended units still count in group progress.
    const full = await getGroupDetail(organizer(), groupId);
    expect((full as { reservedUnits: number }).reservedUnits).toBe(2);
    // The amendment is in the audit trail (existing audit_events table).
    const audit = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM audit_events WHERE entity_id = $1 AND action = 'participation_quantity_amended'`,
      [joined.participationId],
    );
    expect(Number(audit.rows[0].n)).toBe(1);
  });

  it("roster: owner sees decrypted contacts; listMyGroups shows owned and joined groups", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    await joinGroup(
      b,
      groupId,
      {
        quantity: 1,
        offerVersionId: offerId,
        acceptedTerms: true,
        contactPrivate: "01111111111",
      },
      key(),
    );
    const roster = await listParticipants(organizer(), groupId, { limit: 20, cursor: null });
    expect(roster.data).toHaveLength(1);
    expect(roster.data[0].contactPrivate).toBe("01111111111");
    expect(roster.data[0].state).toBe("RESERVED");
    expect(roster.page.nextCursor).toBeNull();
    await expect(
      listParticipants(b, groupId, { limit: 20, cursor: null }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const mine = await listMyGroups(b, { limit: 20, cursor: null });
    expect(mine.data.some((g) => g.id === groupId && g.role === "PARTICIPANT")).toBe(true);
    const owners = await listMyGroups(organizer(), { limit: 20, cursor: null });
    expect(owners.data.some((g) => g.id === groupId && g.role === "OWNER")).toBe(true);
  });

  it("buyer cannot join twice with the same quantity and double-count", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 2 });
    const b = await freshActor();
    const first = await joinAs(b, groupId, offerId, 2);
    expect(first.state).toBe("RESERVED");
    const again = await joinAs(b, groupId, offerId, 2);
    expect(again.participationId).toBe(first.participationId);
    expect(again.state).toBe("RESERVED");
    const reserved = await pool.query<{ total: string }>(
      `SELECT COALESCE(SUM(quantity), 0) AS total FROM participations
        WHERE group_id = $1 AND state = 'RESERVED'`,
      [groupId],
    );
    expect(Number(reserved.rows[0].total)).toBe(2);
  });

  it("(13) server-computed totals: join + participation DTO carry the real totalMinor", async () => {
    // Regression: node-pg returns BIGINT as strings, so BigInt arithmetic
    // in totalFor threw and every totalMinor came back null. FINAL offer
    // unit price 1000, no extras, quantity 3 => total "3000".
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 3);
    expect(joined.state).toBe("RESERVED");
    expect(joined.totalMinor).toBe("3000");
    const mine = await getMyParticipation(b, joined.participationId);
    expect(mine.totalMinor).toBe("3000");
    expect(mine.quantity).toBe(3);
  });

  it("(14) public DTO carries id + currentOfferVersionId; listMyParticipations is own-rows-only", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer, { maxUnits: 10 });
    const slugRes = await pool.query<{ public_slug: string }>(
      `SELECT public_slug FROM groups WHERE id = $1`,
      [groupId],
    );
    const pub = await getPublicGroupBySlug(slugRes.rows[0].public_slug);
    expect(pub).not.toBeNull();
    expect(pub?.id).toBe(groupId);
    expect(pub?.currentOfferVersionId).toBe(offerId);

    const b = await freshActor();
    const joined = await joinAs(b, groupId, offerId, 1);
    const mine = await listMyParticipations(b);
    expect(mine.some((p) => p.id === joined.participationId)).toBe(true);
    const row = mine.find((p) => p.id === joined.participationId);
    expect(row?.groupId).toBe(groupId);
    expect(row?.currentOfferVersionId).toBe(offerId);
    expect(row?.acceptedOfferVersionId).toBe(offerId);

    const stranger = await freshActor();
    const theirs = await listMyParticipations(stranger);
    expect(theirs.some((p) => p.id === joined.participationId)).toBe(false);
  });
});
