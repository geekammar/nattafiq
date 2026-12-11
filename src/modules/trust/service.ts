/**
 * Trust & safety service — abuse reports, admin queue, group suspension.
 *
 * Source: Technical Design §5/§6, Security §5/§8, Database Design §4/§7.
 *
 * Authorization split (deliberate, documented):
 *  - These service functions enforce admin access SERVER-SIDE via
 *    requireAdminActor (verified + non-suspended + allowlisted + real
 *    MFA + re-verification ≤ 30 min) — the same function both auth
 *    adapters delegate to (src/infra/auth/adapter.ts). The /admin
 *    PAGES additionally enforce Clerk step-up re-verification
 *    (requireClerkAdminStepUp) before calling these services; the API
 *    routes rely on requireAdminActor + the session's MFA claim.
 *    UI gating is never the enforcement.
 *  - Idempotency is checked AFTER the row lock and AFTER the admin
 *    check but BEFORE the state-machine guard, so a replay of a
 *    completed command returns the stored result instead of tripping
 *    INVALID_STATE on the state the first execution already set.
 *  - Audit rows are written in the SAME transaction as the effect.
 *    safe properties carry states/ids/reason CODES only — never report
 *    details verbatim (user text), never contacts, tokens, or secrets.
 */
import type { PoolClient } from "pg";
import { z } from "zod";
import {
  adminReportDtoSchema,
  adminResumeGroupSchema,
  adminReviewReportSchema,
  adminSuspendGroupSchema,
  reportAbuseSchema,
} from "@/shared/contracts";

type AdminReportDto = z.infer<typeof adminReportDtoSchema>;
import { ApiError } from "@/shared/errors";
import type { PageParams } from "@/shared/pagination";
import { paginateRows } from "@/shared/pagination";
import { requireAdminActor, type Actor } from "@/infra/auth/adapter";
import { writeAudit, writeProductEvent, pseudonymousActorId } from "@/infra/audit";
import { getPool } from "@/infra/db/client";
import { withGroupLock, withTransaction, type LockedGroup } from "@/infra/db/transactions";
import {
  anonymousActorId,
  canonicalBodyHash,
  checkIdempotency,
  recordIdempotency,
} from "@/infra/idempotency";
import { checkRateLimit, RATE_LIMITS } from "@/infra/rate-limit";

const REPORT_STATES = ["OPEN", "REVIEWING", "RESOLVED", "DISMISSED"] as const;

interface ReportRow {
  id: string;
  group_id: string;
  group_slug: string | null;
  reason_code: string;
  details: string | null;
  state: string;
  created_at: Date;
  reviewed_by: string | null;
  resolution: string | null;
  resolved_at: Date | null;
}

function toAdminReportDto(row: ReportRow): AdminReportDto {
  return adminReportDtoSchema.parse({
    id: row.id,
    groupId: row.group_id,
    groupSlug: row.group_slug,
    reasonCode: row.reason_code,
    details: row.details,
    state: row.state,
    createdAt: row.created_at.toISOString(),
    reviewedBy: row.reviewed_by,
    resolution: row.resolution,
    resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
  });
}

/**
 * withGroupLock throws a plain Error with code "NOT_FOUND" when the
 * group row is missing; normalize it to the API envelope here so
 * callers never see a bare Error for a missing group.
 */
async function withLockedGroup<T>(
  groupId: string,
  fn: (client: PoolClient, group: LockedGroup) => Promise<T>,
): Promise<T> {
  try {
    return await withGroupLock(groupId, fn);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if ((err as { code?: string })?.code === "NOT_FOUND") {
      throw new ApiError("NOT_FOUND", "Group not found");
    }
    throw err;
  }
}

function rateLimited(): ApiError {
  return new ApiError("RATE_LIMITED", "Too many reports — try again later");
}

/**
 * Submit an abuse report. Public groups, or private groups the reporter
 * is authorized for (owner or approved member). Anonymous reporters are
 * allowed (reporter_id NULL, idempotency scoped to a pseudonymous
 * anon id). A SUSPENDED public group stays reportable through this
 * neutral entry point — suspension must never hide abuse.
 */
