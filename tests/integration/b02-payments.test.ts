/**
 * B02 workstream B integration tests (real PostgreSQL).
 *
 * Requires DATABASE_URL (and MIGRATION_DATABASE_URL, defaulting to
 * DATABASE_URL). Applies migrations in beforeAll and seeds the fixture
 * users. Skips gracefully when DATABASE_URL is unset — CI must set it.
 *
 * Covers, with synthetic data only: encryption round-trip of the
 * payment-instructions payload + fail-closed when the key/flag is
 * missing, key-version binding to the offer version, the full
 * payment-report lifecycle (report → acknowledge → dispute → resolve),
 * the fulfillment lifecycle (start → report-delivery → receive,
 * issue → resolve, COMPLETED / CLOSED_WITH_ISSUES derivation),
 * concurrency (two participants receiving the same item, double
 * acknowledge idempotency), the NEVER-confirm-on-behalf rule
 * (organizer/admin receive attempts rejected), and suspension
 * behaviour (receipt + reporting preserved, organizer writes blocked).
 *
 * NOTE: confirmation/execution are workstream A's endpoints, which do
 * not exist in this worktree yet. The ORDERED state (fulfillment order
 * + items) is therefore seeded directly in SQL here — test setup only,
 * never production code. The e2e spec does the same for its setup.
 *
 * Run with inline env (export-then-run left the suite seeing an unset
 * URL in one environment):
 *   DATABASE_URL=... MIGRATION_DATABASE_URL=... pnpm test:db
 */
import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { FIXTURE_IDS, makeGroup, makeOffer, seedFixtureUsers } from "./b01-helpers";
import type { Actor } from "@/infra/auth/adapter";
import { ApiError } from "@/shared/errors";
import { closePool } from "@/infra/db/client";
import {
  acknowledgePaymentReport,
  createPaymentReport,
  disputePaymentReport,
  getPaymentInstructionsForParticipation,
  resolvePaymentReport,
  setPaymentInstructions,
} from "@/modules/payment/service";
import {
  receiveItem,
  reportDelivery,
  reportIssue,
  resolveIssue,
  startFulfillment,
} from "@/modules/fulfillment/service";
import { isExternalPaymentEnabled } from "@/infra/crypto/payment-instructions";

const DATABASE_URL = process.env.DATABASE_URL;
const MIGRATION_URL = process.env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
const hasDb = Boolean(DATABASE_URL);

if (!hasDb) {
  console.warn("[integration] DATABASE_URL is not set — integration tests are SKIPPED (CI must set it).");
}

function actor(userId: string, subject: string, displayName: string, isAdmin = false): Actor {
  return {
    userId,
    issuer: "dev-fixture",
    authSubject: subject,
    displayName,
    verified: true,
    suspended: false,
    isAdmin,
    mfaVerified: false,
    adminReverifiedAt: null,
  };
}
const organizer = () => actor(FIXTURE_IDS.organizer, "fixture-organizer", "منظّم تجريبي");
const organizer2 = () => actor(FIXTURE_IDS.organizer2, "fixture-organizer-2", "منظّم تجريبي ثانٍ");
const buyer = () => actor(FIXTURE_IDS.buyer, "fixture-buyer", "مشترٍ تجريبي");
const buyer2 = () => actor(FIXTURE_IDS.buyer2, "fixture-buyer-2", "مشترٍ تجريبي ثانٍ");
const admin = () => actor(FIXTURE_IDS.admin, "fixture-admin", "مسؤول تجريبي", true);

const key = () => `key-${randomUUID()}`;

async function groupRevision(pool: Pool, groupId: string): Promise<number> {
  const res = await pool.query<{ revision: number }>(
    `SELECT revision FROM groups WHERE id = $1`,
    [groupId],
  );
  return res.rows[0].revision;
}

