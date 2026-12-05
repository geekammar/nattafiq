/**
 * B02 closure §8 — frictionless-auth funnel events, integration tests
 * (real PostgreSQL).
 *
 * Covers recordFunnelEvent (C21) + the funnel counts in
 * getFounderSummary: each of the four client events records once,
 * replays within the same UTC day dedupe to a single row, unknown /
 * private / suspended groups are a neutral NOT_FOUND (no existence
 * leak), and the actor is stored pseudonymously — never the raw
 * internal user id. Reservation completion is intentionally NOT
 * covered here: it is the existing server-side `reservation_created`
 * event from the join transaction, covered by the commerce suites.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { createHash } from "node:crypto";
import { FIXTURE_IDS, makeGroup, makeUser, seedFixtureUsers } from "./b01-helpers";
import { ApiError } from "@/shared/errors";
import type { Actor } from "@/infra/auth/adapter";
import { closePool } from "@/infra/db/client";
import { getFounderSummary, recordFunnelEvent } from "@/modules/analytics/service";
import type { FunnelEventName } from "@/shared/contracts";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const MIGRATION_URL = process.env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
const hasDb = Boolean(DATABASE_URL);

if (!hasDb) {
  console.warn("[integration] DATABASE_URL is not set — b02c-funnel tests are SKIPPED (CI must set it).");
}

function buyerActor(): Actor {
  return {
    userId: FIXTURE_IDS.buyer,
    issuer: "dev-fixture",
    authSubject: "fixture-buyer",
    displayName: "مشترٍ تجريبي",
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
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe(code);
    return;
  }
  throw new Error(`expected ApiError ${code}, but the call succeeded`);
}

describe.runIf(hasDb)("b02c frictionless-auth funnel events (real PostgreSQL)", () => {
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
  });

  afterAll(async () => {
    await pool.end();
    await closePool();
  });

  async function countEvents(groupId: string, eventName: string): Promise<number> {
    const res = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM product_events WHERE group_id = $1 AND event_name = $2`,
      [groupId, eventName],
    );
    return Number(res.rows[0].n);
  }

  async function storedActor(groupId: string, eventName: string): Promise<string | null> {
    const res = await pool.query<{ pseudonymous_actor: string | null }>(
      `SELECT pseudonymous_actor FROM product_events WHERE group_id = $1 AND event_name = $2 ORDER BY occurred_at LIMIT 1`,
      [groupId, eventName],
    );
    return res.rows[0]?.pseudonymous_actor ?? null;
  }

  it("records each funnel event once for a public group, guest or signed-in", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    const events: FunnelEventName[] = ["group_viewed", "join_intent", "auth_started", "auth_completed"];
    for (const event of events) {
      await recordFunnelEvent(group, event, null);
      expect(await countEvents(group, event)).toBe(1);
    }
    // Signed-in actor: same group, different actor key — records too.
    await recordFunnelEvent(group, "group_viewed", buyerActor());
    expect(await countEvents(group, "group_viewed")).toBe(2);
  });

  it("dedupes replays: same event + group + actor + day stores one row", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    await recordFunnelEvent(group, "join_intent", null);
    await recordFunnelEvent(group, "join_intent", null);
    await recordFunnelEvent(group, "join_intent", buyerActor());
    await recordFunnelEvent(group, "join_intent", buyerActor());
    expect(await countEvents(group, "join_intent")).toBe(2);
  });

  it("stores the actor pseudonymously, never the raw user id", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    await recordFunnelEvent(group, "auth_completed", buyerActor());
    const stored = await storedActor(group, "auth_completed");
    expect(stored).toBe(createHash("sha256").update(FIXTURE_IDS.buyer, "utf8").digest("hex"));
    expect(stored).not.toContain(FIXTURE_IDS.buyer);
    // Guests store null.
    await recordFunnelEvent(group, "auth_started", null);
    expect(await storedActor(group, "auth_started")).toBeNull();
  });

  it("rejects unknown, private and suspended groups with neutral NOT_FOUND", async () => {
    const owner = await makeUser(pool);
    const privateGroup = await makeGroup(pool, owner, { visibility: "PRIVATE" });
    const suspendedGroup = await makeGroup(pool, owner);
    await pool.query(`UPDATE groups SET moderation = 'SUSPENDED' WHERE id = $1`, [suspendedGroup]);
    await expectApiError(recordFunnelEvent(randomUUID(), "group_viewed", null), "NOT_FOUND");
    await expectApiError(recordFunnelEvent(privateGroup, "group_viewed", null), "NOT_FOUND");
    await expectApiError(recordFunnelEvent(privateGroup, "group_viewed", buyerActor()), "NOT_FOUND");
    await expectApiError(recordFunnelEvent(suspendedGroup, "group_viewed", null), "NOT_FOUND");
    expect(await countEvents(privateGroup, "group_viewed")).toBe(0);
    expect(await countEvents(suspendedGroup, "group_viewed")).toBe(0);
  });

  it("rejects an unsupported event name", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    await expectApiError(
      // Deliberately outside the enum: reservation completion must
      // never arrive through the client endpoint.
      recordFunnelEvent(group, "reservation_completed" as FunnelEventName, null),
      "VALIDATION",
    );
  });

  it("founder summary funnel counts move by the exact deltas recorded", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    const before = await getFounderSummary();
    await recordFunnelEvent(group, "group_viewed", null);
    await recordFunnelEvent(group, "join_intent", null);
    await recordFunnelEvent(group, "auth_started", null);
    await recordFunnelEvent(group, "auth_completed", buyerActor());
    const after = await getFounderSummary();
    expect(after.funnelGroupViews - before.funnelGroupViews).toBe(1);
    expect(after.funnelJoinIntents - before.funnelJoinIntents).toBe(1);
    expect(after.funnelAuthStarted - before.funnelAuthStarted).toBe(1);
    expect(after.funnelAuthCompleted - before.funnelAuthCompleted).toBe(1);
    // No reservation was created here, so the server-side step is untouched.
    expect(after.funnelReservationsCompleted - before.funnelReservationsCompleted).toBe(0);
  });
});
