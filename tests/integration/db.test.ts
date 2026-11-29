/**
 * Integration tests against a REAL PostgreSQL database.
 *
 * Requires DATABASE_URL (and MIGRATION_DATABASE_URL, defaulting to
 * DATABASE_URL) pointing at an empty/test database. The suite applies
 * migrations itself (idempotent) and uses unique random ids per test, so
 * it is safe to run repeatedly against a disposable test DB.
 *
 * Skips gracefully with a visible message when DATABASE_URL is unset —
 * but CI MUST set it (see .github/workflows/ci.yml).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
const MIGRATION_URL = process.env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
const hasDb = Boolean(DATABASE_URL);

if (!hasDb) {
  console.warn("[integration] DATABASE_URL is not set — integration tests are SKIPPED (CI must set it).");
}

describe.runIf(hasDb)("database invariants (real PostgreSQL)", () => {
  let pool: Pool;

  beforeAll(async () => {
    // Apply migrations (idempotent) so the suite is self-sufficient.
    const client = new Client({ connectionString: MIGRATION_URL });
    await client.connect();
    try {
      const db = drizzle(client);
      await migrate(db, { migrationsFolder: "./drizzle" });
    } finally {
      await client.end();
    }
    pool = new Pool({ connectionString: DATABASE_URL, max: 5 });
  });

  async function makeUser(): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO users (id, issuer, auth_subject, display_name) VALUES ($1, 'test', $2, 'test user')`,
      [id, `subject-${id}`],
    );
    return id;
  }

  async function makeGroup(ownerId: string, maxUnits: number | null = 10): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO groups (id, owner_id, public_slug, intent, visibility, payment_policy, fulfillment_policy, product_kind, lifecycle, moderation, min_units, max_units, collection_deadline, revision)
       VALUES ($1, $2, $3, 'KNOWN_OFFER', 'PUBLIC_LINK', 'COD', 'SUPPLIER', 'PHYSICAL', 'COLLECTING', 'ACTIVE', 1, $4, now() + interval '7 days', 0)`,
      [id, ownerId, `slug-${id}`, maxUnits],
    );
    return id;
  }

  async function makeOffer(groupId: string, ownerId: string, versionNo = 1): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO offer_versions (id, group_id, version_no, title, unit_label, currency, pricing_kind, unit_price_minor, extra_per_unit_minor, extra_per_participant_minor, created_by)
       VALUES ($1, $2, $3, 'test offer', 'unit', 'EGP', 'FINAL', 1000, 0, 0, $4)`,
      [id, groupId, versionNo, ownerId],
    );
    return id;
  }

  it("rejects a cross-group FK: a participation in B cannot reference A's offer", async () => {
    const owner = await makeUser();
    const groupA = await makeGroup(owner);
    const groupB = await makeGroup(owner);
    const offerA = await makeOffer(groupA, owner);
    const buyer = await makeUser();
    await expect(
      pool.query(
        `INSERT INTO participations (group_id, user_id, state, quantity, accepted_offer_version_id)
         VALUES ($1, $2, 'RESERVED', 1, $3)`,
        [groupB, buyer, offerA],
      ),
    ).rejects.toThrow(/violates foreign key constraint/);
  });

  it("rejects a cross-group FK: a payment record in B cannot reference A's order", async () => {
    const owner = await makeUser();
    const groupA = await makeGroup(owner);
    const groupB = await makeGroup(owner);
    const offerA = await makeOffer(groupA, owner);
    const buyer = await makeUser();
    const participationId = randomUUID();
    await pool.query(
      `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id)
       VALUES ($1, $2, $3, 'RESERVED', 1, $4)`,
      [participationId, groupA, buyer, offerA],
    );
    const roundId = randomUUID();
    await pool.query(
      `INSERT INTO confirmation_rounds (id, group_id, offer_version_id, status, deadline, opened_by)
       VALUES ($1, $2, $3, 'OPEN', now() + interval '1 day', $4)`,
      [roundId, groupA, offerA, owner],
    );
    const orderA = randomUUID();
    await pool.query(
      `INSERT INTO fulfillment_orders (id, group_id, offer_version_id, round_id, executed_by, quantity_total, total_minor, currency, supplier_snapshot, terms_snapshot)
       VALUES ($1, $2, $3, $4, $5, 1, 1000, 'EGP', '{}', '{}')`,
      [orderA, groupA, offerA, roundId, owner],
    );
    // Cross-group: a record in group B referencing group A's order is rejected.
    await expect(
      pool.query(
        `INSERT INTO external_payment_records (group_id, participation_id, order_id, offer_version_id, amount_minor, kind, state, reported_by)
         VALUES ($1, $2, $3, $4, 1000, 'PAYMENT_REPORTED', 'REPORTED', $5)`,
        [groupB, participationId, orderA, offerA, owner],
      ),
    ).rejects.toThrow(/violates foreign key constraint/);
    // Same-group link is fine.
    await pool.query(
      `INSERT INTO external_payment_records (group_id, participation_id, order_id, offer_version_id, amount_minor, kind, state, reported_by)
       VALUES ($1, $2, $3, $4, 1000, 'PAYMENT_REPORTED', 'REPORTED', $5)`,
      [groupA, participationId, orderA, offerA, owner],
    );
  });

  it("enforces UNIQUE(group_id, user_id) on participations", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner);
    const buyer = await makeUser();
    await pool.query(
      `INSERT INTO participations (group_id, user_id, state, quantity) VALUES ($1, $2, 'RESERVED', 1)`,
      [group, buyer],
    );
    await expect(
      pool.query(
        `INSERT INTO participations (group_id, user_id, state, quantity) VALUES ($1, $2, 'RESERVED', 1)`,
        [group, buyer],
      ),
    ).rejects.toThrow(/duplicate key value/);
  });

  it("enforces UNIQUE(group_id, version_no) on offer versions (immutability anchor)", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner);
    await makeOffer(group, owner, 1);
    await expect(makeOffer(group, owner, 1)).rejects.toThrow(/duplicate key value/);
  });

  it("enforces the idempotency composite PK (actor, command, key)", async () => {
    const actor = randomUUID();
    await pool.query(
      `INSERT INTO idempotency_records (actor_id, command, key, request_hash, result_code, expires_at)
       VALUES ($1, 'join', 'k1', 'h1', '201', now() + interval '7 days')`,
      [actor],
    );
    await expect(
      pool.query(
        `INSERT INTO idempotency_records (actor_id, command, key, request_hash, result_code, expires_at)
         VALUES ($1, 'join', 'k1', 'h1', '201', now() + interval '7 days')`,
        [actor],
      ),
    ).rejects.toThrow(/duplicate key value/);
    // A different key for the same actor/command is fine.
    await pool.query(
      `INSERT INTO idempotency_records (actor_id, command, key, request_hash, result_code, expires_at)
       VALUES ($1, 'join', 'k2', 'h2', '201', now() + interval '7 days')`,
      [actor],
    );
  });

  it("private_payment_instructions has NO plaintext column", async () => {
    const res = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'private_payment_instructions'`,
    );
    const columns = res.rows.map((r) => r.column_name);
    expect(columns).toEqual(
      expect.arrayContaining(["nonce", "ciphertext", "tag", "fingerprint", "key_version", "group_id", "offer_version_id"]),
    );
    expect(columns.some((c) => /plain|instructions_text|recipient_plain|account_number/.test(c))).toBe(false);
  });

  it("enforces the groups.current_offer_version_id composite FK (migration-added)", async () => {
    const owner = await makeUser();
    const groupA = await makeGroup(owner);
    const groupB = await makeGroup(owner);
    const offerA = await makeOffer(groupA, owner);
    await expect(
      pool.query(`UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`, [offerA, groupB]),
    ).rejects.toThrow(/violates foreign key constraint/);
    // Same-group link is fine.
    await pool.query(`UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`, [offerA, groupA]);
  });

  it("allows at most one OPEN confirmation round per group", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner);
    const offer = await makeOffer(group, owner);
    await pool.query(
      `INSERT INTO confirmation_rounds (group_id, offer_version_id, status, deadline, opened_by)
       VALUES ($1, $2, 'OPEN', now() + interval '1 day', $3)`,
      [group, offer, owner],
    );
    await expect(
      pool.query(
        `INSERT INTO confirmation_rounds (group_id, offer_version_id, status, deadline, opened_by)
         VALUES ($1, $2, 'OPEN', now() + interval '1 day', $3)`,
        [group, offer, owner],
      ),
    ).rejects.toThrow(/duplicate key value/);
  });

  it("concurrent reservations on the last unit: exactly one succeeds", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner, 1); // capacity: 1 unit
    const buyerA = await makeUser();
    const buyerB = await makeUser();

    const reserve = async (buyer: string): Promise<"ok" | "full"> => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`SELECT id FROM groups WHERE id = $1 FOR UPDATE`, [group]);
        const { rows } = await client.query<{ total: string }>(
          `SELECT COALESCE(SUM(quantity), 0) AS total FROM participations
           WHERE group_id = $1 AND state IN ('RESERVED', 'CONFIRMED')`,
          [group],
        );
        if (Number(rows[0].total) + 1 > 1) {
          await client.query("ROLLBACK");
          return "full";
        }
        await client.query(
          `INSERT INTO participations (group_id, user_id, state, quantity) VALUES ($1, $2, 'RESERVED', 1)`,
          [group, buyer],
        );
        await client.query("COMMIT");
        return "ok";
      } catch {
        await client.query("ROLLBACK").catch(() => undefined);
        return "full";
      } finally {
        client.release();
      }
    };

    const results = await Promise.all([reserve(buyerA), reserve(buyerB)]);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "full")).toHaveLength(1);
    const count = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM participations WHERE group_id = $1 AND state = 'RESERVED'`,
      [group],
    );
    expect(Number(count.rows[0].n)).toBe(1);
  });

  it("rate-limit buckets: the 6th group-create in 24h is denied", async () => {
    const { checkRateLimit, RATE_LIMITS } = await import("@/infra/rate-limit");
    const scope = `test-${randomUUID()}`;
    for (let i = 0; i < 5; i++) {
      const r = await checkRateLimit(RATE_LIMITS.groupCreatePerAccount, scope);
      expect(r.allowed).toBe(true);
    }
    const sixth = await checkRateLimit(RATE_LIMITS.groupCreatePerAccount, scope);
    expect(sixth.allowed).toBe(false);
    expect(sixth.retryAfterMs).toBeGreaterThan(0);
  });
});
