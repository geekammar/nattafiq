/**
 * Analytics service — share intent + founder summary.
 *
 * Source: Product Strategy §10, Technical Design §12,
 * docs/CONTRADICTIONS.md C14.
 *
 *  - recordShareIntent records a deduplicated `share_clicked` product
 *    event. A share intent is analytics ONLY: it is never proof of
 *    delivery, it changes no business state, and it carries no PII,
 *    no tokens, and no business state — only the channel.
 *  - No rate limit on share-intent (deliberate): the event is
 *    deduplicated per group + channel + UTC day, so a share-spam flood
 *    cannot inflate the count; a rate limiter would add nothing.
 *  - getFounderSummary returns counts ONLY (no per-user data, no PII).
 *    It takes no actor by design (exact B01 signature): admin access
 *    is enforced by the CALLER — the /admin page, which requires Clerk
 *    step-up + requireAdmin before calling it server-side. This
 *    function is never exposed as an API route.
 */
import { z } from "zod";
import { ApiError } from "@/shared/errors";
import { analyticsSummaryDtoSchema } from "@/shared/contracts";

type AnalyticsSummaryDto = z.infer<typeof analyticsSummaryDtoSchema>;
import type { Actor } from "@/infra/auth/adapter";
import { writeProductEvent, pseudonymousActorId } from "@/infra/audit";
import { getPool } from "@/infra/db/client";
import { withTransaction } from "@/infra/db/transactions";

const SHARE_CHANNELS = ["WHATSAPP", "TELEGRAM", "COPY", "SYSTEM_SHARE", "OTHER"] as const;

export async function recordShareIntent(
  groupId: string,
  channel: string,
  actor: Actor | null,
): Promise<void> {
  if (!(SHARE_CHANNELS as readonly string[]).includes(channel)) {
    throw new ApiError("VALIDATION", "channel is not supported");
  }
  const pool = getPool();
  const groupRes = await pool.query<{ visibility: string; moderation: string }>(
    `SELECT visibility, moderation FROM groups WHERE id = $1`,
    [groupId],
  );
  const group = groupRes.rows[0];
  // Unknown, private, or suspended groups are all NOT_FOUND: a
  // share-intent for a private group from a non-member must not leak
  // the group's existence, and a suspended group takes no new intents.
  if (!group || group.visibility !== "PUBLIC_LINK" || group.moderation !== "ACTIVE") {
    throw new ApiError("NOT_FOUND", "Group not found");
  }

  // One event per group + channel per UTC day (dedupe key) — a flood
  // of repeat shares cannot inflate the count.
  const day = new Date().toISOString().slice(0, 10);
  await withTransaction(async (client) => {
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: actor?.userId ? pseudonymousActorId(actor.userId) : null,
      eventName: "share_clicked",
      dedupeKey: `share_clicked:${groupId}:${channel}:${day}`,
      safeProperties: { channel },
    });
  });
}

export async function getFounderSummary(): Promise<AnalyticsSummaryDto> {
  const pool = getPool();
  const res = await pool.query<{
    groups_created: string;
    groups_published: string;
    reservations_created: string;
    reservations_cancelled: string;
    share_intents: string;
    reports_created: string;
    groups_suspended: string;
    threshold_reached: string;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM groups) AS groups_created,
       (SELECT COUNT(*) FROM groups WHERE lifecycle <> 'DRAFT') AS groups_published,
       (SELECT COUNT(*) FROM participations
         WHERE state IN ('RESERVED', 'CONFIRMED', 'ORDERED')) AS reservations_created,
       (SELECT COUNT(*) FROM participations WHERE state = 'CANCELLED') AS reservations_cancelled,
       (SELECT COUNT(*) FROM product_events WHERE event_name = 'share_clicked') AS share_intents,
       (SELECT COUNT(*) FROM abuse_reports) AS reports_created,
       (SELECT COUNT(*) FROM groups WHERE moderation = 'SUSPENDED') AS groups_suspended,
       (SELECT COUNT(*) FROM product_events WHERE event_name = 'threshold_reached') AS threshold_reached`,
  );
  const row = res.rows[0];
  // Counts only — no per-user data, no PII. Reservation counts are
  // derived from current participation state (B01): RESERVED /
  // CONFIRMED / ORDERED participations hold a reservation; CANCELLED
  // ones held one. INTERESTED / WAITLISTED / PENDING_APPROVAL never
  // reserved, so they are not counted here.
  return analyticsSummaryDtoSchema.parse({
    groupsCreated: Number(row.groups_created),
    groupsPublished: Number(row.groups_published),
    reservationsCreated: Number(row.reservations_created),
    reservationsCancelled: Number(row.reservations_cancelled),
    shareIntents: Number(row.share_intents),
    reportsCreated: Number(row.reports_created),
    groupsSuspended: Number(row.groups_suspended),
    thresholdReached: Number(row.threshold_reached),
  });
}
