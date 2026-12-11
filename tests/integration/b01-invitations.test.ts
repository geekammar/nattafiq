/**
 * B01 private-invitation repair tests (real PostgreSQL).
 *
 * Companion to tests/integration/b01-commerce.test.ts (which covers the
 * happy-path redeem + revoke). This file covers the invitation failure
 * modes the repair mission owns:
 *
 *  - valid token redeems to PENDING_APPROVAL and returns NO group data
 *    (only participationId/state — the public DTO leaks nothing);
 *  - malformed tokens fail the redeem schema (VALIDATION at the API
 *    boundary; the service itself never sees them);
 *  - unknown, expired and revoked tokens all collapse to the SAME
 *    neutral NOT_FOUND — the API deliberately does not distinguish
 *    them, so a caller cannot probe whether a token ever existed;
 *  - revoke blocks new redeems, is replay-safe, and is owner-only;
 *  - invitation rows store only a SHA-256 hash, never the raw token.
 *
 * Requires DATABASE_URL (and MIGRATION_DATABASE_URL, defaulting to
 * DATABASE_URL). Applies migrations in beforeAll and seeds the fixture
 * users. Skips gracefully when DATABASE_URL is unset — CI must set it.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { FIXTURE_IDS, makeGroup, makeOffer, makeUser, seedFixtureUsers } from "./b01-helpers";
import type { Actor } from "@/infra/auth/adapter";
import { closePool } from "@/infra/db/client";
import { redeemInvitationSchema } from "@/shared/contracts";
import {
  createInvitation,
  redeemInvitation,
  revokeInvitation,
} from "@/modules/groups/service";
import { approveParticipation } from "@/modules/participation/service";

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

const key = () => `key-${randomUUID()}`;

describe.runIf(hasDb)("B01 private invitations — failure modes (real PostgreSQL)", () => {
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

  /** A COLLECTING private group with a FINAL offer. */
  async function privateGroup(): Promise<string> {
    const groupId = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PRIVATE",
      paymentPolicy: "EXTERNAL_ORGANIZER",
      fulfillmentPolicy: "ORGANIZER",
      minUnits: 1,
    });
    await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    return groupId;
  }

  /** Expire an invitation directly in the DB (create rejects a past expiry). */
  async function expireInvitation(invitationId: string): Promise<void> {
    await pool.query(`UPDATE invitations SET expires_at = now() - interval '1 hour' WHERE id = $1`, [
      invitationId,
    ]);
  }

  it("valid token redeems to PENDING_APPROVAL and returns no group data", async () => {
    const groupId = await privateGroup();
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    expect(invitation.token).toHaveLength(43);
    // Only the SHA-256 hash is stored — never the raw token.
    const stored = await pool.query<{ token_hash: string }>(
      `SELECT token_hash FROM invitations WHERE id = $1`,
      [invitation.id],
    );
    expect(stored.rows[0].token_hash).toBe(
      createHash("sha256").update(invitation.token, "utf8").digest("hex"),
    );

    const redeemed = await redeemInvitation(await freshActor(), { token: invitation.token, quantity: 1 }, key());
    // The redeem result is a minimal shape: no group title, price,
    // organizer, or participant data leaks to the redeemer.
    expect(Object.keys(redeemed).sort()).toEqual(["participationId", "state"]);
    expect(redeemed.state).toBe("PENDING_APPROVAL");
  });

  it("malformed tokens fail the redeem schema (VALIDATION at the API boundary)", async () => {
    // A token typed/copied incompletely is shorter than 43 chars.
    expect(redeemInvitationSchema.safeParse({ token: "short", quantity: 1 }).success).toBe(false);
    expect(redeemInvitationSchema.safeParse({ token: "", quantity: 1 }).success).toBe(false);
    // Journey B regression: a token truncated to 32–42 chars used to
    // pass the old min(32) rule and collapse into NOT_FOUND. A real
    // issued token sliced to 40 chars must now fail the schema, so
    // the API answers VALIDATION ("copy the full link") instead.
    const issued = await createInvitation(
      organizer(),
      await privateGroup(),
      {},
      key(),
    );
    expect(issued.token).toHaveLength(43);
    for (const len of [32, 40, 42]) {
      expect(
        redeemInvitationSchema.safeParse({ token: issued.token.slice(0, len), quantity: 1 })
          .success,
      ).toBe(false);
    }
    // Over-long and wrong-alphabet tokens are malformed too.
    expect(
      redeemInvitationSchema.safeParse({ token: `${issued.token}x`, quantity: 1 }).success,
    ).toBe(false);
    expect(
      redeemInvitationSchema.safeParse({
        token: `${issued.token.slice(0, 42)}+`,
        quantity: 1,
      }).success,
    ).toBe(false);
    // A full-length token passes the schema — its validity is then
    // decided by the hash lookup (NOT_FOUND), never by the schema.
    expect(
      redeemInvitationSchema.safeParse({ token: "a".repeat(43), quantity: 1 }).success,
    ).toBe(true);
    expect(
      redeemInvitationSchema.safeParse({ token: "a".repeat(129), quantity: 1 }).success,
    ).toBe(false);
  });

  it("one invitation redeems for two independent accounts (multi-use, clipboard value)", async () => {
    const groupId = await privateGroup();
    const invitation = await createInvitation(organizer(), groupId, {}, key());
    expect(invitation.token).toHaveLength(43);
    // The value the organizer's copy button puts on the clipboard is
    // the full invite URL; the redeemer pastes it and the token is
    // the last path segment — the exact 43 chars, nothing truncated.
    const pastedUrl = `https://staging.example/invite/${invitation.token}`;
    const pastedToken = new URL(pastedUrl).pathname.split("/").pop();
    expect(pastedToken).toBe(invitation.token);

    // Two independent eligible accounts redeem the SAME token.
    const first = await freshActor();
    const second = await freshActor();
    const r1 = await redeemInvitation(first, { token: pastedToken!, quantity: 1 }, key());
    const r2 = await redeemInvitation(second, { token: pastedToken!, quantity: 2 }, key());
    expect(r1.state).toBe("PENDING_APPROVAL");
    expect(r2.state).toBe("PENDING_APPROVAL");
    expect(r2.participationId).not.toBe(r1.participationId);

    // The same account cannot redeem twice with a fresh key — it
    // already has a participation in this group.
    await expect(
      redeemInvitation(first, { token: pastedToken!, quantity: 1 }, key()),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // ...but replaying the same redeem (same account, same
    // idempotency key) returns the first result instead of failing.
    const third = await freshActor();
    const replayKey = key();
    const once = await redeemInvitation(third, { token: pastedToken!, quantity: 1 }, replayKey);
    const twice = await redeemInvitation(third, { token: pastedToken!, quantity: 1 }, replayKey);
    expect(twice.participationId).toBe(once.participationId);
    expect(twice.state).toBe("PENDING_APPROVAL");
  });

  it("unknown, expired and revoked tokens all return the same neutral NOT_FOUND", async () => {
    const groupId = await privateGroup();

    // Unknown: 43 chars, well-formed, never issued.
    const unknownToken = randomBytes(32).toString("base64url");
    await expect(
      redeemInvitation(await freshActor(), { token: unknownToken, quantity: 1 }, key()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Expired: issued, then expired.
    const expired = await createInvitation(organizer(), groupId, {}, key());
    await expireInvitation(expired.id);
    await expect(
      redeemInvitation(await freshActor(), { token: expired.token, quantity: 1 }, key()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Revoked: issued, then revoked by the owner.
    const revoked = await createInvitation(organizer(), groupId, {}, key());
    await revokeInvitation(organizer(), revoked.id, key());
    await expect(
      redeemInvitation(await freshActor(), { token: revoked.token, quantity: 1 }, key()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // And the revoked row is marked, not deleted (audit trail intact).
    const row = await pool.query<{ revoked_at: Date | null }>(
      `SELECT revoked_at FROM invitations WHERE id = $1`,
      [revoked.id],
    );
    expect(row.rows[0].revoked_at).not.toBeNull();
  });

  it("revoke is owner-only, replay-safe, and blocks only new redeems", async () => {
    const groupId = await privateGroup();
    const invitation = await createInvitation(organizer(), groupId, {}, key());

    // A non-owner cannot revoke — and gets NOT_FOUND, not FORBIDDEN:
    // requireOwner deliberately answers 404 so a stranger cannot probe
    // whether the group (or its invitation) exists at all.
    const stranger = await freshActor();
    await expect(revokeInvitation(stranger, invitation.id, key())).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    // Owner revokes twice (same key replay + fresh key): both succeed,
    // the second is a no-op — revocation is idempotent.
    await revokeInvitation(organizer(), invitation.id, key());
    await revokeInvitation(organizer(), invitation.id, key());
    await expect(
      redeemInvitation(await freshActor(), { token: invitation.token, quantity: 1 }, key()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Revoking an unknown invitation id is NOT_FOUND, not a silent pass.
    await expect(revokeInvitation(organizer(), randomUUID(), key())).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    // A membership approved BEFORE revocation is untouched by it: the
    // member keeps access; only new redeems are blocked.
    const invitation2 = await createInvitation(organizer(), groupId, {}, key());
    const member = await freshActor();
    const redeemed = await redeemInvitation(member, { token: invitation2.token, quantity: 1 }, key());
    const rev = await pool.query<{ revision: number }>(
      `SELECT revision FROM groups WHERE id = $1`,
      [groupId],
    );
    const approved = await approveParticipation(
      organizer(),
      redeemed.participationId,
      { expectedRevision: rev.rows[0].revision },
      key(),
    );
    expect(approved.state).toBe("RESERVED");
    await revokeInvitation(organizer(), invitation2.id, key());
    const after = await pool.query<{ state: string }>(
      `SELECT state FROM participations WHERE id = $1`,
      [redeemed.participationId],
    );
    expect(after.rows[0].state).toBe("RESERVED");
  });
});