async function makePrivateGroup(pool: Pool, ownerId: string): Promise<string> {
  return makeGroup(pool, ownerId, {
    visibility: "PRIVATE",
    paymentPolicy: "EXTERNAL_ORGANIZER",
    fulfillmentPolicy: "ORGANIZER",
    lifecycle: "COLLECTING",
    minUnits: 1,
    maxUnits: 10,
  });
}

async function makeParticipation(
  pool: Pool,
  groupId: string,
  userId: string,
  state: string,
  offerVersionId: string | null,
  quantity = 1,
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO participations (id, group_id, user_id, state, quantity, accepted_offer_version_id, accepted_at)
     VALUES ($1, $2, $3, $4, $5, $6, now())`,
    [id, groupId, userId, state, quantity, offerVersionId],
  );
  await pool.query(
    `INSERT INTO group_memberships (group_id, user_id, status, approved_at)
     VALUES ($1, $2, 'APPROVED', now())
     ON CONFLICT (group_id, user_id) DO UPDATE SET status = 'APPROVED', approved_at = now()`,
    [groupId, userId],
  );
  return id;
}

interface OrderedSeed {
  groupId: string;
  offerId: string;
  orderId: string;
  partId: string;
  partId2: string;
  itemId: string;
  itemId2: string;
}

/** Seed an ORDERED private-external group with two ORDERED buyers and
 *  one fulfillment item each. Execution itself is workstream A; this
 *  is test setup only. */
async function seedOrderedGroup(pool: Pool, ownerId: string): Promise<OrderedSeed> {
  const groupId = await makePrivateGroup(pool, ownerId);
  await pool.query(`UPDATE groups SET lifecycle = 'ORDERED' WHERE id = $1`, [groupId]);
  const offerId = await makeOffer(pool, groupId, ownerId, 1, 15000);
  const roundId = randomUUID();
  await pool.query(
    `INSERT INTO confirmation_rounds (id, group_id, offer_version_id, status, deadline, opened_by, closed_at)
     VALUES ($1, $2, $3, 'EXECUTED', now() + interval '1 day', $4, now())`,
    [roundId, groupId, offerId, ownerId],
  );
  const orderId = randomUUID();
  await pool.query(
    `INSERT INTO fulfillment_orders
       (id, group_id, offer_version_id, round_id, executed_by, external_reference,
        quantity_total, total_minor, currency, supplier_snapshot, terms_snapshot, executed_at)
     VALUES ($1, $2, $3, $4, $5, 'EXT-1', 2, 30000, 'EGP', '{}'::jsonb, '{}'::jsonb, now())`,
    [orderId, groupId, offerId, roundId, ownerId],
  );
  const partId = await makeParticipation(pool, groupId, FIXTURE_IDS.buyer, "ORDERED", offerId, 1);
  const partId2 = await makeParticipation(pool, groupId, FIXTURE_IDS.buyer2, "ORDERED", offerId, 1);
  const itemId = randomUUID();
  const itemId2 = randomUUID();
  for (const [item, part] of [
    [itemId, partId],
    [itemId2, partId2],
  ] as const) {
    await pool.query(
      `INSERT INTO fulfillment_items (id, group_id, order_id, participation_id, quantity, total_minor, state)
       VALUES ($1, $2, $3, $4, 1, 15000, 'PENDING')`,
      [item, groupId, orderId, part],
    );
  }
  return { groupId, offerId, orderId, partId, partId2, itemId, itemId2 };
}

async function setInstructions(
  pool: Pool,
  groupId: string,
  actorObj: Actor = organizer(),
) {
  const revision = await groupRevision(pool, groupId);
  return setPaymentInstructions(
    actorObj,
    groupId,
    {
      expectedRevision: revision,
      method: "BANK_TRANSFER",
      recipient: "أحمد محمد — بنك تجريبي",
      instructions: "حساب: 123456789 — اكتب اسمك في ملاحظة التحويل",
    },
    key(),
  );
}

async function expectApiError(
  fn: () => Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe(code);
    return;
  }
  throw new Error(`expected ApiError ${code}, but the call succeeded`);
}

describe.runIf(hasDb)("B02 workstream B — payments + fulfillment (real PostgreSQL)", () => {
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
    // Test-only key (synthetic, generated per run, never committed).
    process.env.PAYMENT_INSTRUCTIONS_KEY_V1 = randomBytes(32).toString("base64");
    process.env.FEATURE_PRIVATE_EXTERNAL_PAYMENT = "true";
  });

  afterAll(async () => {
    await pool.end();
    await closePool();
  });

  /* --------------------------------------- payment instructions */

  it("sets instructions encrypted: no plaintext in the DB, meta only for the organizer", async () => {
    const groupId = await makePrivateGroup(pool, FIXTURE_IDS.organizer);
    const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    const meta = await setInstructions(pool, groupId);
    expect(meta.groupId).toBe(groupId);
    expect(meta.offerVersionId).toBe(offerId);
    expect(meta.method).toBe("BANK_TRANSFER");
    expect(meta.keyVersion).toBe(1);
    expect(meta.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const row = await pool.query<{ ciphertext: string; nonce: string; tag: string }>(
      `SELECT ciphertext, nonce, tag FROM private_payment_instructions WHERE group_id = $1`,
      [groupId],
    );
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0].ciphertext).not.toContain("أحمد");
    expect(row.rows[0].ciphertext).not.toContain("123456789");
    expect(row.rows[0].ciphertext).not.toContain("حساب");
  });

  it("fail-closed: no key (or flag off) disables instructions — never plaintext", async () => {
    const groupId = await makePrivateGroup(pool, FIXTURE_IDS.organizer);
    await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    const savedKey = process.env.PAYMENT_INSTRUCTIONS_KEY_V1;
    const savedFlag = process.env.FEATURE_PRIVATE_EXTERNAL_PAYMENT;
    try {
      delete process.env.PAYMENT_INSTRUCTIONS_KEY_V1;
      expect(isExternalPaymentEnabled()).toBe(false);
      await expectApiError(() => setInstructions(pool, groupId), "POLICY_DISABLED");
      process.env.PAYMENT_INSTRUCTIONS_KEY_V1 = savedKey as string;
      process.env.FEATURE_PRIVATE_EXTERNAL_PAYMENT = "false";
      expect(isExternalPaymentEnabled()).toBe(false);
      await expectApiError(() => setInstructions(pool, groupId), "POLICY_DISABLED");
    } finally {
      process.env.PAYMENT_INSTRUCTIONS_KEY_V1 = savedKey;
      process.env.FEATURE_PRIVATE_EXTERNAL_PAYMENT = savedFlag;
    }
    const rows = await pool.query(
      `SELECT id FROM private_payment_instructions WHERE group_id = $1`,
      [groupId],
    );
    expect(rows.rows).toHaveLength(0);
  });

  it("a second PUT for the same offer version is rejected — a change needs a new offer version", async () => {
    const groupId = await makePrivateGroup(pool, FIXTURE_IDS.organizer);
    await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    await setInstructions(pool, groupId);
    await expectApiError(() => setInstructions(pool, groupId), "CONFLICT");
  });

  it("instructions: wrong revision, non-owner, public COD group, and post-confirmation are all rejected", async () => {
    const groupId = await makePrivateGroup(pool, FIXTURE_IDS.organizer);
    await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    await expectApiError(
      () =>
        setPaymentInstructions(
          organizer(),
          groupId,
          { expectedRevision: 99, method: "BANK_TRANSFER", recipient: "r", instructions: "i" },
          key(),
        ),
      "CONFLICT",
    );
    await expectApiError(
      () =>
        setPaymentInstructions(
          organizer2(),
          groupId,
          { expectedRevision: 0, method: "BANK_TRANSFER", recipient: "r", instructions: "i" },
          key(),
        ),
      "NOT_FOUND",
    );
    const publicGroup = await makeGroup(pool, FIXTURE_IDS.organizer, {
      visibility: "PUBLIC_LINK",
      paymentPolicy: "COD",
      fulfillmentPolicy: "SUPPLIER",
    });
    await makeOffer(pool, publicGroup, FIXTURE_IDS.organizer);
    await expectApiError(
      () =>
        setPaymentInstructions(
          organizer(),
          publicGroup,
          { expectedRevision: 0, method: "BANK_TRANSFER", recipient: "r", instructions: "i" },
          key(),
        ),
      "POLICY_DISABLED",
    );
    const confirming = await makePrivateGroup(pool, FIXTURE_IDS.organizer);
    await makeOffer(pool, confirming, FIXTURE_IDS.organizer);
    await pool.query(`UPDATE groups SET lifecycle = 'CONFIRMING' WHERE id = $1`, [confirming]);
    await expectApiError(() => setInstructions(pool, confirming), "INVALID_STATE");
  });

  it("decrypted instructions: only ORDERED selected members, after execution, with the disclosure", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    // Instructions must be set before confirmation — set them on a
    // fresh COLLECTING group, then move it to the seeded ORDERED shape.
    const g2 = await makePrivateGroup(pool, FIXTURE_IDS.organizer);
    const offer2 = await makeOffer(pool, g2, FIXTURE_IDS.organizer);
    await setInstructions(pool, g2);
    await pool.query(`UPDATE groups SET lifecycle = 'ORDERED' WHERE id = $1`, [g2]);
    const part2 = await makeParticipation(pool, g2, FIXTURE_IDS.buyer, "ORDERED", offer2, 1);
    const roundId = randomUUID();
    await pool.query(
      `INSERT INTO confirmation_rounds (id, group_id, offer_version_id, status, deadline, opened_by, closed_at)
       VALUES ($1, $2, $3, 'EXECUTED', now() + interval '1 day', $4, now())`,
      [roundId, g2, offer2, FIXTURE_IDS.organizer],
    );
    await pool.query(
      `INSERT INTO fulfillment_orders
         (id, group_id, offer_version_id, round_id, executed_by, quantity_total, total_minor, currency, supplier_snapshot, terms_snapshot, executed_at)
       VALUES ($1, $2, $3, $4, $5, 1, 15000, 'EGP', '{}'::jsonb, '{}'::jsonb, now())`,
      [randomUUID(), g2, offer2, roundId, FIXTURE_IDS.organizer],
    );
    const dto = await getPaymentInstructionsForParticipation(buyer(), part2);
    expect(dto.method).toBe("BANK_TRANSFER");
    expect(dto.recipient).toBe("أحمد محمد — بنك تجريبي");
    expect(dto.instructions).toContain("123456789");
    expect(dto.disclosure).toContain("غير محميّ");
    expect(dto.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    // Another participant cannot read this buyer's instructions.
    await expectApiError(
      () => getPaymentInstructionsForParticipation(buyer2(), part2),
      "NOT_FOUND",
    );
    // The seeded group (no instructions set) has nothing to show.
    await expectApiError(
      () => getPaymentInstructionsForParticipation(buyer(), seed.partId),
      "NOT_FOUND",
    );
  });

  it("instructions are bound to the executed offer version — a different version shows nothing", async () => {
    const g2 = await makePrivateGroup(pool, FIXTURE_IDS.organizer);
    const offer1 = await makeOffer(pool, g2, FIXTURE_IDS.organizer, 1, 15000);
    await setInstructions(pool, g2);
    // New offer version (v2) — the instructions stay bound to v1.
    const offer2 = await makeOffer(pool, g2, FIXTURE_IDS.organizer, 2, 16000);
    await pool.query(`UPDATE groups SET lifecycle = 'ORDERED' WHERE id = $1`, [g2]);
    const part = await makeParticipation(pool, g2, FIXTURE_IDS.buyer, "ORDERED", offer2, 1);
    const roundId = randomUUID();
    await pool.query(
      `INSERT INTO confirmation_rounds (id, group_id, offer_version_id, status, deadline, opened_by, closed_at)
       VALUES ($1, $2, $3, 'EXECUTED', now() + interval '1 day', $4, now())`,
      [roundId, g2, offer2, FIXTURE_IDS.organizer],
    );
    await pool.query(
      `INSERT INTO fulfillment_orders
         (id, group_id, offer_version_id, round_id, executed_by, quantity_total, total_minor, currency, supplier_snapshot, terms_snapshot, executed_at)
       VALUES ($1, $2, $3, $4, $5, 1, 16000, 'EGP', '{}'::jsonb, '{}'::jsonb, now())`,
      [randomUUID(), g2, offer2, roundId, FIXTURE_IDS.organizer],
    );
    await expectApiError(
      () => getPaymentInstructionsForParticipation(buyer(), part),
      "NOT_FOUND",
    );
    expect(offer1).not.toBe(offer2);
  });

  it("instructions are not visible before execution (RESERVED participation)", async () => {
    const groupId = await makePrivateGroup(pool, FIXTURE_IDS.organizer);
    const offerId = await makeOffer(pool, groupId, FIXTURE_IDS.organizer);
    await setInstructions(pool, groupId);
    const part = await makeParticipation(pool, groupId, FIXTURE_IDS.buyer, "RESERVED", offerId, 1);
    await expectApiError(
      () => getPaymentInstructionsForParticipation(buyer(), part),
      "INVALID_STATE",
    );
  });

  /* ----------------------------------------- payment-report lifecycle */

  it("report → acknowledge → dispute → resolve (VOIDED and ACKNOWLEDGED paths)", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    const report = await createPaymentReport(
      buyer(),
      seed.partId,
      { amountMinor: "15000", kind: "PAYMENT_REPORTED", referenceNote: "ref-1" },
      key(),
    );
    expect(report.state).toBe("REPORTED");
    expect(report.amountMinor).toBe("15000");
    expect(report.orderId).toBe(seed.orderId);
    expect(report.notVerificationNote).toContain("ليس تحققًا");
    // Dispute (participant only, free-text reason) then resolve VOIDED.
    const disputed = await disputePaymentReport(
      buyer(),
      report.id,
      { reasonCode: "لم يصل المبلغ إلى المنظم" },
      key(),
    );
    expect(disputed.state).toBe("DISPUTED");
    // Migration 0005: the dispute reason code is stored on the row
    // (and stays queryable without reading audit).
    expect(disputed.disputeReasonCode).toBe("لم يصل المبلغ إلى المنظم");
    const audit = await pool.query<{ reason_code: string }>(
      `SELECT reason_code FROM audit_events WHERE entity_id = $1 AND action = 'payment_report_disputed'`,
      [report.id],
    );
    expect(audit.rows[0]?.reason_code).toBe("لم يصل المبلغ إلى المنظم");
    const voided = await resolvePaymentReport(
      organizer(),
      report.id,
      { outcome: "VOIDED", reason: "تبيّن عدم وصول المبلغ" },
      key(),
    );
    expect(voided.state).toBe("VOIDED");
    expect(voided.resolveReason).toBe("تبيّن عدم وصول المبلغ");
    // Second report: acknowledge, then the ACKNOWLEDGED resolve path
    // via a fresh dispute is impossible (ACKNOWLEDGED is terminal),
    // so resolve-to-ACKNOWLEDGED is exercised on a disputed report.
    const report2 = await createPaymentReport(
      buyer(),
      seed.partId,
      { amountMinor: "15000", kind: "PAYMENT_REPORTED" },
      key(),
    );
    const acked = await acknowledgePaymentReport(organizer(), report2.id, {}, key());
    expect(acked.state).toBe("ACKNOWLEDGED");
    expect(acked.acknowledgedBy).toBe(FIXTURE_IDS.organizer);
    expect(acked.notVerificationNote).toContain("ليس تحققًا");
    const report3 = await createPaymentReport(
      buyer2(),
      seed.partId2,
      { amountMinor: "15000", kind: "PAYMENT_REPORTED" },
      key(),
    );
    await disputePaymentReport(buyer2(), report3.id, { reasonCode: "المبلغ غير مطابق" }, key());
    const resolvedAck = await resolvePaymentReport(
      organizer(),
      report3.id,
      { outcome: "ACKNOWLEDGED", reason: "تم التحقق مع المنظم" },
      key(),
    );
    expect(resolvedAck.state).toBe("ACKNOWLEDGED");
    expect(resolvedAck.resolveReason).toBe("تم التحقق مع المنظم");
  });

  it("payment reports: authorization + state guards", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    const report = await createPaymentReport(
      buyer(),
      seed.partId,
      { amountMinor: "15000", kind: "PAYMENT_REPORTED" },
      key(),
    );
    // Only the reporter can dispute their own report.
    await expectApiError(
      () => disputePaymentReport(buyer2(), report.id, { reasonCode: "x" }, key()),
      "NOT_FOUND",
    );
    await expectApiError(
      () => disputePaymentReport(organizer(), report.id, { reasonCode: "x" }, key()),
      "NOT_FOUND",
    );
    // Only the organizer can acknowledge / resolve.
    await expectApiError(
      () => acknowledgePaymentReport(buyer(), report.id, {}, key()),
      "NOT_FOUND",
    );
    await expectApiError(
      () => acknowledgePaymentReport(organizer2(), report.id, {}, key()),
      "NOT_FOUND",
    );
    // A report on a non-ORDERED participation is rejected.
    const g2 = await makePrivateGroup(pool, FIXTURE_IDS.organizer);
    const offer2 = await makeOffer(pool, g2, FIXTURE_IDS.organizer);
    const reserved = await makeParticipation(pool, g2, FIXTURE_IDS.buyer, "RESERVED", offer2, 1);
    await expectApiError(
      () =>
        createPaymentReport(
          buyer(),
          reserved,
          { amountMinor: "15000", kind: "PAYMENT_REPORTED" },
          key(),
        ),
      "INVALID_STATE",
    );
    // Another participant cannot report on this participation.
    await expectApiError(
      () =>
        createPaymentReport(
          buyer2(),
          seed.partId,
          { amountMinor: "15000", kind: "PAYMENT_REPORTED" },
          key(),
        ),
      "NOT_FOUND",
    );
    // Resolving a non-disputed report is rejected.
    await expectApiError(
      () =>
        resolvePaymentReport(
          organizer(),
          report.id,
          { outcome: "VOIDED", reason: "x" },
          key(),
        ),
      "INVALID_STATE",
    );
  });

  it("idempotency: same key replays the report and the acknowledgment without duplicate effects", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    const body = { amountMinor: "15000", kind: "PAYMENT_REPORTED" as const };
    const reportKey = key();
    const first = await createPaymentReport(buyer(), seed.partId, body, reportKey);
    const replay = await createPaymentReport(buyer(), seed.partId, body, reportKey);
    expect(replay.id).toBe(first.id);
    const rows = await pool.query(
      `SELECT id FROM external_payment_records WHERE participation_id = $1`,
      [seed.partId],
    );
    expect(rows.rows).toHaveLength(1);
    // Different payload on the same key is rejected.
    await expectApiError(
      () =>
        createPaymentReport(
          buyer(),
          seed.partId,
          { amountMinor: "16000", kind: "PAYMENT_REPORTED" },
          reportKey,
        ),
      "CONFLICT",
    );
    const ackKey = key();
    const ack1 = await acknowledgePaymentReport(organizer(), first.id, {}, ackKey);
    const ack2 = await acknowledgePaymentReport(organizer(), first.id, {}, ackKey);
    expect(ack2.id).toBe(ack1.id);
    expect(ack2.state).toBe("ACKNOWLEDGED");
    const audits = await pool.query(
      `SELECT id FROM audit_events WHERE entity_id = $1 AND action = 'payment_report_acknowledged'`,
      [first.id],
    );
    expect(audits.rows).toHaveLength(1);
  });

  /* ---------------------------------------------- fulfillment lifecycle */

  it("start → report-delivery → receive, and the group completes when all items are RECEIVED", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    // Receipt is allowed while ORDERED too (before start-fulfillment).
    const received1 = await receiveItem(buyer(), seed.itemId, {}, key());
    expect(received1.state).toBe("RECEIVED");
    const started = await startFulfillment(organizer(), seed.orderId, {}, key());
    expect(started.lifecycle).toBe("FULFILLING");
    const delivered = await reportDelivery(organizer(), seed.itemId2, {}, key());
    expect(delivered.state).toBe("REPORTED_DELIVERED");
    await receiveItem(buyer2(), seed.itemId2, {}, key());
    const group = await pool.query<{ lifecycle: string }>(
      `SELECT lifecycle FROM groups WHERE id = $1`,
      [seed.groupId],
    );
    expect(group.rows[0].lifecycle).toBe("COMPLETED");
  });

  it("start-fulfillment derives COMPLETED immediately when all items were already received", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    await receiveItem(buyer(), seed.itemId, {}, key());
    await receiveItem(buyer2(), seed.itemId2, {}, key());
    const started = await startFulfillment(organizer(), seed.orderId, {}, key());
    expect(started.lifecycle).toBe("COMPLETED");
  });

  it("issue → resolve FAILED derives CLOSED_WITH_ISSUES when all items are terminal", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    await startFulfillment(organizer(), seed.orderId, {}, key());
    await receiveItem(buyer(), seed.itemId, {}, key());
    const issued = await reportIssue(
      buyer2(),
      seed.itemId2,
      { issueCode: "المنتج تالف", details: "وصل مكسورًا" },
      key(),
    );
    expect(issued.state).toBe("ISSUE_OPEN");
    expect(issued.issueCode).toBe("المنتج تالف");
    // Migration 0005: the free-text details are stored on the row.
    expect(issued.issueDetails).toBe("وصل مكسورًا");
    const failed = await resolveIssue(buyer2(), seed.itemId2, { outcome: "FAILED", reason: "لم يصلح" }, key());
    expect(failed.state).toBe("FAILED");
    const group = await pool.query<{ lifecycle: string }>(
      `SELECT lifecycle FROM groups WHERE id = $1`,
      [seed.groupId],
    );
    expect(group.rows[0].lifecycle).toBe("CLOSED_WITH_ISSUES");
  });

  it("issue → resolve RECEIVED records the buyer's own outcome (no forced receipt by the organizer)", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    await startFulfillment(organizer(), seed.orderId, {}, key());
    await reportIssue(buyer(), seed.itemId, { issueCode: "تأخر التسليم" }, key());
    // The organizer cannot resolve the buyer's issue.
    await expectApiError(
      () => resolveIssue(organizer(), seed.itemId, { outcome: "RECEIVED" }, key()),
      "NOT_FOUND",
    );
    const resolved = await resolveIssue(buyer(), seed.itemId, { outcome: "RECEIVED" }, key());
    expect(resolved.state).toBe("RECEIVED");
  });

  it("NEVER confirm on behalf: organizer and admin receive attempts are rejected", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    await startFulfillment(organizer(), seed.orderId, {}, key());
    await expectApiError(() => receiveItem(organizer(), seed.itemId, {}, key()), "NOT_FOUND");
    await expectApiError(() => receiveItem(admin(), seed.itemId, {}, key()), "NOT_FOUND");
    await expectApiError(() => receiveItem(buyer2(), seed.itemId, {}, key()), "NOT_FOUND");
    await expectApiError(() => reportIssue(organizer(), seed.itemId, { issueCode: "x" }, key()), "NOT_FOUND");
    // The item is untouched.
    const item = await pool.query<{ state: string }>(
      `SELECT state FROM fulfillment_items WHERE id = $1`,
      [seed.itemId],
    );
    expect(item.rows[0].state).toBe("PENDING");
  });

  it("concurrency: two participants receiving the same item — exactly one wins", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    await startFulfillment(organizer(), seed.orderId, {}, key());
    const results = await Promise.allSettled([
      receiveItem(buyer(), seed.itemId, {}, key()),
      receiveItem(buyer2(), seed.itemId, {}, key()),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    const item = await pool.query<{ state: string }>(
      `SELECT state FROM fulfillment_items WHERE id = $1`,
      [seed.itemId],
    );
    expect(item.rows[0].state).toBe("RECEIVED");
  });

  it("concurrency: parallel receive by the owner with different keys — one succeeds, one INVALID_STATE", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    await startFulfillment(organizer(), seed.orderId, {}, key());
    const results = await Promise.allSettled([
      receiveItem(buyer(), seed.itemId, {}, key()),
      receiveItem(buyer(), seed.itemId, {}, key()),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ApiError);
    expect(((rejected[0] as PromiseRejectedResult).reason as ApiError).code).toBe("INVALID_STATE");
  });

  it("fulfillment state guards: delivery before start, double receive, receive on a FAILED item", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    await expectApiError(() => reportDelivery(organizer(), seed.itemId, {}, key()), "INVALID_STATE");
    await expectApiError(() => startFulfillment(buyer(), seed.orderId, {}, key()), "NOT_FOUND");
    await startFulfillment(organizer(), seed.orderId, {}, key());
    await receiveItem(buyer(), seed.itemId, {}, key());
    await expectApiError(() => receiveItem(buyer(), seed.itemId, {}, key()), "INVALID_STATE");
    await reportIssue(buyer2(), seed.itemId2, { issueCode: "x" }, key());
    await resolveIssue(buyer2(), seed.itemId2, { outcome: "FAILED" }, key());
    await expectApiError(() => receiveItem(buyer2(), seed.itemId2, {}, key()), "INVALID_STATE");
    await expectApiError(
      () => reportIssue(buyer2(), seed.itemId2, { issueCode: "x" }, key()),
      "INVALID_STATE",
    );
  });

  it("suspension: receipt and reporting are preserved; organizer writes are blocked", async () => {
    const seed = await seedOrderedGroup(pool, FIXTURE_IDS.organizer);
    await startFulfillment(organizer(), seed.orderId, {}, key());
    await pool.query(`UPDATE groups SET moderation = 'SUSPENDED' WHERE id = $1`, [seed.groupId]);
    // Receipt under suspension is allowed.
    const received = await receiveItem(buyer(), seed.itemId, {}, key());
    expect(received.state).toBe("RECEIVED");
    // Payment reporting + dispute under suspension are allowed.
    const report = await createPaymentReport(
      buyer2(),
      seed.partId2,
      { amountMinor: "15000", kind: "PAYMENT_REPORTED" },
      key(),
    );
    expect(report.state).toBe("REPORTED");
    const disputed = await disputePaymentReport(buyer2(), report.id, { reasonCode: "x" }, key());
    expect(disputed.state).toBe("DISPUTED");
    // Organizer writes are blocked while suspended.
    await expectApiError(() => reportDelivery(organizer(), seed.itemId2, {}, key()), "FORBIDDEN");
    await expectApiError(
      () => resolvePaymentReport(organizer(), report.id, { outcome: "VOIDED", reason: "x" }, key()),
      "FORBIDDEN",
    );
  });
});
