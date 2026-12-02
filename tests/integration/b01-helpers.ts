/**
 * Shared helpers for B01 integration tests (real PostgreSQL).
 *
 * The fixture actors from src/infra/auth/adapter.ts carry FIXED internal
 * UUIDs (00000000-0000-4000-8000-000000000001..5). seedFixtureUsers()
 * inserts those exact rows (same as scripts/seed-test-fixtures.ts) so
 * service calls made with fixture actors satisfy the users.id FKs.
 * Tests that need their own users/groups use makeUser/makeGroup/
 * makeOffer with random UUIDs, as in tests/integration/db.test.ts.
 *
 * Each test file still owns its own beforeAll migration (see
 * tests/integration/db.test.ts) and must call seedFixtureUsers() after
 * migrating when it uses fixture actors.
 */
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

export const FIXTURE_IDS = {
  organizer: "00000000-0000-4000-8000-000000000001",
  buyer: "00000000-0000-4000-8000-000000000002",
  admin: "00000000-0000-4000-8000-000000000003",
  buyer2: "00000000-0000-4000-8000-000000000004",
  organizer2: "00000000-0000-4000-8000-000000000005",
  suspendedBuyer: "00000000-0000-4000-8000-000000000008",
} as const;

export async function seedFixtureUsers(pool: Pool): Promise<void> {
  const rows: Array<[string, string, string]> = [
    [FIXTURE_IDS.organizer, "fixture-organizer", "منظّم تجريبي"],
    [FIXTURE_IDS.buyer, "fixture-buyer", "مشترٍ تجريبي"],
    [FIXTURE_IDS.admin, "fixture-admin", "مسؤول تجريبي"],
    [FIXTURE_IDS.buyer2, "fixture-buyer-2", "مشترٍ تجريبي ثانٍ"],
    [FIXTURE_IDS.organizer2, "fixture-organizer-2", "منظّم تجريبي ثانٍ"],
    [FIXTURE_IDS.suspendedBuyer, "fixture-suspended-buyer", "مشترٍ موقوف تجريبي"],
  ];
  for (const [id, subject, name] of rows) {
    await pool.query(
      `INSERT INTO users (id, issuer, auth_subject, display_name)
       VALUES ($1, 'dev-fixture', $2, $3)
       ON CONFLICT (issuer, auth_subject) DO NOTHING`,
      [id, subject, name],
    );
  }
}

export async function makeUser(pool: Pool): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO users (id, issuer, auth_subject, display_name) VALUES ($1, 'test', $2, 'test user')`,
    [id, `subject-${id}`],
  );
  return id;
}

export interface MakeGroupOptions {
  maxUnits?: number | null;
  minUnits?: number;
  lifecycle?: string;
  visibility?: string;
  paymentPolicy?: string;
  fulfillmentPolicy?: string;
  intent?: string;
  deadlineDays?: number;
}

export async function makeGroup(
  pool: Pool,
  ownerId: string,
  options: MakeGroupOptions = {},
): Promise<string> {
  const id = randomUUID();
  const {
    maxUnits = 10,
    minUnits = 1,
    lifecycle = "COLLECTING",
    visibility = "PUBLIC_LINK",
    paymentPolicy = "COD",
    fulfillmentPolicy = "SUPPLIER",
    intent = "KNOWN_OFFER",
    deadlineDays = 7,
  } = options;
  await pool.query(
    `INSERT INTO groups (id, owner_id, public_slug, intent, visibility, payment_policy, fulfillment_policy, product_kind, lifecycle, moderation, min_units, max_units, collection_deadline, revision)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'PHYSICAL', $8, 'ACTIVE', $9, $10, now() + ($11 || ' days')::interval, 0)`,
    [id, ownerId, `slug-${id}`, intent, visibility, paymentPolicy, fulfillmentPolicy, lifecycle, minUnits, maxUnits, String(deadlineDays)],
  );
  return id;
}

export async function makeOffer(
  pool: Pool,
  groupId: string,
  ownerId: string,
  versionNo = 1,
  unitPriceMinor = 1000,
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO offer_versions (id, group_id, version_no, title, unit_label, currency, pricing_kind, unit_price_minor, extra_per_unit_minor, extra_per_participant_minor, created_by)
     VALUES ($1, $2, $3, 'test offer', 'unit', 'EGP', 'FINAL', $4, 0, 0, $5)`,
    [id, groupId, versionNo, unitPriceMinor, ownerId],
  );
  // Point the group at this offer (the migration's circular FK allows it).
  await pool.query(
    `UPDATE groups SET current_offer_version_id = $1 WHERE id = $2`,
    [id, groupId],
  );
  return id;
}
