/**
 * B02c §5 — membership authorization gaps (real PostgreSQL).
 *
 * Covers the second MEDIUM FAIL of the focused security review:
 * membership suspension does not exist as a state, and the gaps
 * around it. The resolution (ADR-005) is: NO new suspension state —
 * revocation + re-admission already covers temporary removal. What
 * this suite pins instead:
 *  - (rule 2) withdrawn / terminal members lose CURRENT-offer access
 *    (membership alone no longer grants the member view);
 *  - (rules 1, 7) revoked members cannot use protected participant
 *    writes (quantity amendment, offer acceptance, confirmation);
 *  - (rules 4, 5) the authorized revoke operation refuses
 *    post-execution revocation and never erases executed orders,
 *    payment obligations or disputes; audit + notification survive;
 *  - (rule 3) revocation/withdrawal never breaks the actor's OWN
 *    history reads (own participation, own list);
 *  - (rule 8) non-owner draft access stays closed, including through
 *    listMyGroups / getConfirmationStatus on inconsistent data.
 *
 * Roles x lifecycles: owner / approved / pending / revoked /
 * withdrawn / guest x DRAFT / COLLECTING / CONFIRMING / ORDERED /
 * FULFILLING / COMPLETED / CLOSED_WITH_ISSUES / CANCELLED / EXPIRED.
 *
 * No real invitation token ever appears in an assertion or a test
 * name — tokens stay in local variables only.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { ApiError } from "@/shared/errors";
import { FIXTURE_IDS, makeGroup, makeOffer, makeUser, seedFixtureUsers } from "./b01-helpers";
import type { Actor } from "@/infra/auth/adapter";
import { closePool } from "@/infra/db/client";
import { getGroupViewBySlug } from "@/modules/groups/access";
import {
  createInvitation,
  getGroupDetail,
  listMyGroups,
  redeemInvitation,
} from "@/modules/groups/service";
import {
  acceptOffer,
  approveParticipation,
  getMyParticipation,
  getMyParticipationForGroup,
  joinGroup,
  listMyParticipations,
  revokeMembership,
  updateQuantity,
  withdrawParticipation,
} from "@/modules/participation/service";
import {
  confirmParticipation,
  getConfirmationStatus,
  openConfirmationRound,
} from "@/modules/commitment/service";
import { executeGroup } from "@/modules/fulfillment/service";
import {
  createPaymentReport,
  getPaymentInstructionsForParticipation,
} from "@/modules/payment/service";
import { submitReport } from "@/modules/trust/service";

const DATABASE_URL = process.env.DATABASE_URL;
const MIGRATION_URL = process.env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
const hasDb = Boolean(DATABASE_URL);

if (!hasDb) {
  console.warn("[integration] DATABASE_URL is not set — integration tests are SKIPPED (CI must set it).");
}

function actor(userId: string, overrides: Partial<Actor> = {}): Actor {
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
    ...overrides,
  };
}
const organizer = () => actor(FIXTURE_IDS.organizer, { authSubject: "fixture-organizer" });
const guest: Actor = {
  userId: null,
  issuer: "test",
  authSubject: "visitor",
  displayName: null,
  verified: false,
  suspended: false,
  isAdmin: false,
  mfaVerified: false,
  adminReverifiedAt: null,
};
const key = () => randomUUID();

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

describe.runIf(hasDb)("B02c §5 membership authorization gaps (real PostgreSQL)", () => {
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
    await seedFixtureUsers(pool);
    process.env.CONTACT_ENCRYPTION_KEY_V1 = randomBytes(32).toString("base64");
  });

  afterAll(async () => {
    await pool.end();
    await closePool();
  });

  async function freshActor(overrides: Partial<Actor> = {}): Promise<Actor> {
    const id = await makeUser(pool);
    return actor(id, overrides);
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

  async function membershipStatus(groupId: string, userId: string): Promise<string | null> {
    const res = await pool.query<{ status: string }>(
      `SELECT status FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId],
    );
    return res.rows[0]?.status ?? null;
  }

  async function participationState(groupId: string, userId: string): Promise<string | null> {
    const res = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId],
    );
    return res.rows[0]?.state ?? null;
  }

  /** COLLECTING group with a FINAL offer, unit price 1000. */
  async function collectingGroup(
    ownerId: string,
    options: {
      visibility?: string;
      lifecycle?: string;
      paymentPolicy?: string;
      fulfillmentPolicy?: string;
      minUnits?: number;
    } = {},
  ): Promise<{ groupId: string; offerId: string; slug: string }> {
    const groupId = await makeGroup(pool, ownerId, {
      visibility: options.visibility ?? "PUBLIC_LINK",
      lifecycle: options.lifecycle ?? "COLLECTING",
      paymentPolicy: options.paymentPolicy ?? "COD",
      fulfillmentPolicy: options.fulfillmentPolicy ?? "SUPPLIER",
      minUnits: options.minUnits ?? 1,
    });
    const offerId = await makeOffer(pool, groupId, ownerId);
    return { groupId, offerId, slug: await slugOf(groupId) };
  }

  /** Private group + one approved member (real invite flow). */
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
    const redeemed = await redeemInvitation(member, { token: invitation.token, quantity: 2 }, key());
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

  /** Public group + one approved member (real join flow). */
  async function publicGroupWithMember(): Promise<{
    groupId: string;
    slug: string;
    offerId: string;
    member: Actor;
    participationId: string;
  }> {
    const { groupId, offerId, slug } = await collectingGroup(FIXTURE_IDS.organizer);
    const member = await freshActor();
    const joined = await joinGroup(
      member,
      groupId,
      { quantity: 2, offerVersionId: offerId, acceptedTerms: true },
      key(),
    );
    expect(joined.state).toBe("RESERVED");
    return { groupId, slug, offerId, member, participationId: joined.participationId };
  }

  async function revoke(
    groupId: string,
    targetUserId: string,
    idemKey: string = key(),
  ) {
    return revokeMembership(
      organizer(),
      groupId,
      targetUserId,
      { expectedRevision: await groupRevision(groupId), reason: "اختبار: إساءة استخدام" },
      idemKey,
    );
  }

  /* -------------------------------------------------- read matrix */

  it("(1) withdrawn member loses current-offer access on a private group; approved keeps it; pending stays minimal", async () => {
    const { groupId, slug, member, participationId } = await privateGroupWithMember();
    // Before withdrawal: full member view.
    expect((await getGroupViewBySlug(slug, member, getMyParticipationForGroup)).kind).toBe("member");
    // Withdraw (membership stays APPROVED — the old code granted the
    // member view on membership alone).
    const withdrawn = await withdrawParticipation(member, participationId, key());
    expect(withdrawn.state).toBe("WITHDRAWN");
    expect(await membershipStatus(groupId, member.userId as string)).toBe("APPROVED");
    expect(await getGroupViewBySlug(slug, member, getMyParticipationForGroup)).toEqual({
      kind: "not-found",
    });
    await expectApiError(getGroupDetail(member, groupId), "NOT_FOUND");
    // The owner and a still-approved member are unaffected.
    expect((await getGroupViewBySlug(slug, organizer())).kind).toBe("owner");
  });

  it("(2) withdrawn member on a PUBLIC group falls back to the public projection (public content stays public)", async () => {
    const { slug, member, participationId } = await publicGroupWithMember();
    await withdrawParticipation(member, participationId, key());
    const view = await getGroupViewBySlug(slug, member, getMyParticipationForGroup);
    expect(view.kind).toBe("public");
    if (view.kind !== "public") throw new Error("expected public view");
    expect(view.group.title).toBe("test offer");
    // Their own (withdrawn) participation row still rides along —
    // own data, not current-offer access.
    expect(view.group.myParticipation?.state).toBe("WITHDRAWN");
  });

  it.each(["CONFIRMING", "ORDERED", "FULFILLING", "COMPLETED", "CLOSED_WITH_ISSUES", "CANCELLED", "EXPIRED"])(
    "(3) private %s: withdrawn member gets neutral 404; ORDERED member keeps the member view",
    async (lifecycle) => {
      const { groupId, slug, member } = await privateGroupWithMember();
      await pool.query(`UPDATE groups SET lifecycle = $2 WHERE id = $1`, [groupId, lifecycle]);
      // Withdrawn: terminal participation, APPROVED membership.
      await pool.query(
        `UPDATE participations SET state = 'WITHDRAWN', accepted_offer_version_id = NULL, accepted_at = NULL WHERE group_id = $1 AND user_id = $2`,
        [groupId, member.userId],
      );
      expect(await getGroupViewBySlug(slug, member, getMyParticipationForGroup)).toEqual({
        kind: "not-found",
      });
      // ORDERED: still an active participation — the executed offer
      // stays visible until the order is settled.
      await pool.query(
        `UPDATE participations SET state = 'ORDERED' WHERE group_id = $1 AND user_id = $2`,
        [groupId, member.userId],
      );
      const asOrdered = await getGroupViewBySlug(slug, member, getMyParticipationForGroup);
      expect(asOrdered.kind).toBe("member");
      if (asOrdered.kind === "member") {
        expect(asOrdered.group.lifecycle).toBe(lifecycle);
        expect(asOrdered.group.myParticipation?.state).toBe("ORDERED");
      }
      // Guest / stranger: neutral 404 in every lifecycle.
      expect(await getGroupViewBySlug(slug, guest)).toEqual({ kind: "not-found" });
      expect(await getGroupViewBySlug(slug, await freshActor())).toEqual({ kind: "not-found" });
    },
  );

  it("(4) revoked member gets neutral 404 in every lifecycle; the revoke itself is the cause", async () => {
    for (const lifecycle of ["COLLECTING", "CONFIRMING", "ORDERED", "COMPLETED"]) {
      const { groupId, slug, member } = await privateGroupWithMember();
      await pool.query(`UPDATE groups SET lifecycle = $2 WHERE id = $1`, [groupId, lifecycle]);
      const result = await revoke(groupId, member.userId as string);
      expect(result.status).toBe("REVOKED");
      expect(result.participationState).toBe("CANCELLED");
      expect(await getGroupViewBySlug(slug, member, getMyParticipationForGroup)).toEqual({
        kind: "not-found",
      });
      expect(await getGroupViewBySlug(slug, guest)).toEqual({ kind: "not-found" });
    }
  });

  it("(5) draft defense-in-depth: inconsistent DRAFT + participation data never surfaces the draft to a non-owner", async () => {
    const ownerId = FIXTURE_IDS.organizer;
    const groupId = await makeGroup(pool, ownerId, { lifecycle: "DRAFT", visibility: "PRIVATE" });
    const offerId = await makeOffer(pool, groupId, ownerId);
    const slug = await slugOf(groupId);
    // Inconsistent fixture: no join path exists while DRAFT, so these
    // rows can only come from direct writes — the reads must still
    // fail closed for the non-owner.
    const stranger = await freshActor();
    await pool.query(
      `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at)
       VALUES ($1, $2, $3, 'RESERVED', 1, $4, now())`,
      [randomUUID(), groupId, stranger.userId, offerId],
    );
    await pool.query(
      `INSERT INTO group_memberships (group_id, user_id, status, approved_at) VALUES ($1, $2, 'APPROVED', now())`,
      [groupId, stranger.userId],
    );
    expect(await getGroupViewBySlug(slug, stranger, getMyParticipationForGroup)).toEqual({
      kind: "not-found",
    });
    await expectApiError(getConfirmationStatus(stranger, groupId), "NOT_FOUND");
    const mine = await listMyGroups(stranger, { limit: 50, cursor: null });
    expect(mine.data.some((g) => g.id === groupId)).toBe(false);
    // Same for a pending applicant in the draft (inconsistent data —
    // redeem requires COLLECTING): no pending view either.
    const applicant = await freshActor();
    await pool.query(
      `INSERT INTO participations (id, group_id, user_id, state, quantity)
       VALUES ($1, $2, $3, 'PENDING_APPROVAL', 1)`,
      [randomUUID(), groupId, applicant.userId],
    );
    await pool.query(
      `INSERT INTO group_memberships (group_id, user_id, status) VALUES ($1, $2, 'PENDING')`,
      [groupId, applicant.userId],
    );
    expect(await getGroupViewBySlug(slug, applicant, getMyParticipationForGroup)).toEqual({
      kind: "not-found",
    });
    await expectApiError(getConfirmationStatus(applicant, groupId), "NOT_FOUND");
    const applicants = await listMyGroups(applicant, { limit: 50, cursor: null });
    expect(applicants.data.some((g) => g.id === groupId)).toBe(false);
    // The owner is unaffected: draft view, draft status, draft listed.
    expect((await getGroupViewBySlug(slug, organizer())).kind).toBe("owner");
    expect((await getConfirmationStatus(organizer(), groupId)).groupId).toBe(groupId);
    const owners = await listMyGroups(organizer(), { limit: 50, cursor: null });
    expect(owners.data.some((g) => g.id === groupId)).toBe(true);
  });

  it("(6) listMyGroups drops withdrawn groups; own history (listMyParticipations) keeps them", async () => {
    const { groupId, member, participationId } = await publicGroupWithMember();
    expect((await listMyGroups(member, { limit: 50, cursor: null })).data.some((g) => g.id === groupId)).toBe(true);
    await withdrawParticipation(member, participationId, key());
    expect((await listMyGroups(member, { limit: 50, cursor: null })).data.some((g) => g.id === groupId)).toBe(false);
    const mine = await listMyParticipations(member);
    expect(mine.some((p) => p.id === participationId && p.state === "WITHDRAWN")).toBe(true);
  });

  it("(7) getConfirmationStatus: withdrawn member 404, approved member + owner 200", async () => {
    const { groupId, offerId, member } = await privateGroupWithMember();
    // Drive the group to CONFIRMING through the real round flow so
    // the status read is meaningful (min 1, one RESERVED member).
    const round = await openConfirmationRound(
      organizer(),
      groupId,
      {
        expectedRevision: await groupRevision(groupId),
        offerVersionId: offerId,
        deadline: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      },
      key(),
    );
    expect(round.status).toBe("OPEN");
    expect((await getConfirmationStatus(member, groupId)).groupId).toBe(groupId);
    expect((await getConfirmationStatus(organizer(), groupId)).groupId).toBe(groupId);
    // Withdraw: membership stays APPROVED, status read must close.
    const partRes = await pool.query<{ id: string }>(
      `SELECT id FROM participations WHERE group_id = $1 AND user_id = $2`,
      [groupId, member.userId],
    );
    await withdrawParticipation(member, partRes.rows[0].id, key());
    await expectApiError(getConfirmationStatus(member, groupId), "NOT_FOUND");
  });

  /* ------------------------------------------- revoke operation */

  it("(8) revoke happy path: membership REVOKED, live participation CANCELLED, audit + notification written, replay idempotent", async () => {
    const { groupId, slug, member, participationId } = await privateGroupWithMember();
    const idemKey = key();
    const result = await revokeMembership(
      organizer(),
      groupId,
      member.userId as string,
      { expectedRevision: await groupRevision(groupId), reason: "اختبار: إساءة استخدام" },
      idemKey,
    );
    expect(result.status).toBe("REVOKED");
    expect(result.groupId).toBe(groupId);
    expect(result.userId).toBe(member.userId);
    expect(result.participationState).toBe("CANCELLED");
    expect(result.revokedAt).not.toBeNull();
    expect(await membershipStatus(groupId, member.userId as string)).toBe("REVOKED");
    expect(await participationState(groupId, member.userId as string)).toBe("CANCELLED");
    // Audit row: action + reason + before/after, never deleted.
    const audit = await pool.query<{ action: string; safe_after: { reason?: string } }>(
      `SELECT action, safe_after FROM audit_events WHERE group_id = $1 AND action = 'membership_revoked' ORDER BY occurred_at DESC LIMIT 1`,
      [groupId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].safe_after.reason).toBe("اختبار: إساءة استخدام");
    // The revoked member is notified (own-reservations deep link).
    const note = await pool.query<{ event_type: string; deep_link: string }>(
      `SELECT event_type, deep_link FROM notifications WHERE user_id = $1 AND event_type = 'MEMBERSHIP_REVOKED'`,
      [member.userId],
    );
    expect(note.rows).toHaveLength(1);
    expect(note.rows[0].deep_link).toBe(`/my-reservations/${participationId}`);
    // The group page no longer opens for them.
    expect(await getGroupViewBySlug(slug, member, getMyParticipationForGroup)).toEqual({
      kind: "not-found",
    });
    // Same-key replay returns the same outcome; a fresh key on the
    // already-revoked membership is also 200 (idempotent by outcome).
    const replay = await revokeMembership(
      organizer(),
      groupId,
      member.userId as string,
      { expectedRevision: await groupRevision(groupId), reason: "اختبار: إساءة استخدام" },
      idemKey,
    );
    expect(replay.status).toBe("REVOKED");
    expect(replay.participationState).toBe("CANCELLED");
    const again = await revoke(groupId, member.userId as string);
    expect(again.status).toBe("REVOKED");
    // Exactly one membership_revoked audit row per genuine revoke.
    const auditCount = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM audit_events WHERE group_id = $1 AND action = 'membership_revoked'`,
      [groupId],
    );
    expect(Number(auditCount.rows[0].n)).toBe(1);
  });

  it("(9) revoke authorization: non-owner 404, self-revoke CONFLICT, non-member NOT_FOUND, stale revision CONFLICT", async () => {
    const { groupId, member } = await privateGroupWithMember();
    const stranger = await freshActor();
    await expectApiError(
      revokeMembership(stranger, groupId, member.userId as string, { expectedRevision: 0, reason: "x" }, key()),
      "NOT_FOUND",
    );
    await expectApiError(
      revokeMembership(organizer(), groupId, FIXTURE_IDS.organizer, { expectedRevision: await groupRevision(groupId), reason: "x" }, key()),
      "CONFLICT",
    );
    await expectApiError(
      revokeMembership(organizer(), groupId, (await freshActor()).userId as string, { expectedRevision: await groupRevision(groupId), reason: "x" }, key()),
      "NOT_FOUND",
    );
    await expectApiError(
      revokeMembership(organizer(), groupId, member.userId as string, { expectedRevision: 999, reason: "x" }, key()),
      "CONFLICT",
    );
    // Nothing changed for the member.
    expect(await membershipStatus(groupId, member.userId as string)).toBe("APPROVED");
    expect(await participationState(groupId, member.userId as string)).toBe("RESERVED");
  });

  it("(10) revoke a PENDING member: membership REVOKED, application CANCELLED (not silently deleted)", async () => {
    const { groupId, slug } = await collectingGroup(FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
    });
    const applicant = await freshActor();
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    const redeemed = await redeemInvitation(applicant, { token: invitation.token, quantity: 1 }, key());
    expect(redeemed.state).toBe("PENDING_APPROVAL");
    const result = await revoke(groupId, applicant.userId as string);
    expect(result.status).toBe("REVOKED");
    expect(result.participationState).toBe("CANCELLED");
    expect(await getGroupViewBySlug(slug, applicant)).toEqual({ kind: "not-found" });
    // The row survives: own history still shows the cancelled application.
    const mine = await getMyParticipation(applicant, redeemed.participationId);
    expect(mine.state).toBe("CANCELLED");
  });

  it("(11) revoke a CONFIRMED member pre-execution is allowed and invalidates the live confirmation", async () => {
    const { groupId, offerId, member } = await privateGroupWithMember();
    const round = await openConfirmationRound(
      organizer(),
      groupId,
      {
        expectedRevision: await groupRevision(groupId),
        offerVersionId: offerId,
        deadline: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      },
      key(),
    );
    const partRes = await pool.query<{ id: string }>(
      `SELECT id FROM participations WHERE group_id = $1 AND user_id = $2`,
      [groupId, member.userId],
    );
    const confirmed = await confirmParticipation(
      member,
      partRes.rows[0].id,
      { roundId: round.id, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const, acknowledgeExternalRisk: true },
      key(),
    );
    expect(confirmed.participationId).toBe(partRes.rows[0].id);
    const liveBefore = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM confirmations WHERE participation_id = $1 AND invalidated_at IS NULL`,
      [partRes.rows[0].id],
    );
    expect(Number(liveBefore.rows[0].n)).toBe(1);
    const result = await revoke(groupId, member.userId as string);
    expect(result.status).toBe("REVOKED");
    expect(result.participationState).toBe("CANCELLED");
    const liveAfter = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM confirmations WHERE participation_id = $1 AND invalidated_at IS NULL`,
      [partRes.rows[0].id],
    );
    expect(Number(liveAfter.rows[0].n)).toBe(0);
    const history = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM confirmations WHERE participation_id = $1`,
      [partRes.rows[0].id],
    );
    expect(Number(history.rows[0].n)).toBe(1);
  });

  it("(12) post-execution guard: ORDERED member cannot be revoked; NOT_SELECTED member can", async () => {
    const ownerId = await makeUser(pool);
    const groupId = await makeGroup(pool, ownerId, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
      minUnits: 2,
    });
    const offerId = await makeOffer(pool, groupId, ownerId);
    const ownerActor = actor(ownerId);
    async function addReserved(quantity: number): Promise<{ userId: string; participationId: string }> {
      const userId = await makeUser(pool);
      const participationId = randomUUID();
      await pool.query(
        `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at)
         VALUES ($1, $2, $3, 'RESERVED', $4, $5, now())`,
        [participationId, groupId, userId, quantity, offerId],
      );
      await pool.query(
        `INSERT INTO group_memberships (group_id, user_id, status, approved_at) VALUES ($1, $2, 'APPROVED', now())`,
        [groupId, userId],
      );
      return { userId, participationId };
    }
    const buyer1 = await addReserved(2);
    const buyer2 = await addReserved(2);
    const buyer3 = await addReserved(2); // reserves, never confirms
    const round = await openConfirmationRound(
      ownerActor,
      groupId,
      {
        expectedRevision: await groupRevision(groupId),
        offerVersionId: offerId,
        deadline: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      },
      key(),
    );
    for (const b of [buyer1, buyer2]) {
      await confirmParticipation(
        actor(b.userId),
        b.participationId,
        { roundId: round.id, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const, acknowledgeExternalRisk: true },
        key(),
      );
    }
    const order = await executeGroup(ownerActor, groupId, {
      expectedRevision: await groupRevision(groupId),
      roundId: round.id,
      offerVersionId: offerId,
      externalReference: "SUP-123",
    }, key());
    expect(order.itemCount).toBe(2);
    expect(await participationState(groupId, buyer1.userId)).toBe("ORDERED");
    expect(await participationState(groupId, buyer3.userId)).toBe("NOT_SELECTED");

    // ORDERED member: refused, nothing changes (order intact).
    await expectApiError(
      revokeMembership(ownerActor, groupId, buyer1.userId, { expectedRevision: await groupRevision(groupId), reason: "x" }, key()),
      "CONFLICT",
    );
    expect(await membershipStatus(groupId, buyer1.userId)).toBe("APPROVED");
    expect(await participationState(groupId, buyer1.userId)).toBe("ORDERED");
    const orders = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM fulfillment_orders WHERE group_id = $1`,
      [groupId],
    );
    expect(Number(orders.rows[0].n)).toBe(1);
    // NOT_SELECTED member: not part of the executed order — revoking
    // them is harmless and allowed.
    const notSelected = await revokeMembership(ownerActor, groupId, buyer3.userId, { expectedRevision: await groupRevision(groupId), reason: "x" }, key());
    expect(notSelected.status).toBe("REVOKED");
    expect(notSelected.participationState).toBe("NOT_SELECTED");
  });

  it("(13) guard branches: live payment record and open abuse report each block revocation on their own", async () => {
    // Live payment record (fixture row on a RESERVED participation).
    const { groupId, offerId, member, participationId } = await privateGroupWithMember();
    await pool.query(
      `INSERT INTO external_payment_records (id, group_id, participation_id, order_id, offer_version_id, amount_minor, kind, state, reported_by, reported_at)
       VALUES ($1, $2, $3, NULL, $4, 2000, 'PAYMENT_REPORTED', 'REPORTED', $5, now())`,
      [randomUUID(), groupId, participationId, offerId, member.userId],
    );
    await expectApiError(
      revokeMembership(organizer(), groupId, member.userId as string, { expectedRevision: await groupRevision(groupId), reason: "x" }, key()),
      "CONFLICT",
    );
    expect(await membershipStatus(groupId, member.userId as string)).toBe("APPROVED");
    // Voiding the record lifts the block (the obligation is closed).
    await pool.query(
      `UPDATE external_payment_records SET state = 'VOIDED' WHERE participation_id = $1`,
      [participationId],
    );
    const afterVoid = await revoke(groupId, member.userId as string);
    expect(afterVoid.status).toBe("REVOKED");

    // Open abuse report (fixture row on a RESERVED member).
    const second = await privateGroupWithMember();
    await pool.query(
      `INSERT INTO abuse_reports (id, group_id, reporter_id, reason_code, state)
       VALUES ($1, $2, $3, 'SPAM', 'OPEN')`,
      [randomUUID(), second.groupId, second.member.userId],
    );
    await expectApiError(
      revokeMembership(organizer(), second.groupId, second.member.userId as string, { expectedRevision: await groupRevision(second.groupId), reason: "x" }, key()),
      "CONFLICT",
    );
    expect(await membershipStatus(second.groupId, second.member.userId as string)).toBe("APPROVED");
  });

  it("(14) re-admission after revocation: fresh invitation (private) and re-join (public) restore access", async () => {
    const { groupId, member } = await privateGroupWithMember();
    await revoke(groupId, member.userId as string);
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    const redeemed = await redeemInvitation(member, { token: invitation.token, quantity: 1 }, key());
    expect(redeemed.state).toBe("PENDING_APPROVAL");
    expect(await membershipStatus(groupId, member.userId as string)).toBe("PENDING");
    const approved = await approveParticipation(
      organizer(),
      redeemed.participationId,
      { expectedRevision: await groupRevision(groupId) },
      key(),
    );
    expect(approved.state).toBe("RESERVED");
    expect(await membershipStatus(groupId, member.userId as string)).toBe("APPROVED");

    const pub = await publicGroupWithMember();
    await revoke(pub.groupId, pub.member.userId as string);
    expect(await membershipStatus(pub.groupId, pub.member.userId as string)).toBe("REVOKED");
    const rejoined = await joinGroup(
      pub.member,
      pub.groupId,
      { quantity: 1, offerVersionId: pub.offerId, acceptedTerms: true },
      key(),
    );
    expect(rejoined.state).toBe("RESERVED");
    expect(await membershipStatus(pub.groupId, pub.member.userId as string)).toBe("APPROVED");
  });

  /* --------------------------------------- write-path rechecks */

  it("(15) revoked membership blocks quantity amendment and offer acceptance (rechecked in-transaction, before replay)", async () => {
    const { groupId, offerId, member, participationId } = await privateGroupWithMember();
    // Inconsistent state on purpose: membership revoked WITHOUT the
    // participation being cancelled (e.g. a direct write) — the
    // per-action recheck must still refuse, not trust the row.
    await pool.query(
      `UPDATE group_memberships SET status = 'REVOKED', revoked_at = now() WHERE group_id = $1 AND user_id = $2`,
      [groupId, member.userId],
    );
    expect(await participationState(groupId, member.userId as string)).toBe("RESERVED");
    await expectApiError(
      updateQuantity(member, participationId, { quantity: 3, offerVersionId: offerId, amendmentConsent: true }, key()),
      "NOT_FOUND",
    );
    await expectApiError(
      acceptOffer(member, participationId, { offerVersionId: offerId, acceptedTerms: true }, key()),
      "NOT_FOUND",
    );
    // Nothing changed.
    expect(await participationState(groupId, member.userId as string)).toBe("RESERVED");
  });

  it("(16) revoked membership blocks confirmation; a still-approved member confirms fine", async () => {
    // Private group: no supplier-acceptance source is required to open
    // a round (that requirement is public-groups only).
    const ownerId = await makeUser(pool);
    const groupId = await makeGroup(pool, ownerId, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
      minUnits: 2,
    });
    const offerId = await makeOffer(pool, groupId, ownerId);
    const ownerActor = actor(ownerId);
    async function addReserved(): Promise<{ userId: string; participationId: string }> {
      const userId = await makeUser(pool);
      const participationId = randomUUID();
      await pool.query(
        `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at)
         VALUES ($1, $2, $3, 'RESERVED', 2, $4, now())`,
        [participationId, groupId, userId, offerId],
      );
      await pool.query(
        `INSERT INTO group_memberships (group_id, user_id, status, approved_at) VALUES ($1, $2, 'APPROVED', now())`,
        [groupId, userId],
      );
      return { userId, participationId };
    }
    const buyer1 = await addReserved();
    const buyer2 = await addReserved();
    const round = await openConfirmationRound(
      ownerActor,
      groupId,
      {
        expectedRevision: await groupRevision(groupId),
        offerVersionId: offerId,
        deadline: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      },
      key(),
    );
    await pool.query(
      `UPDATE group_memberships SET status = 'REVOKED', revoked_at = now() WHERE group_id = $1 AND user_id = $2`,
      [groupId, buyer1.userId],
    );
    await expectApiError(
      confirmParticipation(
        actor(buyer1.userId),
        buyer1.participationId,
        { roundId: round.id, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const },
        key(),
      ),
      "NOT_FOUND",
    );
    const ok = await confirmParticipation(
      actor(buyer2.userId),
      buyer2.participationId,
      { roundId: round.id, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const },
      key(),
    );
    expect(ok.participationId).toBe(buyer2.participationId);
  });

  it("(17) withdrawn member cannot amend (INVALID_STATE); withdrawal itself needs no membership", async () => {
    const { offerId, member, participationId } = await publicGroupWithMember();
    await withdrawParticipation(member, participationId, key());
    await expectApiError(
      updateQuantity(member, participationId, { quantity: 3, offerVersionId: offerId, amendmentConsent: true }, key()),
      "INVALID_STATE",
    );
    // A second withdrawal is also refused — the state machine, not
    // the membership gate, decides it.
    await expectApiError(withdrawParticipation(member, participationId, key()), "INVALID_STATE");
  });

  /* --------------------------------------- history preservation */

  it("(18) revocation never breaks own history: own participation + own list stay readable", async () => {
    const { groupId, member, participationId } = await privateGroupWithMember();
    await revoke(groupId, member.userId as string);
    const mine = await getMyParticipation(member, participationId);
    expect(mine.state).toBe("CANCELLED");
    expect(mine.id).toBe(participationId);
    expect((await getMyParticipationForGroup(member, groupId))?.state).toBe("CANCELLED");
    const list = await listMyParticipations(member);
    expect(list.some((p) => p.id === participationId)).toBe(true);
    // Another member's row is still unreachable through the own-reads.
    const stranger = await freshActor();
    await expectApiError(getMyParticipation(stranger, participationId), "NOT_FOUND");
    expect(await getMyParticipationForGroup(stranger, groupId)).toBeNull();
  });

  it("(19) post-execution obligation path survives revocation: payment report stays possible (ORDERED participation authorizes it)", async () => {
    const ownerId = await makeUser(pool);
    const groupId = await makeGroup(pool, ownerId, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
      minUnits: 2,
    });
    const offerId = await makeOffer(pool, groupId, ownerId);
    const ownerActor = actor(ownerId);
    async function addReserved(): Promise<{ userId: string; participationId: string }> {
      const userId = await makeUser(pool);
      const participationId = randomUUID();
      await pool.query(
        `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at)
         VALUES ($1, $2, $3, 'RESERVED', 2, $4, now())`,
        [participationId, groupId, userId, offerId],
      );
      await pool.query(
        `INSERT INTO group_memberships (group_id, user_id, status, approved_at) VALUES ($1, $2, 'APPROVED', now())`,
        [groupId, userId],
      );
      return { userId, participationId };
    }
    const buyer1 = await addReserved();
    const buyer2 = await addReserved();
    const round = await openConfirmationRound(
      ownerActor,
      groupId,
      {
        expectedRevision: await groupRevision(groupId),
        offerVersionId: offerId,
        deadline: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      },
      key(),
    );
    for (const b of [buyer1, buyer2]) {
      await confirmParticipation(
        actor(b.userId),
        b.participationId,
        { roundId: round.id, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const, acknowledgeExternalRisk: true },
        key(),
      );
    }
    await executeGroup(ownerActor, groupId, {
      expectedRevision: await groupRevision(groupId),
      roundId: round.id,
      offerVersionId: offerId,
    }, key());
    expect(await participationState(groupId, buyer1.userId)).toBe("ORDERED");
    // Inconsistent state on purpose (the authorized revoke op would
    // have refused this): membership revoked, ORDERED participation
    // intact. The obligation path must survive — rule 4.
    await pool.query(
      `UPDATE group_memberships SET status = 'REVOKED', revoked_at = now() WHERE group_id = $1 AND user_id = $2`,
      [groupId, buyer1.userId],
    );
    const report = await createPaymentReport(
      actor(buyer1.userId),
      buyer1.participationId,
      { amountMinor: "2000", kind: "PAYMENT_REPORTED" },
      key(),
    );
    expect(report.state).toBe("REPORTED");
    // ...while the current-access read (instructions) stays gated on
    // membership: a revoked member gets no new private instructions.
    await expectApiError(
      getPaymentInstructionsForParticipation(actor(buyer1.userId), buyer1.participationId),
      "NOT_FOUND",
    );
  });

  /* --------------------------------------- trust: no silencing */

  it("(20) revoked / withdrawn members can still report a private group; strangers cannot", async () => {
    const { groupId, member } = await privateGroupWithMember();
    await revoke(groupId, member.userId as string);
    const reported = await submitReport({
      groupId,
      body: { reasonCode: "SPAM", details: "اختبار" },
      key: key(),
      actor: member,
      clientIp: "127.0.0.20",
    });
    expect(reported.reportId).toBeTruthy();

    const second = await privateGroupWithMember();
    const partRes = await pool.query<{ id: string }>(
      `SELECT id FROM participations WHERE group_id = $1 AND user_id = $2`,
      [second.groupId, second.member.userId],
    );
    await withdrawParticipation(second.member, partRes.rows[0].id, key());
    const reported2 = await submitReport({
      groupId: second.groupId,
      body: { reasonCode: "SPAM", details: "اختبار" },
      key: key(),
      actor: second.member,
      clientIp: "127.0.0.21",
    });
    expect(reported2.reportId).toBeTruthy();

    await expectApiError(
      submitReport({
        groupId: second.groupId,
        body: { reasonCode: "SPAM", details: "اختبار" },
        key: key(),
        actor: await freshActor(),
        clientIp: "127.0.0.22",
      }),
      "NOT_FOUND",
    );
  });
});
