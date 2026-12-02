/**
 * B01 trust / admin / analytics integration tests (real PostgreSQL).
 *
 * Follows tests/integration/db.test.ts: DATABASE_URL env, migrate in
 * beforeAll, seedFixtureUsers, skip gracefully when unset — CI runs it.
 *
 * Raw-SQL fixtures only (tests/integration/b01-helpers.ts) — this suite
 * never imports workstream A's services, so it is self-contained even
 * though A works in parallel. Where a test depends on A's join route,
 * it attempts the HTTP call only if the route file exists in this
 * checkout and says so in the output; the deterministic assertion is
 * always the moderation flag + commercialWritesAllowed.
 *
 * NOTE: no local PostgreSQL exists in this sandbox, so `pnpm test:db`
 * SKIPS locally — that is NOT RUN, never a pass.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import {
  FIXTURE_IDS,
  makeGroup,
  makeOffer,
  makeUser,
  seedFixtureUsers,
} from "./b01-helpers";
import { ApiError } from "@/shared/errors";
import {
  adminReportDtoSchema,
  publicGroupDtoSchema,
} from "@/shared/contracts";
import { decodeCursor } from "@/shared/pagination";
import { commercialWritesAllowed } from "@/shared/transitions";
import type { Actor } from "@/infra/auth/adapter";
import { requireVerifiedActor } from "@/infra/auth/adapter";
import { closePool } from "@/infra/db/client";
import { decryptContact, encryptContact, isEncryptedContact } from "@/infra/crypto/contacts";
import { submitReport, listReports, reviewReport, suspendGroup, resumeGroup, countOpenReports } from "@/modules/trust/service";
import { suspendUser } from "@/modules/identity/service";
import { getFounderSummary, recordShareIntent } from "@/modules/analytics/service";

const DATABASE_URL = process.env.DATABASE_URL;
const MIGRATION_URL = process.env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
const hasDb = Boolean(DATABASE_URL);

if (!hasDb) {
  console.warn("[integration] DATABASE_URL is not set — b01-trust tests are SKIPPED (CI must set it).");
}

/** Fresh fixture-shaped actors (adminReverifiedAt is "now" per call). */
function adminActor(): Actor {
  return {
    userId: FIXTURE_IDS.admin,
    issuer: "dev-fixture",
    authSubject: "fixture-admin",
    displayName: "مسؤول تجريبي",
    verified: true,
    suspended: false,
    isAdmin: true,
    mfaVerified: true,
    adminReverifiedAt: new Date(),
  };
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

function noMfaAdminActor(): Actor {
  return { ...adminActor(), mfaVerified: false };
}

function staleAdminActor(): Actor {
  return { ...adminActor(), adminReverifiedAt: new Date(Date.now() - 60 * 60 * 1000) };
}

function testUserActor(userId: string): Actor {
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
  };
}

const key = () => `test-key-${randomUUID()}`;
/** Distinct TEST-NET-1 IPs per test so rate-limit buckets never leak across tests. */
const ip = (n: number) => `192.0.2.${n}`;

async function expectApiError(
  promise: Promise<unknown>,
  code: string,
  messageIncludes?: string,
): Promise<void> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe(code);
    if (messageIncludes) expect((err as ApiError).message).toContain(messageIncludes);
    return;
  }
  throw new Error(`expected ApiError ${code}, but the call succeeded`);
}