export async function submitReport(opts: {
  groupId: string;
  body: z.infer<typeof reportAbuseSchema>;
  key: string;
  actor: Actor | null;
  clientIp: string;
}): Promise<{ reportId: string }> {
  const { groupId, body, key, actor, clientIp } = opts;

  // Persistent rate limits (Security §8, proposed defaults — C8).
  // The per-IP bucket always applies; the per-account bucket applies
  // on top when the reporter is authenticated. The limiter's own
  // transaction commits, so attempts count even when the report itself
  // is later rejected; a limiter failure fails CLOSED (429).
  const ipLimit = await checkRateLimit(RATE_LIMITS.reportPerIp, clientIp);
  if (!ipLimit.allowed || ipLimit.failClosed) throw rateLimited();
  if (actor?.userId) {
    const accountLimit = await checkRateLimit(RATE_LIMITS.reportPerAccount, actor.userId);
    if (!accountLimit.allowed || accountLimit.failClosed) throw rateLimited();
  }

  const actorId = actor?.userId ?? anonymousActorId(clientIp, groupId);
  const requestHash = canonicalBodyHash({ ...body, groupId });

  return withLockedGroup(groupId, async (client) => {
    const groupRes = await client.query<{
      visibility: string;
      owner_id: string;
    }>(`SELECT visibility, owner_id FROM groups WHERE id = $1`, [groupId]);
    const groupRow = groupRes.rows[0];
    if (!groupRow) throw new ApiError("NOT_FOUND", "Group not found");

    if (groupRow.visibility === "PRIVATE") {
      // No leak: a private group the caller cannot see is NOT_FOUND,
      // never FORBIDDEN. The owner and approved members may report.
      // B02c §5 rule 5: a REVOKED member — or a member with any
      // participation row (e.g. withdrawn) — may still report. Abuse
      // reporting is a safety channel, not a commercial action, and
      // revocation must never be usable to silence a member who wants
      // to report the organizer. A stranger with no membership and no
      // participation still gets NOT_FOUND.
      const authorized =
        actor?.userId === groupRow.owner_id ||
        (actor?.userId
          ? (
              await client.query<{ n: string }>(
                `SELECT COUNT(*) AS n FROM group_memberships
                  WHERE group_id = $1 AND user_id = $2
                    AND status IN ('APPROVED', 'REVOKED')`,
                [groupId, actor.userId],
              )
            ).rows[0].n !== "0" ||
            (
              await client.query<{ n: string }>(
                `SELECT COUNT(*) AS n FROM participations
                  WHERE group_id = $1 AND user_id = $2`,
                [groupId, actor.userId],
              )
            ).rows[0].n !== "0"
          : false);
      if (!authorized) throw new ApiError("NOT_FOUND", "Group not found");
    }
    // PUBLIC_LINK groups are reportable whatever the moderation state:
    // a SUSPENDED group stays reportable (neutral entry).

    const idem = await checkIdempotency(client, {
      actorId,
      command: "groups.report",
      key,
      requestHash,
    });
    if (idem.kind === "replay") {
      if (!idem.resultResourceId) {
        throw new ApiError("INTERNAL", "Idempotency record is missing its result");
      }
      return { reportId: idem.resultResourceId };
    }

    // B02 repair (usability): an accidental double-submit with a FRESH
    // idempotency key (double-click before the first response lands, or
    // a retry that regenerates the key — apiFetch used to mint a new
    // UUID per call) used to create two identical rows, which the live
    // B01 acceptance observed. An authenticated reporter gets at most
    // one report per (group, reason, details) per 24h; a repeat returns
    // the original report id, and the new key is recorded against it so
    // a later replay of that key is consistent too. This runs inside
    // the group lock, so concurrent double-submits serialize and the
    // second sees the first's committed row.
    // Anonymous reporters have no stable identity to dedupe on
    // (reporter_id NULL — two different anonymous reporters are
    // indistinguishable), so they rely on the idempotency key alone;
    // the form now sends one stable key per form instead of a fresh
    // UUID per call (see ReportForm). No schema change is needed.
    if (actor?.userId) {
      const dup = await client.query<{ id: string }>(
        `SELECT id FROM abuse_reports
          WHERE group_id = $1 AND reporter_id = $2 AND reason_code = $3
            AND details IS NOT DISTINCT FROM $4
            AND created_at >= clock_timestamp() - interval '24 hours'
          ORDER BY created_at DESC LIMIT 1`,
        [groupId, actor.userId, body.reasonCode, body.details ?? null],
      );
      const existing = dup.rows[0];
      if (existing) {
        await recordIdempotency(client, {
          actorId,
          command: "groups.report",
          key,
          requestHash,
          resultCode: "201",
          resultResourceId: existing.id,
        });
        return { reportId: existing.id };
      }
    }

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO abuse_reports (group_id, reporter_id, reason_code, details)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [groupId, actor?.userId ?? null, body.reasonCode, body.details ?? null],
    );
    const reportId = inserted.rows[0].id;

    // Audit: reason CODE only — details may contain user text/PII and
    // are never copied into the audit trail.
    await writeAudit(client, {
      groupId,
      actorId: actor?.userId ?? null,
      action: "report.submitted",
      entityType: "abuse_reports",
      entityId: reportId,
      safeAfter: { reasonCode: body.reasonCode, state: "OPEN" },
      reasonCode: body.reasonCode,
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: actor?.userId ? pseudonymousActorId(actor.userId) : null,
      eventName: "report_created",
      dedupeKey: `report_created:${reportId}`,
      safeProperties: { reasonCode: body.reasonCode },
    });
    await recordIdempotency(client, {
      actorId,
      command: "groups.report",
      key,
      requestHash,
      resultCode: "201",
      resultResourceId: reportId,
    });
    return { reportId };
  });
}

