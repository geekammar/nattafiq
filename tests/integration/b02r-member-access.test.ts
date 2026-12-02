/**
 * B02 repair (workstream 4) — membership-aware group read access.
 *
 * Service-level visibility matrix for the shared access module
 * (src/modules/groups/access.ts), via getGroupViewBySlug /
 * getGroupViewById / getPublicGroupBySlug / getGroupDetail /
 * getMyParticipationForGroup. Real PostgreSQL; same setup pattern as
 * the B01 commerce suite (migrations in beforeAll, fixture users).
 *
 * Matrix: public/private x lifecycle states (COLLECTING, CONFIRMING,
 * ORDERED, FULFILLING, COMPLETED, CLOSED_WITH_ISSUES, CANCELLED,
 * EXPIRED incl. deadline-derived, DRAFT) x roles (guest, stranger,
 * owner, approved member, pending applicant, rejected applicant,
 * revoked member, suspended account, unverified account).
 *
 * No real invitation token ever appears in an assertion or a test
 * name — tokens stay in local variables only.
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
  getGroupViewById,
  getGroupViewBySlug,
  type GroupView,
} from "@/modules/groups/access";
import {
  createInvitation,
  getGroupDetail,
  getPublicGroupBySlug,
  redeemInvitation,
} from "@/modules/groups/service";
import {
  approveParticipation,
  getMyParticipationForGroup,
  joinGroup,
  rejectParticipation,
  updateQuantity,
} from "@/modules/participation/service";

const DATABASE_URL = process.env.DATABASE_URL;
const MIGRATION_URL = process.env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
const hasDb = Boolean(DATABASE_URL);

if (!hasDb) {
  console.warn("[integration] DATABASE_URL is not set — integration tests are SKIPPED (CI must set it).");
}

function actor(
  userId: string,
  subject: string,
  overrides: Partial<Actor> = {},
): Actor {
  return {
    userId,
    issuer: "dev-fixture",
    authSubject: subject,
    displayName: "test user",
    verified: true,
    suspended: false,
    isAdmin: false,
    mfaVerified: false,
    adminReverifiedAt: null,
    ...overrides,
  };
}
const organizer = () => actor(FIXTURE_IDS.organizer, "fixture-organizer");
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

describe.runIf(hasDb)("B02r member access — visibility matrix (real PostgreSQL)", () => {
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

  async function freshActor(overrides: Partial<Actor> = {}): Promise<Actor> {
    const id = await makeUser(pool);
    return actor(id, `subject-${id}`, overrides);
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

  /** COLLECTING group (public or private) with a FINAL offer, unit price 1000. */
  async function collectingGroup(
    ownerId: string,
    options: {
      visibility?: string;
      lifecycle?: string;
      deadlineDays?: number;
      paymentPolicy?: string;
      fulfillmentPolicy?: string;
    } = {},
  ): Promise<{ groupId: string; offerId: string; slug: string }> {
    const groupId = await makeGroup(pool, ownerId, {
      visibility: options.visibility ?? "PUBLIC_LINK",
      lifecycle: options.lifecycle ?? "COLLECTING",
      deadlineDays: options.deadlineDays ?? 7,
      paymentPolicy: options.paymentPolicy ?? "COD",
      fulfillmentPolicy: options.fulfillmentPolicy ?? "SUPPLIER",
    });
    const offerId = await makeOffer(pool, groupId, ownerId);
    return { groupId, offerId, slug: await slugOf(groupId) };
  }

  async function joinAs(
    who: Actor,
    groupId: string,
    offerId: string,
    quantity = 1,
  ) {
    return joinGroup(
      who,
      groupId,
      { quantity, offerVersionId: offerId, acceptedTerms: true },
      key(),
    );
  }

  /** Private group + one approved member (via the real invite flow). */
  async function privateGroupWithMember(): Promise<{
    groupId: string;
    slug: string;
    offerId: string;
    member: Actor;
    participationId: string;
  }> {
    const { groupId, offerId, slug } = await collectingGroup(FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
    });
    const member = await freshActor();
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    const redeemed = await redeemInvitation(
      member,
      { token: invitation.token, quantity: 2 },
      key(),
    );
    expect(redeemed.state).toBe("PENDING_APPROVAL");
    const approved = await approveParticipation(
      organizer(),
      redeemed.participationId,
      { expectedRevision: await groupRevision(groupId) },
      key(),
    );
    expect(approved.state).toBe("RESERVED");
    return { groupId, slug, offerId, member, participationId: redeemed.participationId };
  }

  function assertNoPrivateLeak(view: GroupView): void {
    const json = JSON.stringify(view);
    expect(json).not.toContain("paymentInstruction");
    expect(json).not.toContain("payment_instructions");
    expect(json).not.toContain("contactPrivate");
    expect(json).not.toContain("CONTACT_ENCRYPTION");
  }

  it("(1) public COLLECTING: guest sees the public projection; owner/member see their views + own participation", async () => {
    const { groupId, offerId, slug } = await collectingGroup(FIXTURE_IDS.organizer);
    const member = await freshActor();
    const joined = await joinAs(member, groupId, offerId, 2);
    expect(joined.state).toBe("RESERVED");

    const asGuest = await getGroupViewBySlug(slug, guest);
    expect(asGuest.kind).toBe("public");
    if (asGuest.kind !== "public") throw new Error("expected public view");
    expect(asGuest.group.lifecycle).toBe("COLLECTING");
    expect(asGuest.group.title).toBe("test offer");
    expect(asGuest.group.unitPriceMinor).toBe("1000");
    expect(asGuest.group.myParticipation).toBeNull();
    expect("ownerId" in asGuest.group).toBe(false);
    assertNoPrivateLeak(asGuest);

    const asStranger = await getGroupViewBySlug(slug, await freshActor());
    expect(asStranger.kind).toBe("public");
    if (asStranger.kind === "public") expect(asStranger.group.myParticipation).toBeNull();

    const asMember = await getGroupViewBySlug(slug, member, getMyParticipationForGroup);
    expect(asMember.kind).toBe("member");
    if (asMember.kind !== "member") throw new Error("expected member view");
    expect(asMember.group.role).toBe("PARTICIPANT");
    expect(asMember.group.lifecycle).toBe("COLLECTING");
    expect(asMember.group.myParticipation?.quantity).toBe(2);
    expect(asMember.group.myParticipation?.state).toBe("RESERVED");
    expect(asMember.group.myParticipation?.acceptedOfferVersionId).toBe(offerId);
    expect(asMember.group.myParticipation?.totalMinor).toBe("2000");
    assertNoPrivateLeak(asMember);

    const asOwner = await getGroupViewBySlug(slug, organizer(), getMyParticipationForGroup);
    expect(asOwner.kind).toBe("owner");
    if (asOwner.kind !== "owner") throw new Error("expected owner view");
    expect(asOwner.group.role).toBe("OWNER");
    expect(asOwner.group.myParticipation).toBeNull();
    assertNoPrivateLeak(asOwner);

    // The public endpoint stays public-only and actor-less.
    expect(await getPublicGroupBySlug(slug)).not.toBeNull();
    // getGroupDetail preserves its historic shape for owner/member.
    const detail = await getGroupDetail(member, groupId);
    expect((detail as { lifecycle: string }).lifecycle).toBe("COLLECTING");
    expect("role" in detail).toBe(false);
  });

  it.each([
    "CONFIRMING",
    "ORDERED",
    "FULFILLING",
    "COMPLETED",
    "CLOSED_WITH_ISSUES",
    "CANCELLED",
    "EXPIRED",
  ])("(2) public %s: guest still opens the group (status shown, not a dead link)", async (lifecycle) => {
    const { slug } = await collectingGroup(FIXTURE_IDS.organizer, { lifecycle });
    const view = await getGroupViewBySlug(slug, guest);
    expect(view.kind).toBe("public");
    if (view.kind !== "public") throw new Error("expected public view");
    expect(view.group.lifecycle).toBe(lifecycle);
    expect(view.group.title).toBe("test offer");
    // The public endpoint agrees — no more 404 for non-collecting groups.
    const pub = await getPublicGroupBySlug(slug);
    expect(pub).not.toBeNull();
    expect(pub?.lifecycle).toBe(lifecycle);
    assertNoPrivateLeak(view);
  });

  it("(2b) public COLLECTING past its deadline reads as EXPIRED, still public", async () => {
    const { slug } = await collectingGroup(FIXTURE_IDS.organizer, { deadlineDays: -1 });
    const view = await getGroupViewBySlug(slug, guest);
    expect(view.kind).toBe("public");
    if (view.kind !== "public") throw new Error("expected public view");
    expect(view.group.lifecycle).toBe("EXPIRED");
  });

  it("(3) public DRAFT: only the owner sees it; everyone else gets neutral not-found", async () => {
    const { groupId, slug } = await collectingGroup(FIXTURE_IDS.organizer, {
      lifecycle: "DRAFT",
    });
    expect(await getGroupViewBySlug(slug, guest)).toEqual({ kind: "not-found" });
    expect(await getGroupViewBySlug(slug, await freshActor())).toEqual({ kind: "not-found" });
    expect(await getPublicGroupBySlug(slug)).toBeNull();
    const asOwner = await getGroupViewBySlug(slug, organizer());
    expect(asOwner.kind).toBe("owner");
    if (asOwner.kind === "owner") expect(asOwner.group.lifecycle).toBe("DRAFT");
    await expect(getGroupDetail(await freshActor(), groupId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("(4) suspended public group: no public content; owner/member reads preserved", async () => {
    const { groupId, offerId, slug } = await collectingGroup(FIXTURE_IDS.organizer);
    const member = await freshActor();
    await joinAs(member, groupId, offerId, 1);
    await pool.query(`UPDATE groups SET moderation = 'SUSPENDED' WHERE id = $1`, [groupId]);

    expect(await getGroupViewBySlug(slug, guest)).toEqual({ kind: "not-found" });
    expect(await getGroupViewBySlug(slug, await freshActor())).toEqual({ kind: "not-found" });
    expect(await getPublicGroupBySlug(slug)).toBeNull();

    const asOwner = await getGroupViewBySlug(slug, organizer());
    expect(asOwner.kind).toBe("owner");
    if (asOwner.kind === "owner") expect(asOwner.group.moderation).toBe("SUSPENDED");
    const asMember = await getGroupViewBySlug(slug, member, getMyParticipationForGroup);
    expect(asMember.kind).toBe("member");
    if (asMember.kind === "member") {
      expect(asMember.group.moderation).toBe("SUSPENDED");
      expect(asMember.group.myParticipation?.state).toBe("RESERVED");
    }
    // getGroupDetail keeps the historic owner-read behavior (R4).
    const detail = await getGroupDetail(organizer(), groupId);
    expect((detail as { moderation: string }).moderation).toBe("SUSPENDED");
  });

  it("(5) private group: stranger/guest get neutral 404; pending sees minimal only; approved member + owner see the group", async () => {
    const { groupId, slug } = await collectingGroup(FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
    });
    expect(await getGroupViewBySlug(slug, guest)).toEqual({ kind: "not-found" });
    expect(await getGroupViewBySlug(slug, await freshActor())).toEqual({ kind: "not-found" });
    expect(await getPublicGroupBySlug(slug)).toBeNull();

    // Pending applicant: minimal shape, exactly the permitted keys.
    const applicant = await freshActor();
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    const redeemed = await redeemInvitation(
      applicant,
      { token: invitation.token, quantity: 1 },
      key(),
    );
    expect(redeemed.state).toBe("PENDING_APPROVAL");
    const asPending = await getGroupViewBySlug(slug, applicant);
    expect(asPending.kind).toBe("pending");
    if (asPending.kind !== "pending") throw new Error("expected pending view");
    expect(Object.keys(asPending.detail).sort()).toEqual(
      ["id", "lifecycle", "moderation", "myParticipationState", "slug"].sort(),
    );
    expect(asPending.detail.myParticipationState).toBe("PENDING_APPROVAL");
    expect(JSON.stringify(asPending)).not.toContain("test offer");
    assertNoPrivateLeak(asPending);
    // getGroupDetail agrees (historic minimal shape).
    const detail = await getGroupDetail(applicant, groupId);
    expect(Object.keys(detail).sort()).toEqual(
      ["id", "lifecycle", "moderation", "myParticipationState", "slug"].sort(),
    );

    // Approve -> full member view with the reservation attached.
    const approved = await approveParticipation(
      organizer(),
      redeemed.participationId,
      { expectedRevision: await groupRevision(groupId) },
      key(),
    );
    expect(approved.state).toBe("RESERVED");
    const asMember = await getGroupViewBySlug(slug, applicant, getMyParticipationForGroup);
    expect(asMember.kind).toBe("member");
    if (asMember.kind !== "member") throw new Error("expected member view");
    expect(asMember.group.role).toBe("PARTICIPANT");
    expect(asMember.group.visibility).toBe("PRIVATE");
    expect(asMember.group.myParticipation?.quantity).toBe(1);
    assertNoPrivateLeak(asMember);

    const asOwner = await getGroupViewBySlug(slug, organizer());
    expect(asOwner.kind).toBe("owner");

    // getGroupViewById resolves the same views as the slug lookup.
    const byId = await getGroupViewById(groupId, applicant, getMyParticipationForGroup);
    expect(byId.kind).toBe("member");
    expect(await getGroupViewById(groupId, await freshActor())).toEqual({ kind: "not-found" });
    expect(await getGroupViewById(randomUUID(), guest)).toEqual({ kind: "not-found" });
  });

  it("(6) rejected applicant and revoked member get neutral 404 (no existence leak)", async () => {
    const { groupId, slug } = await collectingGroup(FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
    });
    // Rejected applicant.
    const rejected = await freshActor();
    const inv1 = await createInvitation(organizer(), groupId, {}, key());
    const red1 = await redeemInvitation(
      rejected,
      { token: inv1.token, quantity: 1 },
      key(),
    );
    await rejectParticipation(
      organizer(),
      red1.participationId,
      { reasonCode: "NOT_ELIGIBLE" },
      key(),
    );
    expect(await getGroupViewBySlug(slug, rejected)).toEqual({ kind: "not-found" });
    await expect(getGroupDetail(rejected, groupId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    // Approved member whose membership is later revoked.
    const member = await freshActor();
    const inv = await createInvitation(organizer(), groupId, {}, key());
    const red = await redeemInvitation(member, { token: inv.token, quantity: 1 }, key());
    await approveParticipation(
      organizer(),
      red.participationId,
      { expectedRevision: await groupRevision(groupId) },
      key(),
    );
    expect((await getGroupViewBySlug(slug, member, getMyParticipationForGroup)).kind).toBe(
      "member",
    );
    await pool.query(
      `UPDATE group_memberships SET status = 'REVOKED', revoked_at = now(), updated_at = now()
        WHERE group_id = $1 AND user_id = $2`,
      [groupId, member.userId],
    );
    expect(await getGroupViewBySlug(slug, member)).toEqual({ kind: "not-found" });
  });

  it("(7) suspended account: no member/owner/pending view — public at most, private 404", async () => {
    const { slug } = await collectingGroup(FIXTURE_IDS.organizer);
    const { groupId: privId, slug: privSlug, member } = await privateGroupWithMember();

    // The suspended actor IS the approved private member (same user id,
    // suspended flag on) — suspension must still deny member access.
    const suspendedMember = actor(member.userId as string, `subject-${member.userId}`, {
      suspended: true,
    });
    expect(await getGroupViewBySlug(privSlug, suspendedMember)).toEqual({ kind: "not-found" });
    await expect(getGroupDetail(suspendedMember, privId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    // Suspended owner: no owner view either.
    const suspendedOwner = actor(FIXTURE_IDS.organizer, "fixture-organizer", {
      suspended: true,
    });
    const pubAsSuspendedOwner = await getGroupViewBySlug(slug, suspendedOwner);
    expect(pubAsSuspendedOwner.kind).toBe("public");
    if (pubAsSuspendedOwner.kind === "public") {
      expect(pubAsSuspendedOwner.group.myParticipation).toBeNull();
    }
    expect(await getGroupViewBySlug(privSlug, suspendedOwner)).toEqual({ kind: "not-found" });

    // The participation loader itself refuses suspended actors.
    await expect(getMyParticipationForGroup(suspendedMember, privId)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("(8) unverified account: public at most, private 404", async () => {
    const { slug } = await collectingGroup(FIXTURE_IDS.organizer);
    const { slug: privSlug } = await collectingGroup(FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
    });
    const unverified = await freshActor({ verified: false });
    expect((await getGroupViewBySlug(slug, unverified)).kind).toBe("public");
    expect(await getGroupViewBySlug(privSlug, unverified)).toEqual({ kind: "not-found" });
  });

  it("(9) member view renders the amended quantity via the participation row", async () => {
    const { groupId, offerId, slug } = await collectingGroup(FIXTURE_IDS.organizer);
    const member = await freshActor();
    const joined = await joinAs(member, groupId, offerId, 2);
    expect(joined.state).toBe("RESERVED");
    await updateQuantity(
      member,
      joined.participationId,
      // Integrator fix: WS1 (ADR-004) made amendmentConsent: true a
      // required part of every explicit amendment; this test performs
      // one (acceptance is asserted preserved below), so consent is
      // passed. WS4's branch predates the WS1 rewrite.
      { quantity: 3, offerVersionId: offerId, amendmentConsent: true },
      key(),
    );

    const mine = await getMyParticipationForGroup(member, groupId);
    expect(mine).not.toBeNull();
    expect(mine?.quantity).toBe(3);
    expect(mine?.totalMinor).toBe("3000");

    const view = await getGroupViewBySlug(slug, member, getMyParticipationForGroup);
    expect(view.kind).toBe("member");
    if (view.kind !== "member") throw new Error("expected member view");
    expect(view.group.myParticipation?.quantity).toBe(3);
    expect(view.group.myParticipation?.totalMinor).toBe("3000");
    // The acceptance flag rides along, so the page can render the
    // current-offer acceptance state without a second query.
    expect(view.group.myParticipation?.acceptedOfferVersionId).toBe(
      mine?.acceptedOfferVersionId ?? null,
    );
    expect(view.group.currentOfferVersionId).toBe(offerId);
  });

  it("(10) getMyParticipationForGroup: own row only, null for strangers, refused for guests", async () => {
    const { groupId, offerId } = await collectingGroup(FIXTURE_IDS.organizer);
    const member = await freshActor();
    const joined = await joinAs(member, groupId, offerId, 1);
    const mine = await getMyParticipationForGroup(member, groupId);
    expect(mine?.id).toBe(joined.participationId);
    expect(await getMyParticipationForGroup(await freshActor(), groupId)).toBeNull();
    await expect(getMyParticipationForGroup(guest, groupId)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("(11) private group in CONFIRMING: approved member still opens it; stranger still 404", async () => {
    // Realistic order: the member is approved while COLLECTING, then
    // the group moves to CONFIRMING (invitations require DRAFT or
    // COLLECTING, so the lifecycle change is a direct state move here).
    const { groupId, slug, member } = await privateGroupWithMember();
    await pool.query(`UPDATE groups SET lifecycle = 'CONFIRMING' WHERE id = $1`, [groupId]);
    const asMember = await getGroupViewBySlug(slug, member, getMyParticipationForGroup);
    expect(asMember.kind).toBe("member");
    if (asMember.kind === "member") expect(asMember.group.lifecycle).toBe("CONFIRMING");
    expect(await getGroupViewBySlug(slug, await freshActor())).toEqual({ kind: "not-found" });
  });
});
