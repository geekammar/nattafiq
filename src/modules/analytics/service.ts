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
import {
  analyticsSummaryDtoSchema,
  founderConsoleSummaryDtoSchema,
  FUNNEL_EVENT_NAMES,
  type FunnelEventName,
} from "@/shared/contracts";

type AnalyticsSummaryDto = z.infer<typeof analyticsSummaryDtoSchema>;
export type FounderConsoleSummaryDto = z.infer<typeof founderConsoleSummaryDtoSchema>;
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
    funnel_group_views: string;
    funnel_join_intents: string;
    funnel_auth_started: string;
    funnel_auth_completed: string;
    funnel_reservations_completed: string;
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
       (SELECT COUNT(*) FROM product_events WHERE event_name = 'threshold_reached') AS threshold_reached,
       (SELECT COUNT(*) FROM product_events WHERE event_name = 'group_viewed') AS funnel_group_views,
       (SELECT COUNT(*) FROM product_events WHERE event_name = 'join_intent') AS funnel_join_intents,
       (SELECT COUNT(*) FROM product_events WHERE event_name = 'auth_started') AS funnel_auth_started,
       (SELECT COUNT(*) FROM product_events WHERE event_name = 'auth_completed') AS funnel_auth_completed,
       (SELECT COUNT(*) FROM product_events WHERE event_name = 'reservation_created') AS funnel_reservations_completed`,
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
    funnelGroupViews: Number(row.funnel_group_views),
    funnelJoinIntents: Number(row.funnel_join_intents),
    funnelAuthStarted: Number(row.funnel_auth_started),
    funnelAuthCompleted: Number(row.funnel_auth_completed),
    funnelReservationsCompleted: Number(row.funnel_reservations_completed),
  });
}

/**
 * Frictionless-auth funnel event (B02 closure §8, C21) — the client
 * half of the funnel. The reservation step is NOT recorded here: it
 * is the existing server-side `reservation_created` product event
 * emitted inside the join transaction, so it can never be faked,
 * duplicated, or lost by a client that closes the tab mid-join.
 *
 * Privacy: the event carries no quantity, no identity, no token and
 * no personal data — only the event name + group id; the actor is
 * stored as a sha256 pseudonym (or null for guests), exactly like
 * share_clicked. Dedupe is per event + group + pseudonymous actor
 * (or "anon") + UTC day, so refreshes and double-fires cannot
 * inflate the funnel.
 *
 * Scope: public ACTIVE groups only, like share-intent. A funnel event
 * for an unknown, private or suspended group is NOT_FOUND — the
 * endpoint must not leak whether such a group exists.
 */
export async function recordFunnelEvent(
  groupId: string,
  eventName: FunnelEventName,
  actor: Actor | null,
): Promise<void> {
  if (!(FUNNEL_EVENT_NAMES as readonly string[]).includes(eventName)) {
    throw new ApiError("VALIDATION", "event is not supported");
  }
  const pool = getPool();
  const groupRes = await pool.query<{ visibility: string; moderation: string }>(
    `SELECT visibility, moderation FROM groups WHERE id = $1`,
    [groupId],
  );
  const group = groupRes.rows[0];
  if (!group || group.visibility !== "PUBLIC_LINK" || group.moderation !== "ACTIVE") {
    throw new ApiError("NOT_FOUND", "Group not found");
  }

  const day = new Date().toISOString().slice(0, 10);
  const actorKey = actor?.userId ? pseudonymousActorId(actor.userId) : "anon";
  await withTransaction(async (client) => {
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: actor?.userId ? pseudonymousActorId(actor.userId) : null,
      eventName,
      dedupeKey: `funnel:${eventName}:${groupId}:${actorKey}:${day}`,
      safeProperties: {},
    });
  });
}

/* ------------------------------------------------ founder console (B02 D) */

/**
 * Founder console summary — Workstream D (B02), owned by
 * modules/analytics per the endpoint manifest (GET /admin/console).
 *
 * Admin-only aggregations over existing tables + product_events. No new
 * tables. No PII, no per-user data — counts and monthly cohort
 * conversion only. Admin access is enforced by the CALLER
 * (requireAdmin: verified + allowlisted + real MFA + recent
 * re-verification) — the API route and the /admin/console page both
 * enforce it before calling here, mirroring getFounderSummary.
 *
 * Cohorts are YYYY-MM creation months; each stage counts the groups of
 * that cohort that reached it, derived from current state.
 */
export async function getFounderConsole(): Promise<FounderConsoleSummaryDto> {
  const pool = getPool();
  const counts = await pool.query<{
    published_groups: string;
    reservations: string;
    final_confirmations: string;
    executed_orders: string;
    completed_purchases: string;
    open_reports: string;
    overdue_fulfillment: string;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM groups WHERE lifecycle <> 'DRAFT') AS published_groups,
       (SELECT COUNT(*) FROM participations
         WHERE state IN ('RESERVED', 'CONFIRMED', 'ORDERED')) AS reservations,
       (SELECT COUNT(*) FROM participations WHERE state = 'CONFIRMED') AS final_confirmations,
       (SELECT COUNT(*) FROM fulfillment_orders) AS executed_orders,
       (SELECT COUNT(*) FROM fulfillment_items WHERE state = 'RECEIVED') AS completed_purchases,
       (SELECT COUNT(*) FROM abuse_reports WHERE state = 'OPEN') AS open_reports,
       (SELECT COUNT(*) FROM groups
         WHERE lifecycle IN ('ORDERED', 'FULFILLING')
           AND fulfillment_due_at IS NOT NULL AND fulfillment_due_at < now()) AS overdue_fulfillment`,
  );
  const c = counts.rows[0];

  // Groups requiring attention (count only — the DTO carries no
  // per-group list): CONFIRMING with confirmed units below the minimum;
  // OPEN rounds expiring within 24h; ORDERED/FULFILLING past due.
  const attention = await pool.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM groups g
      WHERE (g.lifecycle = 'CONFIRMING'
               AND COALESCE((
                 SELECT SUM(p.quantity) FROM participations p
                  WHERE p.group_id = g.id AND p.state = 'CONFIRMED'), 0) < g.min_units)
         OR EXISTS (
               SELECT 1 FROM confirmation_rounds cr
                WHERE cr.group_id = g.id AND cr.status = 'OPEN'
                  AND cr.deadline < now() + interval '24 hours')
         OR (g.lifecycle IN ('ORDERED', 'FULFILLING')
               AND g.fulfillment_due_at IS NOT NULL AND g.fulfillment_due_at < now())`,
  );

  // Monthly cohort conversion, derived from current state.
  const cohorts = await pool.query<{
    cohort: string;
    groups_published: string;
    reservations: string;
    confirmations: string;
    orders_executed: string;
    groups_completed: string;
  }>(
    `SELECT to_char(date_trunc('month', g.created_at), 'YYYY-MM') AS cohort,
            COUNT(*) FILTER (WHERE g.lifecycle <> 'DRAFT') AS groups_published,
            COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM participations p WHERE p.group_id = g.id
                AND p.state IN ('RESERVED', 'CONFIRMED', 'ORDERED'))) AS reservations,
            COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM participations p WHERE p.group_id = g.id
                AND p.state = 'CONFIRMED')) AS confirmations,
            COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM fulfillment_orders o WHERE o.group_id = g.id)) AS orders_executed,
            COUNT(*) FILTER (WHERE g.lifecycle = 'COMPLETED') AS groups_completed
       FROM groups g
      GROUP BY cohort
      ORDER BY cohort DESC`,
  );

  return founderConsoleSummaryDtoSchema.parse({
    publishedGroups: Number(c.published_groups),
    reservations: Number(c.reservations),
    finalConfirmations: Number(c.final_confirmations),
    executedOrders: Number(c.executed_orders),
    completedPurchases: Number(c.completed_purchases),
    groupsRequiringAttention: Number(attention.rows[0].n),
    openReports: Number(c.open_reports),
    overdueFulfillment: Number(c.overdue_fulfillment),
    conversionByCohort: cohorts.rows.map((row) => ({
      cohort: row.cohort,
      groupsPublished: Number(row.groups_published),
      reservations: Number(row.reservations),
      confirmations: Number(row.confirmations),
      ordersExecuted: Number(row.orders_executed),
      groupsCompleted: Number(row.groups_completed),
    })),
  });
}