/**
 * Admin report queue — cursor pagination on (created_at desc, id),
 * optional state filter. Minimal fields per adminReportDtoSchema; the
 * reporter identity is NEVER exposed (the DTO has no reporter field).
 */
export async function listReports(
  actor: Actor,
  params: PageParams,
  state?: string,
): Promise<{ data: AdminReportDto[]; page: { nextCursor: string | null } }> {
  requireAdminActor(actor);
  if (state !== undefined && !(REPORT_STATES as readonly string[]).includes(state)) {
    throw new ApiError("VALIDATION", "state must be one of OPEN, REVIEWING, RESOLVED, DISMISSED");
  }
  const pool = getPool();
  const res = await pool.query<ReportRow>(
    `SELECT r.id, r.group_id, g.public_slug AS group_slug, r.reason_code,
            r.details, r.state, r.created_at, r.reviewed_by, r.resolution, r.resolved_at
       FROM abuse_reports r
       LEFT JOIN groups g ON g.id = r.group_id
      WHERE ($1::report_state IS NULL OR r.state = $1::report_state)
        AND ($2::timestamptz IS NULL OR r.created_at < $2
             OR (r.created_at = $2 AND r.id < $3))
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT $4`,
    [
      state ?? null,
      params.cursor ? params.cursor.createdAt : null,
      params.cursor ? params.cursor.id : null,
      params.limit + 1,
    ],
  );
  const { items, nextCursor } = paginateRows(
    res.rows.map((row) => ({ ...row, createdAt: row.created_at })),
    params.limit,
  );
  return { data: items.map(toAdminReportDto), page: { nextCursor } };
}