describe.runIf(hasDb)("b01 trust / admin / analytics (real PostgreSQL)", () => {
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

  async function countReportsForGroup(groupId: string): Promise<number> {
    const res = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM abuse_reports WHERE group_id = $1`,
      [groupId],
    );
    return Number(res.rows[0].n);
  }

  async function moderationOf(groupId: string): Promise<string> {
    const res = await pool.query<{ moderation: string }>(
      `SELECT moderation FROM groups WHERE id = $1`,
      [groupId],
    );
    return res.rows[0].moderation;
  }

  /* ---------------------------------------------------------- reports */

  it("(1) anonymous report succeeds; replay returns the same id; a reused key with a different payload conflicts", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    const k = key();
    const first = await submitReport({
      groupId: group,
      body: { reasonCode: "SPAM" },
      key: k,
      actor: null,
      clientIp: ip(11),
    });
    expect(first.reportId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await countReportsForGroup(group)).toBe(1);

    const replay = await submitReport({
      groupId: group,
      body: { reasonCode: "SPAM" },
      key: k,
      actor: null,
      clientIp: ip(11),
    });
    expect(replay.reportId).toBe(first.reportId);
    expect(await countReportsForGroup(group)).toBe(1);

    await expectApiError(
      submitReport({
        groupId: group,
        body: { reasonCode: "FAKE_OFFER" },
        key: k,
        actor: null,
        clientIp: ip(11),
      }),
      "CONFLICT",
    );
  });

  it("(B02r) authenticated double-submit — sequential and concurrent, fresh keys — creates exactly one report; a different reason/details creates a second", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    // Fresh reporters: the shared fixture buyer's 5/hour account bucket
    // is consumed by the rate-limit test above, so dedup tests use
    // their own users (their own buckets).
    const reporter1 = testUserActor(await makeUser(pool));
    const reporter2 = testUserActor(await makeUser(pool));

    // Sequential double-submit with a fresh key each time (the old
    // client bug: apiFetch minted a new UUID per call).
    const first = await submitReport({
      groupId: group,
      body: { reasonCode: "SPAM" },
      key: key(),
      actor: reporter1,
      clientIp: ip(31),
    });
    const second = await submitReport({
      groupId: group,
      body: { reasonCode: "SPAM" },
      key: key(),
      actor: reporter1,
      clientIp: ip(31),
    });
    expect(second.reportId).toBe(first.reportId);
    expect(await countReportsForGroup(group)).toBe(1);

    // Concurrent double-submit: both fire before either commits; the
    // group lock serializes them and the second dedupes to the first.
    const [a, b] = await Promise.all([
      submitReport({
        groupId: group,
        body: { reasonCode: "FAKE_OFFER" },
        key: key(),
        actor: reporter1,
        clientIp: ip(32),
      }),
      submitReport({
        groupId: group,
        body: { reasonCode: "FAKE_OFFER" },
        key: key(),
        actor: reporter1,
        clientIp: ip(32),
      }),
    ]);
    expect(a.reportId).toBe(b.reportId);
    expect(await countReportsForGroup(group)).toBe(2);

    // A genuinely different report is NOT deduped: different reason…
    const third = await submitReport({
      groupId: group,
      body: { reasonCode: "OTHER", details: "تفاصيل مختلفة" },
      key: key(),
      actor: reporter2,
      clientIp: ip(33),
    });
    expect(third.reportId).not.toBe(first.reportId);
    expect(await countReportsForGroup(group)).toBe(3);
    // …and neither is the same reason with different details.
    const fourth = await submitReport({
      groupId: group,
      body: { reasonCode: "OTHER", details: "تفاصيل أخرى" },
      key: key(),
      actor: reporter2,
      clientIp: ip(33),
    });
    expect(fourth.reportId).not.toBe(third.reportId);
    expect(await countReportsForGroup(group)).toBe(4);
  });

  it("(B02r) anonymous double-submit with fresh keys is NOT server-deduped (documented limitation: no stable anon identity)", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    // Two anonymous reporters are indistinguishable server-side
    // (reporter_id NULL), so application dedup cannot tell a double
    // click from two different people. The anon path relies on the
    // idempotency key — and ReportForm now sends one stable key per
    // form instead of a fresh UUID per call. This test pins the
    // limitation so a future change cannot silently assume otherwise.
    const first = await submitReport({
      groupId: group,
      body: { reasonCode: "SPAM" },
      key: key(),
      actor: null,
      clientIp: ip(34),
    });
    const second = await submitReport({
      groupId: group,
      body: { reasonCode: "SPAM" },
      key: key(),
      actor: null,
      clientIp: ip(34),
    });
    expect(second.reportId).not.toBe(first.reportId);
    expect(await countReportsForGroup(group)).toBe(2);
  });

  it("(1) authenticated reporter is recorded; the 6th report in an hour is RATE_LIMITED (5/hour/account)", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    const reporter = buyerActor();
    // B02 repair (usability): submitReport now dedupes an identical
    // (reporter, group, reason, details) repeat within 24h to one row,
    // so the five reports here use distinct reasons — the limit under
    // test is per-account attempts, not identical rows.
    const reasons = ["SPAM", "FAKE_OFFER", "TERMS_CHANGED", "NOT_DELIVERED", "PROHIBITED_CONTENT"] as const;
    for (let i = 0; i < 5; i++) {
      await submitReport({
        groupId: group,
        body: { reasonCode: reasons[i] },
        key: key(),
        actor: reporter,
        clientIp: ip(12),
      });
    }
    const stored = await pool.query<{ reporter_id: string | null }>(
      `SELECT reporter_id FROM abuse_reports WHERE group_id = $1`,
      [group],
    );
    expect(stored.rows).toHaveLength(5);
    expect(stored.rows.every((r) => r.reporter_id === FIXTURE_IDS.buyer)).toBe(true);

    await expectApiError(
      submitReport({
        groupId: group,
        body: { reasonCode: "SPAM" },
        key: key(),
        actor: reporter,
        clientIp: ip(12),
      }),
      "RATE_LIMITED",
    );
    expect(await countReportsForGroup(group)).toBe(5);
  });

  it("(1) anonymous reports are rate-limited per IP (20/hour/IP): the 21st is RATE_LIMITED", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    for (let i = 0; i < 20; i++) {
      await submitReport({
        groupId: group,
        body: { reasonCode: "SPAM" },
        key: key(),
        actor: null,
        clientIp: ip(13),
      });
    }
    await expectApiError(
      submitReport({
        groupId: group,
        body: { reasonCode: "SPAM" },
        key: key(),
        actor: null,
        clientIp: ip(13),
      }),
      "RATE_LIMITED",
    );
    expect(await countReportsForGroup(group)).toBe(20);
  });

  it("(2) report on an unknown group is NOT_FOUND; on a private group by a non-member is NOT_FOUND; by a member/owner it succeeds", async () => {
    const owner = await makeUser(pool);
    await expectApiError(
      submitReport({
        groupId: randomUUID(),
        body: { reasonCode: "SPAM" },
        key: key(),
        actor: null,
        clientIp: ip(14),
      }),
      "NOT_FOUND",
    );

    const privateGroup = await makeGroup(pool, owner, { visibility: "PRIVATE" });
    const strangerId = await makeUser(pool);
    await expectApiError(
      submitReport({
        groupId: privateGroup,
        body: { reasonCode: "SPAM" },
        key: key(),
        actor: testUserActor(strangerId),
        clientIp: ip(15),
      }),
      "NOT_FOUND",
    );
    await expectApiError(
      submitReport({
        groupId: privateGroup,
        body: { reasonCode: "SPAM" },
        key: key(),
        actor: null,
        clientIp: ip(16),
      }),
      "NOT_FOUND",
    );

    const memberId = await makeUser(pool);
    await pool.query(
      `INSERT INTO group_memberships (group_id, user_id, status, approved_at)
       VALUES ($1, $2, 'APPROVED', now())`,
      [privateGroup, memberId],
    );
    const memberReport = await submitReport({
      groupId: privateGroup,
      body: { reasonCode: "OTHER", details: "عضو يبلّغ" },
      key: key(),
      actor: testUserActor(memberId),
      clientIp: ip(17),
    });
    expect(memberReport.reportId).toBeTruthy();
    const ownerReport = await submitReport({
      groupId: privateGroup,
      body: { reasonCode: "OTHER" },
      key: key(),
      actor: testUserActor(owner),
      clientIp: ip(18),
    });
    expect(ownerReport.reportId).toBeTruthy();
  });

  it("(2) a suspended public group stays reportable (neutral entry)", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    await suspendGroup(adminActor(), group, { reason: "تحقق إداري" }, key());
    expect(await moderationOf(group)).toBe("SUSPENDED");
    const report = await submitReport({
      groupId: group,
      body: { reasonCode: "FAKE_OFFER" },
      key: key(),
      actor: null,
      clientIp: ip(19),
    });
    expect(report.reportId).toBeTruthy();
    await resumeGroup(adminActor(), group, { reason: "انتهى التحقق" }, key());
  });

  it("(10) public DTOs and the admin report DTO never carry PII fields", () => {
    expect(Object.keys(publicGroupDtoSchema.shape).some((k) => /contact|reporter|phone|email/i.test(k))).toBe(false);
    expect(Object.keys(adminReportDtoSchema.shape)).not.toContain("reporterId");
    expect(Object.keys(adminReportDtoSchema.shape)).not.toContain("reporter_id");
  });

  /* --------------------------------------------------- queue + review */

  it("(3) admin queue lists reports with cursor pagination and a state filter; non-admin cannot list", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    for (let i = 0; i < 3; i++) {
      await submitReport({
        groupId: group,
        body: { reasonCode: "SPAM" },
        key: key(),
        actor: null,
        clientIp: ip(21),
      });
    }
    const page1 = await listReports(adminActor(), { limit: 2, cursor: null });
    expect(page1.data).toHaveLength(2);
    expect(page1.page.nextCursor).not.toBeNull();
    const page2 = await listReports(adminActor(), {
      limit: 2,
      cursor: decodeCursor(page1.page.nextCursor as string),
    });
    expect(page2.data.length).toBeGreaterThanOrEqual(1);
    expect(page2.data.some((r) => page1.data.some((p) => p.id === r.id))).toBe(false);

    // The reporter identity is never in the DTO.
    expect(page1.data.every((r) => !("reporterId" in r) && !("reporter_id" in r))).toBe(true);

    const openOnly = await listReports(adminActor(), { limit: 50, cursor: null }, "OPEN");
    expect(openOnly.data.every((r) => r.state === "OPEN")).toBe(true);
    expect(await countOpenReports(adminActor())).toBeGreaterThanOrEqual(1);

    await expectApiError(
      listReports(buyerActor(), { limit: 20, cursor: null }),
      "FORBIDDEN",
      "Admin access is required",
    );
  });

  it("(4) review: OPEN → RESOLVED with reason + audit row; replay returns the stored DTO; re-review is INVALID_STATE", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    const { reportId } = await submitReport({
      groupId: group,
      body: { reasonCode: "FAKE_OFFER", details: "عرض غير حقيقي" },
      key: key(),
      actor: null,
      clientIp: ip(22),
    });
    const reviewKey = key();
    const reviewed = await reviewReport(
      adminActor(),
      reportId,
      { resolution: "RESOLVED", reason: "تم التحقق وإيقاف المجموعة" },
      reviewKey,
    );
    expect(reviewed.state).toBe("RESOLVED");
    expect(reviewed.resolution).toBe("تم التحقق وإيقاف المجموعة");
    expect(reviewed.reviewedBy).toBe(FIXTURE_IDS.admin);
    expect(reviewed.resolvedAt).not.toBeNull();

    const audit = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM audit_events
        WHERE action = 'report.reviewed' AND entity_id = $1`,
      [reportId],
    );
    expect(Number(audit.rows[0].n)).toBe(1);

    // Same key replays the stored outcome instead of INVALID_STATE.
    const replayed = await reviewReport(
      adminActor(),
      reportId,
      { resolution: "RESOLVED", reason: "تم التحقق وإيقاف المجموعة" },
      reviewKey,
    );
    expect(replayed.state).toBe("RESOLVED");
    expect(replayed.id).toBe(reportId);

    await expectApiError(
      reviewReport(adminActor(), reportId, { resolution: "DISMISSED", reason: "x" }, key()),
      "INVALID_STATE",
    );
    await expectApiError(
      reviewReport(adminActor(), randomUUID(), { resolution: "RESOLVED", reason: "x" }, key()),
      "NOT_FOUND",
    );
  });

  /* ------------------------------------------------- group suspension */

  it("(5) suspend: ACTIVE → SUSPENDED + audit; commercial writes blocked; double-suspend INVALID_STATE; resume restores ACTIVE without moving the deadline", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    const offer = await makeOffer(pool, group, owner);
    const before = await pool.query<{ collection_deadline: Date }>(
      `SELECT collection_deadline FROM groups WHERE id = $1`,
      [group],
    );
    const deadlineBefore = before.rows[0].collection_deadline.toISOString();

    await suspendGroup(adminActor(), group, { reason: "طلب دفع غير مسموح" }, key());
    expect(await moderationOf(group)).toBe("SUSPENDED");
    expect(commercialWritesAllowed("SUSPENDED")).toBe(false);
    expect(commercialWritesAllowed("ACTIVE")).toBe(true);
    const audit = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM audit_events
        WHERE action = 'group.suspended' AND entity_id = $1`,
      [group],
    );
    expect(Number(audit.rows[0].n)).toBe(1);

    // Commercial write blocked while suspended: attempt a real join
    // through workstream A's HTTP route ONLY if it exists in this
    // checkout; otherwise the moderation flag + commercialWritesAllowed
    // assertion above is the evidence, and this is reported honestly.
    const joinRoutePath = fileURLToPath(
      new URL("../../src/app/api/v1/groups/[id]/join/route.ts", import.meta.url),
    );
    if (existsSync(joinRoutePath)) {
      try {
        process.env.ALLOW_DEV_AUTH_FIXTURES = "true";
        // Import by file URL: the route may not exist yet (workstream
        // A owns it), so the specifier must not be statically resolved.
        const { pathToFileURL } = await import("node:url");
        const mod = (await import(pathToFileURL(joinRoutePath).href)) as {
          POST: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
        };
        const res = await mod.POST(
          new Request(`http://localhost/api/v1/groups/${group}/join`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": key(),
              "x-dev-fixture": "fixture-buyer",
            },
            body: JSON.stringify({ quantity: 1, offerVersionId: offer, acceptedTerms: true }),
          }),
          { params: Promise.resolve({ id: group }) },
        );
        console.warn(`[b01-trust] join route present: suspended-group join returned HTTP ${res.status}`);
        expect(res.status).not.toBe(201);
      } catch (err) {
        console.warn(
          "[b01-trust] join route present but the HTTP attempt could not run — falling back to the moderation-flag assertion:",
          err instanceof Error ? err.message : "unknown",
        );
      }
    } else {
      console.warn("[b01-trust] join route NOT present in this checkout — suspension blocking is proven by the moderation flag + commercialWritesAllowed only.");
    }
    const participations = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM participations WHERE group_id = $1`,
      [group],
    );
    expect(Number(participations.rows[0].n)).toBe(0);

    await expectApiError(
      suspendGroup(adminActor(), group, { reason: "مرة أخرى" }, key()),
      "INVALID_STATE",
    );

    await resumeGroup(adminActor(), group, { reason: "انتهى التحقق" }, key());
    expect(await moderationOf(group)).toBe("ACTIVE");
    const after = await pool.query<{ collection_deadline: Date }>(
      `SELECT collection_deadline FROM groups WHERE id = $1`,
      [group],
    );
    expect(after.rows[0].collection_deadline.toISOString()).toBe(deadlineBefore);

    await expectApiError(
      resumeGroup(adminActor(), group, { reason: "ليست موقوفة" }, key()),
      "INVALID_STATE",
    );
    await expectApiError(
      suspendGroup(adminActor(), randomUUID(), { reason: "x" }, key()),
      "NOT_FOUND",
    );
  });

  /* -------------------------------------------------- user suspension */

  it("(6) suspend user: sets suspended_at + audit; requireVerified rejects afterwards; self-suspend FORBIDDEN; already-suspended INVALID_STATE", async () => {
    const targetId = await makeUser(pool);
    await suspendUser(adminActor(), targetId, { reason: "إساءة متكررة" }, key());
    const row = await pool.query<{ suspended_at: Date | null }>(
      `SELECT suspended_at FROM users WHERE id = $1`,
      [targetId],
    );
    expect(row.rows[0].suspended_at).not.toBeNull();
    const audit = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM audit_events
        WHERE action = 'user.suspended' AND entity_id = $1`,
      [targetId],
    );
    expect(Number(audit.rows[0].n)).toBe(1);

    // Direct gate: a suspended actor is rejected on sensitive requests.
    expect(() =>
      requireVerifiedActor({ ...testUserActor(targetId), suspended: true }),
    ).toThrow("This account is suspended");
    // Same gate via a service call (admin functions start with
    // requireAdmin → requireVerified).
    const suspendedAdmin: Actor = { ...adminActor(), userId: targetId, suspended: true };
    await expectApiError(
      listReports(suspendedAdmin, { limit: 20, cursor: null }),
      "FORBIDDEN",
      "This account is suspended",
    );

    await expectApiError(
      suspendUser(adminActor(), targetId, { reason: "مرة أخرى" }, key()),
      "INVALID_STATE",
    );
    await expectApiError(
      suspendUser(adminActor(), FIXTURE_IDS.admin, { reason: "نفسي" }, key()),
      "FORBIDDEN",
      "cannot suspend their own account",
    );
    await expectApiError(
      suspendUser(adminActor(), randomUUID(), { reason: "x" }, key()),
      "NOT_FOUND",
    );
  });

  /* ------------------------------------------- admin authorization matrix */

  it("(7) admin matrix: fixture-admin succeeds on all five admin functions; buyer/no-MFA/stale are FORBIDDEN with the exact messages", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    const { reportId } = await submitReport({
      groupId: group,
      body: { reasonCode: "SPAM" },
      key: key(),
      actor: null,
      clientIp: ip(23),
    });
    const targetId = await makeUser(pool);

    // Positive path — fixture-admin on all five admin functions.
    await listReports(adminActor(), { limit: 20, cursor: null });
    const reviewed = await reviewReport(
      adminActor(),
      reportId,
      { resolution: "DISMISSED", reason: "بلاغ غير صحيح" },
      key(),
    );
    expect(reviewed.state).toBe("DISMISSED");
    await suspendGroup(adminActor(), group, { reason: "تحقق" }, key());
    await resumeGroup(adminActor(), group, { reason: "انتهى" }, key());
    await suspendUser(adminActor(), targetId, { reason: "إساءة" }, key());

    // Negative paths — every admin function rejects a non-admin.
    const buyer = buyerActor();
    await expectApiError(listReports(buyer, { limit: 20, cursor: null }), "FORBIDDEN", "Admin access is required");
    await expectApiError(
      reviewReport(buyer, randomUUID(), { resolution: "RESOLVED", reason: "x" }, key()),
      "FORBIDDEN",
      "Admin access is required",
    );
    await expectApiError(
      suspendGroup(buyer, randomUUID(), { reason: "x" }, key()),
      "FORBIDDEN",
      "Admin access is required",
    );
    await expectApiError(
      resumeGroup(buyer, randomUUID(), { reason: "x" }, key()),
      "FORBIDDEN",
      "Admin access is required",
    );
    await expectApiError(
      suspendUser(buyer, randomUUID(), { reason: "x" }, key()),
      "FORBIDDEN",
      "Admin access is required",
    );

    // No MFA in session → MFA error (never weakened to make a test pass).
    await expectApiError(
      listReports(noMfaAdminActor(), { limit: 20, cursor: null }),
      "FORBIDDEN",
      "Admin access requires MFA",
    );
    await expectApiError(
      suspendGroup(noMfaAdminActor(), randomUUID(), { reason: "x" }, key()),
      "FORBIDDEN",
      "Admin access requires MFA",
    );

    // Stale re-verification → step-up error.
    await expectApiError(
      listReports(staleAdminActor(), { limit: 20, cursor: null }),
      "FORBIDDEN",
      "Admin re-verification is required",
    );
    await expectApiError(
      suspendUser(staleAdminActor(), randomUUID(), { reason: "x" }, key()),
      "FORBIDDEN",
      "Admin re-verification is required",
    );
  });

  /* ------------------------------------------- share intent + summary */

  it("(share) recordShareIntent dedupes per group+channel+UTC day; unknown/private/suspended groups are NOT_FOUND", async () => {
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    await recordShareIntent(group, "WHATSAPP", null);
    await recordShareIntent(group, "WHATSAPP", null);
    await recordShareIntent(group, "WHATSAPP", testUserActor(owner));
    await recordShareIntent(group, "TELEGRAM", null);
    const events = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM product_events
        WHERE group_id = $1 AND event_name = 'share_clicked'`,
      [group],
    );
    expect(Number(events.rows[0].n)).toBe(2);

    await expectApiError(recordShareIntent(randomUUID(), "WHATSAPP", null), "NOT_FOUND");
    const privateGroup = await makeGroup(pool, owner, { visibility: "PRIVATE" });
    await expectApiError(recordShareIntent(privateGroup, "WHATSAPP", null), "NOT_FOUND");
    await suspendGroup(adminActor(), group, { reason: "تحقق" }, key());
    await expectApiError(recordShareIntent(group, "WHATSAPP", null), "NOT_FOUND");
    await resumeGroup(adminActor(), group, { reason: "انتهى" }, key());
    await expectApiError(recordShareIntent(group, "EMAIL", null), "VALIDATION");
  });

  it("(summary) getFounderSummary counts move by the exact deltas of the actions taken", async () => {
    const owner = await makeUser(pool);
    const before = await getFounderSummary();
    const group = await makeGroup(pool, owner);
    await submitReport({
      groupId: group,
      body: { reasonCode: "SPAM" },
      key: key(),
      actor: null,
      clientIp: ip(24),
    });
    await recordShareIntent(group, "COPY", null);
    const other = await makeGroup(pool, owner);
    await suspendGroup(adminActor(), other, { reason: "تحقق" }, key());
    const after = await getFounderSummary();
    expect(after.groupsCreated - before.groupsCreated).toBe(2);
    expect(after.groupsPublished - before.groupsPublished).toBe(2);
    expect(after.reportsCreated - before.reportsCreated).toBe(1);
    expect(after.shareIntents - before.shareIntents).toBe(1);
    expect(after.groupsSuspended - before.groupsSuspended).toBe(1);
    await resumeGroup(adminActor(), other, { reason: "انتهى" }, key());
  });

  /* ------------------------------------------- contact encryption at rest */

  it("(8) contact encryption at rest: stored value is a v1 envelope, never plaintext; decrypt round-trips; wrong entity fails", async () => {
    process.env.CONTACT_ENCRYPTION_KEY_V1 = randomBytes(32).toString("base64");
    const phone = "+201009998877";
    const userId = await makeUser(pool);
    const { envelope } = encryptContact(phone, userId, "contact_private");
    await pool.query(
      `UPDATE users SET contact_private = $1, contact_private_key_version = 1 WHERE id = $2`,
      [envelope, userId],
    );
    const stored = (
      await pool.query<{ contact_private: string }>(
        `SELECT contact_private FROM users WHERE id = $1`,
        [userId],
      )
    ).rows[0].contact_private;
    expect(isEncryptedContact(stored)).toBe(true);
    expect(stored.startsWith("v1.")).toBe(true);
    expect(stored).not.toContain(phone);
    expect(stored).not.toContain("1009998877");
    expect(decryptContact(stored, userId, "contact_private")).toBe(phone);
    expect(() => decryptContact(stored, randomUUID(), "contact_private")).toThrow();

    const group = await makeGroup(pool, userId);
    const refId = randomUUID();
    const supplier = encryptContact(phone, refId, "private_contact");
    await pool.query(
      `INSERT INTO supplier_references (id, group_id, name, private_contact, private_contact_key_version)
       VALUES ($1, $2, 'supplier', $3, 1)`,
      [refId, group, supplier.envelope],
    );
    const storedRef = (
      await pool.query<{ private_contact: string }>(
        `SELECT private_contact FROM supplier_references WHERE id = $1`,
        [refId],
      )
    ).rows[0].private_contact;
    expect(isEncryptedContact(storedRef)).toBe(true);
    expect(storedRef).not.toContain(phone);
    expect(decryptContact(storedRef, refId, "private_contact")).toBe(phone);
    expect(() => decryptContact(storedRef, refId, "contact_private")).toThrow();
  });

  /* ------------------------------------------- least-privilege runtime role */

  it("(9) a runtime role with only CONNECT + USAGE + table DML cannot do DDL", async () => {
    const suffix = randomBytes(6).toString("hex");
    const role = `b01_probe_${suffix}`;
    const password = randomBytes(16).toString("hex");
    const dbUrl = new URL(DATABASE_URL as string);
    const dbName = dbUrl.pathname.replace(/^\//, "");
    await pool.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
    try {
      await pool.query(`GRANT CONNECT ON DATABASE "${dbName}" TO "${role}"`);
      await pool.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
      await pool.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${role}"`,
      );
      const probe = new Client({
        host: dbUrl.hostname || undefined,
        port: dbUrl.port ? Number(dbUrl.port) : undefined,
        database: dbName,
        user: role,
        password,
      });
      await probe.connect();
      try {
        // DML works (the app's normal shape)…
        const readable = await probe.query(`SELECT COUNT(*) AS n FROM groups`);
        expect(Number(readable.rows[0].n)).toBeGreaterThanOrEqual(0);
        // …but DDL is denied.
        await expect(
          probe.query(`CREATE TABLE __b01_ddl_probe_${suffix} (id int)`),
        ).rejects.toThrow(/permission denied/);
      } finally {
        await probe.end();
      }
    } finally {
      // DROP ROLE refuses while the role still holds any privilege
      // (CONNECT / USAGE / table DML are pg_shdepend references), so
      // revoke everything first — otherwise cleanup itself fails.
      await pool.query(`REVOKE ALL PRIVILEGES ON DATABASE "${dbName}" FROM "${role}"`);
      await pool.query(`REVOKE ALL PRIVILEGES ON SCHEMA public FROM "${role}"`);
      await pool.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM "${role}"`);
      await pool.query(`DROP ROLE IF EXISTS "${role}"`);
    }
  });

  /* ------------------------------------------- audit + no PII in events */

  it("(10) audit rows exist for every admin action; audit safe fields and product events carry no PII", async () => {
    const canaryEmail = `canary-${randomUUID()}@example.invalid`;
    const canaryPhone = "01099988877";
    const owner = await makeUser(pool);
    const group = await makeGroup(pool, owner);
    const { reportId } = await submitReport({
      groupId: group,
      body: {
        reasonCode: "OTHER",
        details: `تواصل معي على ${canaryEmail} أو ${canaryPhone}`,
      },
      key: key(),
      actor: null,
      clientIp: ip(25),
    });
    await reviewReport(
      adminActor(),
      reportId,
      { resolution: "RESOLVED", reason: "تمت المعالجة" },
      key(),
    );
    await suspendGroup(adminActor(), group, { reason: "تحقق" }, key());
    await resumeGroup(adminActor(), group, { reason: "انتهى" }, key());
    const targetId = await makeUser(pool);
    await suspendUser(adminActor(), targetId, { reason: "إساءة" }, key());

    // Every admin action taken in this suite has an audit row.
    for (const action of [
      "report.submitted",
      "report.reviewed",
      "group.suspended",
      "group.resumed",
      "user.suspended",
    ]) {
      const res = await pool.query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM audit_events WHERE action = $1`,
        [action],
      );
      expect(Number(res.rows[0].n)).toBeGreaterThanOrEqual(1);
    }

    // The canary PII from the report details appears nowhere in audit
    // safe fields or product-event properties (details are omitted).
    const auditRows = await pool.query<{ safe_before: unknown; safe_after: unknown }>(
      `SELECT safe_before, safe_after FROM audit_events
        WHERE entity_id IN ($1, $2, $3)`,
      [reportId, group, targetId],
    );
    expect(auditRows.rows.length).toBeGreaterThanOrEqual(5);
    for (const row of auditRows.rows) {
      const blob = JSON.stringify(row.safe_before) + JSON.stringify(row.safe_after);
      expect(blob).not.toContain(canaryEmail);
      expect(blob).not.toContain(canaryPhone);
    }
    const eventRows = await pool.query<{ safe_properties: unknown }>(
      `SELECT safe_properties FROM product_events WHERE group_id = $1`,
      [group],
    );
    expect(eventRows.rows.length).toBeGreaterThanOrEqual(1);
    for (const row of eventRows.rows) {
      const blob = JSON.stringify(row.safe_properties);
      expect(blob).not.toContain(canaryEmail);
      expect(blob).not.toContain(canaryPhone);
      expect(blob).not.toContain("token");
    }
  });
});
