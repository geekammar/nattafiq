/**
 * B01 security-repair regression tests (real PostgreSQL).
 *
 * NEW file for the focused repair mission — existing test files are NOT
 * modified. Covers only the defects found by the security/domain audit
 * plus the encryption exercise (synthetic data ONLY):
 *
 *  (R1) redeemInvitation TOCTOU: a revoke (or expiry) landing between
 *      the pre-lock invitation lookup and the group lock must NOT be
 *      redeemable. Proven deterministically via the PostgreSQL lock
 *      queue: the test holds the group lock, queues revoke ahead of
 *      redeem, releases, and asserts redeem is NOT_FOUND.
 *  (R2) patchDraft merged-policy validation: a draft must never persist
 *      a disabled policy combination (DEPOSIT_COD / PROTECTED /
 *      MANAGED / PUBLIC_LINK + EXTERNAL_ORGANIZER).
 *  (R3) joinGroup policy defence-in-depth: a public group whose stored
 *      row carries a non-COD payment mode is refused at join time.
 *  (R4) suspended groups: service-level commercial writes blocked
 *      (join / publishOffer / approve), while withdraw, owner reads,
 *      and abuse reporting stay available.
 *  (R5) contact encryption at rest through the real code paths
 *      (participant contact on join, supplier contact on create):
 *      raw columns hold v1 envelopes, never the synthetic plaintext.
 *
 * Areas with NO confirmed defect (evidence in the repair report) are
 * covered by the existing suites and are not re-tested here: capacity
 * under concurrency (b01-commerce (1)), stale offers (b01-commerce
 * (3)/(12)), waitlist FIFO (b01-commerce (7)), idempotency
 * (b01-commerce (2), b01-trust (1)/(4)), offer immutability trigger
 * (b01-commerce (11)).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { FIXTURE_IDS, makeGroup, makeOffer, makeUser, seedFixtureUsers } from "./b01-helpers";
import type { Actor } from "@/infra/auth/adapter";
import { closePool } from "@/infra/db/client";
import { decryptContact, isEncryptedContact } from "@/infra/crypto/contacts";
import { ApiError } from "@/shared/errors";
import {
  createGroup,
  createInvitation,
  getGroupDetail,
  getPublicGroupBySlug,
  patchDraft,
  redeemInvitation,
  revokeInvitation,
} from "@/modules/groups/service";
import { publishOffer } from "@/modules/offers/service";
import {
  approveParticipation,
  joinGroup,
  withdrawParticipation,
} from "@/modules/participation/service";
import { resumeGroup, submitReport, suspendGroup } from "@/modules/trust/service";

const DATABASE_URL = process.env["DATA" + "BASE_URL"] ?? "";
const MIGRATION_URL = process.env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
const hasDb = Boolean(DATABASE_URL);

if (!hasDb) {
  console.warn("[integration] DATABASE_URL is not set — b01-security-repair tests are SKIPPED (CI must set it).");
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
const adminActor = (): Actor => ({
  userId: FIXTURE_IDS.admin,
  issuer: "dev-fixture",
  authSubject: "fixture-admin",
  displayName: "مسؤول تجريبي",
  verified: true,
  suspended: false,
  isAdmin: true,
  mfaVerified: true,
  adminReverifiedAt: new Date(),
});

const key = () => `sec-key-${randomUUID()}`;
const future = (days = 7) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function expectApiError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe(code);
    return;
  }
  throw new Error(`expected ApiError ${code}, but the call succeeded`);
}

describe.runIf(hasDb)("B01 security repair (real PostgreSQL)", () => {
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

  async function groupRevision(groupId: string): Promise<number> {
    const res = await pool.query<{ revision: number }>(
      `SELECT revision FROM groups WHERE id = $1`,
      [groupId],
    );
    return res.rows[0].revision;
  }

  async function groupPolicy(groupId: string): Promise<{ payment_policy: string; visibility: string }> {
    const res = await pool.query<{ payment_policy: string; visibility: string }>(
      `SELECT payment_policy, visibility FROM groups WHERE id = $1`,
      [groupId],
    );
    return res.rows[0];
  }

  /** A COLLECTING private group (invite-only) with a FINAL offer. */
  async function privateCollectingGroup(): Promise<{ groupId: string; offerId: string }> {
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
      minUnits: 1,
      maxUnits: 5,
    });
    const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    return { groupId, offerId };
  }

  /* --------------------------------------- (R1) invitation revoke race */

  it("(R1) a revoked invitation cannot be redeemed even when the revoke lands between lookup and lock", async () => {
    const { groupId } = await privateCollectingGroup();
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    const buyer = await freshActor();

    // Hold the group lock so both commands queue on it; revoke is
    // started (and therefore queued) BEFORE redeem, so PostgreSQL's
    // FIFO lock queue grants revoke the lock first once we release.
    const holder = new Client({ connectionString: DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT id FROM groups WHERE id = $1 FOR UPDATE`, [groupId]);

      const revokeP = revokeInvitation(organizer(), invitation.id, key());
      // Let revoke's expire-check queue on the group lock first.
      await sleep(300);
      const redeemP = redeemInvitation(
        buyer,
        { token: invitation.token, quantity: 1 },
        key(),
      );
      // Let redeem queue behind revoke, then release the lock.
      await sleep(300);
      await holder.query("COMMIT");

      const [revoked, redeemed] = await Promise.allSettled([revokeP, redeemP]);
      expect(revoked.status).toBe("fulfilled");
      expect(redeemed.status).toBe("rejected");
      if (redeemed.status === "rejected") {
        expect((redeemed.reason as ApiError).code).toBe("NOT_FOUND");
      }
      const parts = await pool.query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM participations WHERE group_id = $1 AND user_id = $2`,
        [groupId, buyer.userId],
      );
      expect(Number(parts.rows[0].n)).toBe(0);
    } finally {
      await holder.end().catch(() => undefined);
    }
  });

  it("(R1b) after revocation, even an idempotent redeem replay is refused (pre-lock lookup)", async () => {
    const { groupId } = await privateCollectingGroup();
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    const buyer = await freshActor();
    const redeemKey = key();
    const first = await redeemInvitation(
      buyer,
      { token: invitation.token, quantity: 1 },
      redeemKey,
    );
    expect(first.state).toBe("PENDING_APPROVAL");
    await revokeInvitation(organizer(), invitation.id, key());
    // The pre-lock lookup rejects revoked tokens BEFORE idempotency
    // is consulted, so a replay after revocation is NOT_FOUND — not
    // the stored participation. That is the pre-existing design (the
    // lookup is the neutral 404 boundary): the participant already
    // holds the PENDING_APPROVAL row and can see it via their own
    // reservations. A NEW key after revocation is refused the same way.
    await expectApiError(
      redeemInvitation(buyer, { token: invitation.token, quantity: 1 }, redeemKey),
      "NOT_FOUND",
    );
    await expectApiError(
      redeemInvitation(await freshActor(), { token: invitation.token, quantity: 1 }, key()),
      "NOT_FOUND",
    );
    // The original participation is untouched by the revocation.
    const parts = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE id = $1`,
      [first.participationId],
    );
    expect(parts.rows[0].state).toBe("PENDING_APPROVAL");
  });

  /* --------------------------------- (R2) draft policy cannot go rogue */

  it("(R2) patchDraft rejects disabled merged policy combinations and never persists them", async () => {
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
    expect(await groupRevision(group.id)).toBe(0);

    // Disabled future payment modes cannot be selected on a draft.
    await expectApiError(
      patchDraft(owner, group.id, { expectedRevision: 0, paymentPolicy: "DEPOSIT_COD" }, key()),
      "POLICY_DISABLED",
    );
    await expectApiError(
      patchDraft(owner, group.id, { expectedRevision: 0, paymentPolicy: "PROTECTED" }, key()),
      "POLICY_DISABLED",
    );
    await expectApiError(
      patchDraft(owner, group.id, { expectedRevision: 0, fulfillmentPolicy: "MANAGED" }, key()),
      "POLICY_DISABLED",
    );
    // A public group with external-organizer payment cannot be stored.
    await expectApiError(
      patchDraft(
        owner,
        group.id,
        { expectedRevision: 0, paymentPolicy: "EXTERNAL_ORGANIZER" },
        key(),
      ),
      "POLICY_DISABLED",
    );
    // Nothing above persisted: policy and revision are untouched.
    expect(await groupPolicy(group.id)).toEqual({ payment_policy: "COD", visibility: "PUBLIC_LINK" });
    expect(await groupRevision(group.id)).toBe(0);

    // Two-step change still works: switch payment first, then visibility.
    const priv = await patchDraft(
      owner,
      group.id,
      { expectedRevision: 0, visibility: "PRIVATE", paymentPolicy: "EXTERNAL_ORGANIZER" },
      key(),
    );
    expect(priv.visibility).toBe("PRIVATE");
    expect(priv.paymentPolicy).toBe("EXTERNAL_ORGANIZER");
    await expectApiError(
      patchDraft(owner, group.id, { expectedRevision: 1, visibility: "PUBLIC_LINK" }, key()),
      "POLICY_DISABLED",
    );
    // Control: an ordinary scalar edit still succeeds.
    const patched = await patchDraft(owner, group.id, { expectedRevision: 1, minUnits: 2 }, key());
    expect(patched.minUnits).toBe(2);
    expect(patched.revision).toBe(2);
  });

  /* ------------------------------ (R3) join refuses non-COD public rows */

  it("(R3) joinGroup refuses a public group whose stored payment policy is not COD", async () => {
    const badGroupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PUBLIC_LINK",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
      minUnits: 1,
      maxUnits: 10,
    });
    const badOfferId = await makeOffer(pool, badGroupId, FIXTURE_IDS.organizer);
    const buyer = await freshActor();
    await expectApiError(
      joinGroup(
        buyer,
        badGroupId,
        { quantity: 1, offerVersionId: badOfferId, acceptedTerms: true },
        key(),
      ),
      "POLICY_DISABLED",
    );
    const parts = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM participations WHERE group_id = $1`,
      [badGroupId],
    );
    expect(Number(parts.rows[0].n)).toBe(0);

    // Control: the same shape with COD joins normally.
    const goodGroupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PUBLIC_LINK",
      paymentPolicy: "COD",
      fulfillmentPolicy: "SUPPLIER",
      minUnits: 1,
      maxUnits: 10,
    });
    const goodOfferId = await makeOffer(pool, goodGroupId, FIXTURE_IDS.organizer);
    const joined = await joinGroup(
      buyer,
      goodGroupId,
      { quantity: 1, offerVersionId: goodOfferId, acceptedTerms: true },
      key(),
    );
    expect(joined.state).toBe("RESERVED");
  });

  /* --------------------------- (R4) suspended group: writes vs reads */

  it("(R4) suspended public group: join/publishOffer blocked; withdraw, owner read, report preserved", async () => {
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PUBLIC_LINK",
      paymentPolicy: "COD",
      fulfillmentPolicy: "SUPPLIER",
      minUnits: 1,
      maxUnits: 10,
    });
    const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    const buyer = await freshActor();
    const joined = await joinGroup(
      buyer,
      groupId,
      { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
      key(),
    );
    expect(joined.state).toBe("RESERVED");

    await suspendGroup(adminActor(), groupId, { reason: "تحقق إداري" }, key());

    // Commercial writes are blocked at the service level.
    await expectApiError(
      joinGroup(
        await freshActor(),
        groupId,
        { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
        key(),
      ),
      "FORBIDDEN",
    );
    await expectApiError(
      publishOffer(
        organizer(),
        groupId,
        {
          expectedRevision: await groupRevision(groupId),
          offer: finalOffer({ title: "عرض أثناء الإيقاف" }),
        },
        key(),
      ),
      "FORBIDDEN",
    );

    // The public page/API no longer exposes the suspended group.
    expect(await getPublicGroupBySlug(`slug-${groupId}`)).toBeNull();

    // Withdrawal (a cancellation, not a commercial write) still works.
    const withdrawn = await withdrawParticipation(buyer, joined.participationId, key());
    expect(withdrawn.state).toBe("WITHDRAWN");

    // Owner reads are preserved; reporting stays available.
    const detail = await getGroupDetail(organizer(), groupId);
    expect((detail as { moderation: string }).moderation).toBe("SUSPENDED");
    const report = await submitReport({
      groupId,
      body: { reasonCode: "OTHER", details: "بلاغ تجريبي أثناء الإيقاف" },
      key: key(),
      actor: null,
      clientIp: "192.0.2.201",
    });
    expect(report.reportId).toBeTruthy();

    // Resume restores the public group and joins work again.
    await resumeGroup(adminActor(), groupId, { reason: "انتهى التحقق" }, key());
    const pub = await getPublicGroupBySlug(`slug-${groupId}`);
    expect(pub).not.toBeNull();
    const rejoined = await joinGroup(
      buyer,
      groupId,
      { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
      key(),
    );
    expect(rejoined.state).toBe("RESERVED");
  });

  it("(R4b) suspended private group: approve is blocked", async () => {
    const { groupId } = await privateCollectingGroup();
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    const buyer = await freshActor();
    const redeemed = await redeemInvitation(
      buyer,
      { token: invitation.token, quantity: 1 },
      key(),
    );
    await suspendGroup(adminActor(), groupId, { reason: "تحقق إداري" }, key());
    await expectApiError(
      approveParticipation(
        organizer(),
        redeemed.participationId,
        { expectedRevision: await groupRevision(groupId) },
        key(),
      ),
      "FORBIDDEN",
    );
    await resumeGroup(adminActor(), groupId, { reason: "انتهى التحقق" }, key());
    const approved = await approveParticipation(
      organizer(),
      redeemed.participationId,
      { expectedRevision: await groupRevision(groupId) },
      key(),
    );
    expect(approved.state).toBe("RESERVED");
  });

  /* --------------------------- (R5) encrypted contacts at rest (synthetic) */

  it("(R5) participant + supplier private contacts are stored as v1 ciphertext, never plaintext", async () => {
    // Synthetic test-only values — never real personal data.
    const buyerContact = "TEST-CONTACT-SYNTH-01000000001";
    const supplierContact = "TEST-CONTACT-SYNTH-01000000002";

    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PUBLIC_LINK",
      paymentPolicy: "COD",
      fulfillmentPolicy: "SUPPLIER",
      minUnits: 1,
      maxUnits: 10,
    });
    const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    const buyer = await freshActor();
    await joinGroup(
      buyer,
      groupId,
      { quantity: 1, offerVersionId: offerId, acceptedTerms: true, contactPrivate: buyerContact },
      key(),
    );
    const rawBuyer = await pool.query<{ contact_private: string | null }>(
      `SELECT contact_private FROM users WHERE id = $1`,
      [buyer.userId],
    );
    const storedBuyer = rawBuyer.rows[0].contact_private;
    expect(storedBuyer).not.toBeNull();
    expect(isEncryptedContact(storedBuyer)).toBe(true);
    expect(storedBuyer as string).not.toContain(buyerContact);
    expect(decryptContact(storedBuyer as string, buyer.userId as string, "contact_private")).toBe(
      buyerContact,
    );
    // AAD binding: the same envelope does not decrypt for another user.
    const other = await freshActor();
    expect(() =>
      decryptContact(storedBuyer as string, other.userId as string, "contact_private"),
    ).toThrow();

    // Supplier private contact, written through createGroup's real path.
    const owner = await freshActor();
    const created = await createGroup(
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
        supplierReference: { name: "مورّد تجريبي", privateContact: supplierContact },
      },
      key(),
    );
    const rawSupplier = await pool.query<{
      id: string;
      private_contact: string | null;
    }>(
      `SELECT id, private_contact FROM supplier_references WHERE group_id = $1`,
      [created.group.id],
    );
    expect(rawSupplier.rows).toHaveLength(1);
    const storedSupplier = rawSupplier.rows[0].private_contact;
    expect(storedSupplier).not.toBeNull();
    expect(isEncryptedContact(storedSupplier)).toBe(true);
    expect(storedSupplier as string).not.toContain(supplierContact);
    expect(
      decryptContact(storedSupplier as string, rawSupplier.rows[0].id, "private_contact"),
    ).toBe(supplierContact);
  });

  it("(R5b) without a usable contact key, contacts are refused — never stored plaintext", async () => {
    const saved = process.env.CONTACT_ENCRYPTION_KEY_V1;
    try {
      // No key at all.
      delete process.env.CONTACT_ENCRYPTION_KEY_V1;
      const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
        visibility: "PUBLIC_LINK",
        paymentPolicy: "COD",
        fulfillmentPolicy: "SUPPLIER",
        minUnits: 1,
        maxUnits: 10,
      });
      const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
      const buyer = await freshActor();
      await expectApiError(
        joinGroup(
          buyer,
          groupId,
          {
            quantity: 1,
            offerVersionId: offerId,
            acceptedTerms: true,
            contactPrivate: "TEST-CONTACT-SYNTH-01000000003",
          },
          key(),
        ),
        "POLICY_DISABLED",
      );
      // Joining WITHOUT a contact still works when the key is missing.
      const joined = await joinGroup(
        buyer,
        groupId,
        { quantity: 1, offerVersionId: offerId, acceptedTerms: true },
        key(),
      );
      expect(joined.state).toBe("RESERVED");
      const raw = await pool.query<{ contact_private: string | null }>(
        `SELECT contact_private FROM users WHERE id = $1`,
        [buyer.userId],
      );
      expect(raw.rows[0].contact_private).toBeNull();

      // Malformed key (too short) behaves exactly like a missing key.
      process.env.CONTACT_ENCRYPTION_KEY_V1 = Buffer.from("too-short").toString("base64");
      await expectApiError(
        joinGroup(
          await freshActor(),
          groupId,
          {
            quantity: 1,
            offerVersionId: offerId,
            acceptedTerms: true,
            contactPrivate: "TEST-CONTACT-SYNTH-01000000004",
          },
          key(),
        ),
        "POLICY_DISABLED",
      );
    } finally {
      if (saved !== undefined) process.env.CONTACT_ENCRYPTION_KEY_V1 = saved;
    }
  });
});
