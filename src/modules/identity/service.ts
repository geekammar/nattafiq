/**
 * Identity service — admin user suspension.
 *
 * Source: Technical Design §2/§6, Security §9.
 *
 * Suspending a user sets users.suspended_at; from then on
 * requireVerifiedActor rejects the user on every sensitive request
 * (local deny — the enforcement does not depend on the provider).
 * Provider sessions are revoked after the suspension commits, via the
 * auth adapter: revokeSessions takes the provider user id, so the
 * service looks the target's issuer + auth_subject up first and only
 * calls the provider when the issuer is "clerk" (the only issuer with
 * provider sessions; fixture/test issuers have none to revoke).
 * Revocation runs AFTER the commit and is best-effort: a provider
 * failure is logged server-side and never undoes the local deny.
 */
import { z } from "zod";
import { adminSuspendUserSchema } from "@/shared/contracts";
import { ApiError } from "@/shared/errors";
import { requireAdminActor, type Actor } from "@/infra/auth/adapter";
import { writeAudit } from "@/infra/audit";
import { withTransaction } from "@/infra/db/transactions";
import { canonicalBodyHash, checkIdempotency, recordIdempotency } from "@/infra/idempotency";

export async function suspendUser(
  actor: Actor,
  userId: string,
  body: z.infer<typeof adminSuspendUserSchema>,
  key: string,
): Promise<void> {
  requireAdminActor(actor);
  const actorId = actor.userId as string;
  if (actorId === userId) {
    throw new ApiError("FORBIDDEN", "An admin cannot suspend their own account");
  }
  const requestHash = canonicalBodyHash({ ...body, userId });

  const target = await withTransaction(
    async (client): Promise<{ issuer: string; authSubject: string }> => {
      const res = await client.query<{
        issuer: string;
        auth_subject: string;
        suspended_at: Date | null;
      }>(
        `SELECT issuer, auth_subject, suspended_at FROM users WHERE id = $1 FOR UPDATE`,
        [userId],
      );
      const row = res.rows[0];
      if (!row) throw new ApiError("NOT_FOUND", "User not found");

      const idem = await checkIdempotency(client, {
        actorId,
        command: "admin.users.suspend",
        key,
        requestHash,
      });
      const targetRow = { issuer: row.issuer, authSubject: row.auth_subject };
      if (idem.kind === "replay") return targetRow;
      if (row.suspended_at) {
        throw new ApiError("INVALID_STATE", "User is already suspended");
      }
      await client.query(
        `UPDATE users SET suspended_at = clock_timestamp() WHERE id = $1`,
        [userId],
      );
      await writeAudit(client, {
        groupId: null,
        actorId,
        action: "user.suspended",
        entityType: "users",
        entityId: userId,
        safeBefore: { suspended: false },
        safeAfter: { suspended: true },
        reasonCode: body.reason,
      });
      await recordIdempotency(client, {
        actorId,
        command: "admin.users.suspend",
        key,
        requestHash,
        resultCode: "200",
        resultResourceId: userId,
      });
      return targetRow;
    },
  );

  // Provider revocation AFTER the local deny is committed. Only the
  // Clerk issuer has provider sessions; fixture/test issuers have none.
  if (target.issuer === "clerk") {
    try {
      const { getAuthAdapter } = await import("@/infra/auth");
      await getAuthAdapter().revokeSessions(target.authSubject);
    } catch (err) {
      // Never undo a committed suspension because the provider call
      // failed; log the message server-side only.
      console.error(
        "[identity] session revocation failed after suspension:",
        err instanceof Error ? err.message : "unknown",
      );
    }
  }
}