/** Open-report count for the /admin summary. Admin only. */
export async function countOpenReports(actor: Actor): Promise<number> {
  requireAdminActor(actor);
  const pool = getPool();
  const res = await pool.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM abuse_reports WHERE state = 'OPEN'`,
  );
  return Number(res.rows[0].n);
}

/**
 * Review a report. Only OPEN or REVIEWING reports can be reviewed;
 * the resolution (RESOLVED/DISMISSED) and the admin's reason are
 * recorded, with reviewed_by and resolved_at. A replay returns the
 * stored (already reviewed) DTO.
 */
export async function reviewReport(
  actor: Actor,
  reportId: string,
  body: z.infer<typeof adminReviewReportSchema>,
  key: string,
): Promise<AdminReportDto> {
  requireAdminActor(actor);
  const actorId = actor.userId as string;
  const requestHash = canonicalBodyHash({ ...body, reportId });
  return withTransaction(async (client) => {
    // Lock the report row FIRST, on its own table: PostgreSQL rejects
    // FOR UPDATE on a query with a LEFT JOIN ("FOR UPDATE cannot be
    // applied to the nullable side of an outer join"). The group slug
    // is display-only, so it is fetched unlocked right after.
    const locked = await client.query<{ id: string; state: string; group_id: string }>(
      `SELECT id, state, group_id FROM abuse_reports WHERE id = $1 FOR UPDATE`,
      [reportId],
    );
    const row = locked.rows[0];
    if (!row) throw new ApiError("NOT_FOUND", "Report not found");
    const display = await client.query<{ group_slug: string | null }>(
      `SELECT g.public_slug AS group_slug FROM groups g WHERE g.id = $1`,
      [row.group_id],
    );
    const groupSlug = display.rows[0]?.group_slug ?? null;

    const idem = await checkIdempotency(client, {
      actorId,
      command: "admin.reports.review",
      key,
      requestHash,
    });
    if (idem.kind === "replay") {
      // Re-fetch the (already reviewed) row so the replay returns the
      // stored outcome, not the pre-review snapshot.
      const fresh = await client.query<ReportRow>(
        `SELECT r.id, r.group_id, g.public_slug AS group_slug, r.reason_code,
                r.details, r.state, r.created_at, r.reviewed_by, r.resolution, r.resolved_at
           FROM abuse_reports r
           LEFT JOIN groups g ON g.id = r.group_id
          WHERE r.id = $1`,
        [reportId],
      );
      return toAdminReportDto(fresh.rows[0]);
    }

    if (row.state !== "OPEN" && row.state !== "REVIEWING") {
      throw new ApiError("INVALID_STATE", "Only an OPEN or REVIEWING report can be reviewed");
    }
    const updated = await client.query<ReportRow>(
      `UPDATE abuse_reports
          SET state = $2, reviewed_by = $3, resolution = $4, resolved_at = clock_timestamp()
        WHERE id = $1
      RETURNING id, group_id, $5::text AS group_slug, reason_code, details, state,
                created_at, reviewed_by, resolution, resolved_at`,
      [reportId, body.resolution, actorId, body.reason, groupSlug],
    );
    await writeAudit(client, {
      groupId: row.group_id,
      actorId,
      action: "report.reviewed",
      entityType: "abuse_reports",
      entityId: reportId,
      safeBefore: { state: row.state },
      safeAfter: { state: body.resolution },
      reasonCode: body.resolution,
    });
    await recordIdempotency(client, {
      actorId,
      command: "admin.reports.review",
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: reportId,
    });
    return toAdminReportDto(updated.rows[0]);
  });
}

/**
 * Suspend a group. The group row is locked first; moderation flips to
 * SUSPENDED while the lifecycle is left untouched and no history is
 * deleted. Suspended groups block commercial writes (workstream A's
 * services check commercialWritesAllowed under the lock) but keep
 * agreement reads, reporting, and prior-receipt recording available.
 */
export async function suspendGroup(
  actor: Actor,
  groupId: string,
  body: z.infer<typeof adminSuspendGroupSchema>,
  key: string,
): Promise<void> {
  requireAdminActor(actor);
  const actorId = actor.userId as string;
  const requestHash = canonicalBodyHash({ ...body, groupId });
  await withLockedGroup(groupId, async (client, group) => {
    const idem = await checkIdempotency(client, {
      actorId,
      command: "admin.groups.suspend",
      key,
      requestHash,
    });
    if (idem.kind === "replay") return;
    if (group.moderation === "SUSPENDED") {
      throw new ApiError("INVALID_STATE", "Group is already suspended");
    }
    await client.query(`UPDATE groups SET moderation = 'SUSPENDED' WHERE id = $1`, [groupId]);
    await writeAudit(client, {
      groupId,
      actorId,
      action: "group.suspended",
      entityType: "groups",
      entityId: groupId,
      safeBefore: { moderation: group.moderation },
      safeAfter: { moderation: "SUSPENDED" },
      reasonCode: body.reason,
    });
    await recordIdempotency(client, {
      actorId,
      command: "admin.groups.suspend",
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: groupId,
    });
  });
}

/**
 * Resume a suspended group. SUSPENDED → ACTIVE only; the collection
 * deadline (and every other agreement field) is NOT extended or
 * changed — resuming restores the group exactly as it was.
 */
export async function resumeGroup(
  actor: Actor,
  groupId: string,
  body: z.infer<typeof adminResumeGroupSchema>,
  key: string,
): Promise<void> {
  requireAdminActor(actor);
  const actorId = actor.userId as string;
  const requestHash = canonicalBodyHash({ ...body, groupId });
  await withLockedGroup(groupId, async (client, group) => {
    const idem = await checkIdempotency(client, {
      actorId,
      command: "admin.groups.resume",
      key,
      requestHash,
    });
    if (idem.kind === "replay") return;
    if (group.moderation !== "SUSPENDED") {
      throw new ApiError("INVALID_STATE", "Only a suspended group can be resumed");
    }
    await client.query(`UPDATE groups SET moderation = 'ACTIVE' WHERE id = $1`, [groupId]);
    await writeAudit(client, {
      groupId,
      actorId,
      action: "group.resumed",
      entityType: "groups",
      entityId: groupId,
      safeBefore: { moderation: "SUSPENDED" },
      safeAfter: { moderation: "ACTIVE" },
      reasonCode: body.reason,
    });
    await recordIdempotency(client, {
      actorId,
      command: "admin.groups.resume",
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: groupId,
    });
  });
}
