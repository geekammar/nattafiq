/**
 * Notification service — Workstream D (B02).
 *
 * Outbox pattern (briefing §5): the notification RECORD is written in
 * the SAME transaction as the business write, and is only ever read or
 * delivered AFTER that transaction commits. No network call happens
 * inside a transaction, and no notification is ever "sent" from inside
 * an uncommitted transaction.
 *
 *  - createNotificationInTx: the single writer. INSERT ... ON CONFLICT
 *    (dedupe_key) DO NOTHING — a replayed command can never duplicate
 *    a notification. Validates the event type and the deep link.
 *  - notifyGroupMembersInTx: fan-out to the group's participants
 *    (states chosen by the caller) and optionally the organizer.
 *  - Reads are always user-scoped server-side: every query filters by
 *    the actor's own user id. A user can never read another user's
 *    notification (NOT_FOUND, never a leak).
 *  - Push subscriptions are user-scoped storage only. Delivery is
 *    PENDING (see docs/b02-notifications-web-push.md): no VAPID keys
 *    are configured in any environment and no push sender is wired —
 *    nothing here claims a push was sent. revokePushEndpoint() is the
 *    expired-endpoint cleanup hook (410/404 → revoked).
 *
 * Trigger map — every event below is wired into the owning service's
 * transaction, next to its writeProductEvent / writeAudit call:
 *   confirmation round opened        -> CONFIRMATION_OPENED (all RESERVED/CONFIRMED)
 *   confirmation deadline approaching-> CONFIRMATION_DEADLINE_SOON (RESERVED members, when a
 *                                      round opens with a deadline within 24h; in-app only,
 *                                      no scheduler exists on Vercel Hobby — see the doc)
 *   order executed                    -> ORDER_EXECUTED (selected ORDERED members + organizer)
 *   payment report acknowledged       -> PAYMENT_ACKNOWLEDGED (the reporting member)
 *   fulfillment / collection ready    -> FULFILLMENT_READY (selected members, at start-fulfillment)
 *   delivery issue reported           -> DELIVERY_ISSUE (the affected member + organizer)
 *   delivery issue resolved           -> DELIVERY_ISSUE (organizer only; the member recorded
 *                                      their own outcome)
 * Triggers already wired in this worktree (B01 services):
 *   membership approved               -> MEMBERSHIP_APPROVED
 *   waitlist promotion                -> WAITLIST_PROMOTED
 *   new offer published               -> FINAL_OFFER_AVAILABLE / OFFER_CHANGED
 *   minimum quantity reached          -> MINIMUM_REACHED
 *   group cancelled                   -> GROUP_CANCELLED
 */
import type { PoolClient } from "pg";
import { z } from "zod";
import { ApiError } from "@/shared/errors";
import {
  createPushSubscriptionSchema,
  invitationListItemDtoSchema,
  notificationDtoSchema,
} from "@/shared/contracts";
import { requireVerifiedActor, type Actor } from "@/infra/auth/adapter";
import { getPool } from "@/infra/db/client";
import { checkRateLimit, RATE_LIMITS } from "@/infra/rate-limit";
import { paginateRows, type PageParams } from "@/shared/pagination";
import {
  NOTIFICATION_COPY,
  buildSafePushPayload,
  isNotificationEvent,
  isSafeDeepLink,
  notificationDedupeKey,
  type NotificationEventType,
} from "./index";

export type { NotificationEventType };

/** One notification as its owner sees it (the integrator's contracts
 *  export the schema only — the DTO type lives next to its users). */
export type NotificationDto = z.infer<typeof notificationDtoSchema>;

/** A push subscription as its owner sees it — keys are NEVER returned.
 *  (The integrator's contracts carry the create schema only; the DTO
 *  shape is defined here, next to the only code that builds it.) */
export interface PushSubscriptionDto {
  id: string;
  endpoint: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** Invitation list row — the integrator's canonical DTO shape. */
export type InvitationListItem = z.infer<typeof invitationListItemDtoSchema>;

export interface CreateNotificationInput {
  userId: string;
  eventType: NotificationEventType;
  /** Stable entity id for the dedupe key (group, participation or round). */
  entityId: string;
  groupId?: string | null;
  participationId?: string | null;
  /** Overrides the catalogue copy (still validated: no digits allowed). */
  title?: string;
  body?: string;
  deepLink?: string | null;
}

interface NotificationRow {
  id: string;
  user_id: string;
  event_type: string;
  group_id: string | null;
  participation_id: string | null;
  dedupe_key: string;
  title: string;
  body: string;
  deep_link: string | null;
  read_at: Date | null;
  created_at: Date;
}

function toNotificationDto(row: NotificationRow): NotificationDto {
  return notificationDtoSchema.parse({
    id: row.id,
    eventType: row.event_type,
    groupId: row.group_id,
    participationId: row.participation_id,
    title: row.title,
    body: row.body,
    deepLink: row.deep_link,
    readAt: row.read_at ? row.read_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  });
}

/**
 * Write one notification inside the caller's transaction. Returns the
 * row, or null when the dedupe key already existed (replay / duplicate
 * trigger). Throws VALIDATION on a bad event type or unsafe deep link.
 * Never performs network I/O.
 */
export async function createNotificationInTx(
  client: PoolClient,
  input: CreateNotificationInput,
): Promise<NotificationDto | null> {
  if (!isNotificationEvent(input.eventType)) {
    throw new ApiError("VALIDATION", "eventType is not supported");
  }
  if (!input.userId || input.userId.trim() === "") {
    throw new ApiError("VALIDATION", "userId is required");
  }
  if (!input.entityId || input.entityId.trim() === "") {
    throw new ApiError("VALIDATION", "entityId is required");
  }
  if (input.deepLink !== undefined && input.deepLink !== null && !isSafeDeepLink(input.deepLink)) {
    throw new ApiError("VALIDATION", "deepLink is not a safe internal link");
  }
  const copy = NOTIFICATION_COPY[input.eventType];
  const title = input.title ?? copy.title;
  const body = input.body ?? copy.body;
  // Notification bodies never carry amounts: reject digit-bearing
  // overrides outright (the catalogue copy contains no digits).
  if (/\d/.test(title) || /\d/.test(body)) {
    throw new ApiError("VALIDATION", "notification text must not contain amounts or numbers");
  }
  const dedupeKey = notificationDedupeKey(input.eventType, input.userId, input.entityId);
  const res = await client.query<NotificationRow>(
    `INSERT INTO notifications
       (user_id, event_type, group_id, participation_id, dedupe_key, title, body, deep_link)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id, user_id, event_type, group_id, participation_id, dedupe_key,
               title, body, deep_link, read_at, created_at`,
    [
      input.userId,
      input.eventType,
      input.groupId ?? null,
      input.participationId ?? null,
      dedupeKey,
      title,
      body,
      input.deepLink ?? null,
    ],
  );
  const row = res.rows[0];
  return row ? toNotificationDto(row) : null;
}

export interface FanOutInput {
  groupId: string;
  eventType: NotificationEventType;
  /** Entity id for the dedupe key — defaults to the group id. */
  entityId?: string;
  deepLink: string | null;
  /** Participation states to notify (default: RESERVED + CONFIRMED). */
  recipientStates?: string[];
  includeOrganizer?: boolean;
}

/**
 * Fan-out inside the caller's transaction: one notification per
 * distinct participant in the given states (+ the organizer when
 * asked). Each insert is deduped by its own dedupe key, so a replayed
 * business command notifies nobody twice.
 */
export async function notifyGroupMembersInTx(
  client: PoolClient,
  input: FanOutInput,
): Promise<number> {
  const states = input.recipientStates ?? ["RESERVED", "CONFIRMED"];
  const entityId = input.entityId ?? input.groupId;
  const recipients = await client.query<{ user_id: string }>(
    `SELECT DISTINCT user_id FROM participations
      WHERE group_id = $1 AND state = ANY($2::participation_state[])`,
    [input.groupId, states],
  );
  let created = 0;
  for (const r of recipients.rows) {
    const made = await createNotificationInTx(client, {
      userId: r.user_id,
      eventType: input.eventType,
      entityId,
      groupId: input.groupId,
      deepLink: input.deepLink,
    });
    if (made) created += 1;
  }
  if (input.includeOrganizer) {
    const owner = await client.query<{ owner_id: string }>(
      `SELECT owner_id FROM groups WHERE id = $1`,
      [input.groupId],
    );
    const ownerId = owner.rows[0]?.owner_id;
    if (ownerId) {
      const made = await createNotificationInTx(client, {
        userId: ownerId,
        eventType: input.eventType,
        entityId,
        groupId: input.groupId,
        deepLink: input.deepLink,
      });
      if (made) created += 1;
    }
  }
  return created;
}

/* ------------------------------------------------------------ reads */

export interface NotificationListResult {
  data: NotificationDto[];
  page: { nextCursor: string | null; unreadCount: number };
}

export async function listNotifications(
  actor: Actor,
  params: PageParams,
): Promise<NotificationListResult> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const unread = await pool.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
    [verified.userId as string],
  );
  const res = await pool.query<NotificationRow>(
    `SELECT id, user_id, event_type, group_id, participation_id, dedupe_key,
            title, body, deep_link, read_at, created_at
       FROM notifications
      WHERE user_id = $1
        AND ($2::timestamptz IS NULL OR created_at < $2
             OR (created_at = $2 AND id < $3))
      ORDER BY created_at DESC, id DESC
      LIMIT $4`,
    [
      verified.userId as string,
      params.cursor ? params.cursor.createdAt : null,
      params.cursor ? params.cursor.id : null,
      params.limit + 1,
    ],
  );
  const { items, nextCursor } = paginateRows(
    res.rows.map((row) => ({ ...row, createdAt: row.created_at })),
    params.limit,
  );
  return {
    data: items.map(toNotificationDto),
    page: { nextCursor, unreadCount: Number(unread.rows[0].n) },
  };
}

export async function countUnreadNotifications(actor: Actor): Promise<number> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const res = await pool.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
    [verified.userId as string],
  );
  return Number(res.rows[0].n);
}

/** Own notification only — another user's id is NOT_FOUND, never a leak. */
export async function getNotification(actor: Actor, id: string): Promise<NotificationDto> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const res = await pool.query<NotificationRow>(
    `SELECT id, user_id, event_type, group_id, participation_id, dedupe_key,
            title, body, deep_link, read_at, created_at
       FROM notifications WHERE id = $1 AND user_id = $2`,
    [id, verified.userId as string],
  );
  const row = res.rows[0];
  if (!row) throw new ApiError("NOT_FOUND", "Notification not found");
  return toNotificationDto(row);
}

export async function markNotificationRead(actor: Actor, id: string): Promise<NotificationDto> {
  const verified = requireVerifiedActor(actor);
  const rate = await checkRateLimit(RATE_LIMITS.notificationReadPerAccount, verified.userId as string);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many read requests — try again later");
  }
  const pool = getPool();
  const res = await pool.query<NotificationRow>(
    `UPDATE notifications SET read_at = COALESCE(read_at, now())
      WHERE id = $1 AND user_id = $2
      RETURNING id, user_id, event_type, group_id, participation_id, dedupe_key,
                title, body, deep_link, read_at, created_at`,
    [id, verified.userId as string],
  );
  const row = res.rows[0];
  if (!row) throw new ApiError("NOT_FOUND", "Notification not found");
  return toNotificationDto(row);
}

export async function markAllNotificationsRead(actor: Actor): Promise<{ marked: number }> {
  const verified = requireVerifiedActor(actor);
  const rate = await checkRateLimit(RATE_LIMITS.notificationReadPerAccount, verified.userId as string);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many read requests — try again later");
  }
  const pool = getPool();
  const res = await pool.query<{ n: string }>(
    `WITH updated AS (
       UPDATE notifications SET read_at = now()
        WHERE user_id = $1 AND read_at IS NULL
        RETURNING id
     ) SELECT COUNT(*) AS n FROM updated`,
    [verified.userId as string],
  );
  return { marked: Number(res.rows[0].n) };
}

/* ------------------------------------------------------- push storage */

export interface PushConfigStatus {
  configured: boolean;
  /** Why delivery is unavailable when configured is false. */
  reason: string;
  hasPublicKey: boolean;
  hasPrivateKey: boolean;
  hasSubject: boolean;
}

/**
 * VAPID configuration state. No keys are configured in any environment
 * today (see docs/b02-notifications-web-push.md), so delivery is
 * PENDING — this function is the honest gate: nothing may claim a push
 * was sent while configured is false.
 */
export function getPushConfigStatus(): PushConfigStatus {
  const hasPublicKey = Boolean(process.env.VAPID_PUBLIC_KEY);
  const hasPrivateKey = Boolean(process.env.VAPID_PRIVATE_KEY);
  const hasSubject = Boolean(process.env.VAPID_SUBJECT);
  const configured = hasPublicKey && hasPrivateKey && hasSubject;
  return {
    configured,
    reason: configured
      ? "VAPID keys are configured"
      : "Web Push delivery is pending: no VAPID keys are configured (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT are unset), and no push sender is wired. Subscription storage and the opt-in UI work; no push is sent.",
    hasPublicKey,
    hasPrivateKey,
    hasSubject,
  };
}

type PushSubscriptionBody = z.infer<typeof createPushSubscriptionSchema>;

interface PushSubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

function toPushSubscriptionDto(row: PushSubscriptionRow): PushSubscriptionDto {
  return {
    id: row.id,
    endpoint: row.endpoint,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
    revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
  };
}

/**
 * Store (or re-activate) a push subscription for the actor. The
 * endpoint is globally unique: a re-subscribe with the same endpoint
 * from the same user revives it instead of duplicating it. Keys are
 * stored as given — they are public/secret key material for the push
 * service, never shown back (the DTO carries no keys).
 */
export async function createPushSubscription(
  actor: Actor,
  body: PushSubscriptionBody,
): Promise<PushSubscriptionDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const rate = await checkRateLimit(RATE_LIMITS.pushSubscriptionPerAccount, actorId);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many push subscription attempts — try again later");
  }
  const pool = getPool();
  const res = await pool.query<PushSubscriptionRow>(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (endpoint) DO UPDATE
       SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh,
           auth = EXCLUDED.auth, revoked_at = NULL, last_used_at = NULL
     RETURNING id, user_id, endpoint, p256dh, auth, created_at, last_used_at, revoked_at`,
    [actorId, body.endpoint, body.p256dh, body.auth],
  );
  return toPushSubscriptionDto(res.rows[0]);
}

export async function listPushSubscriptions(actor: Actor): Promise<PushSubscriptionDto[]> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const res = await pool.query<PushSubscriptionRow>(
    `SELECT id, user_id, endpoint, p256dh, auth, created_at, last_used_at, revoked_at
       FROM push_subscriptions WHERE user_id = $1 AND revoked_at IS NULL
      ORDER BY created_at DESC`,
    [verified.userId as string],
  );
  return res.rows.map(toPushSubscriptionDto);
}

/** Revoke one of the actor's own subscriptions (unsubscribe flow).
 *  Replay-safe: revoking an already-revoked subscription succeeds
 *  (204), so a retried DELETE is not an error. */
export async function revokePushSubscription(actor: Actor, id: string): Promise<void> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const owned = await pool.query<{ id: string }>(
    `SELECT id FROM push_subscriptions WHERE id = $1 AND user_id = $2`,
    [id, verified.userId as string],
  );
  if (owned.rows.length === 0) {
    throw new ApiError("NOT_FOUND", "Push subscription not found");
  }
  await pool.query(
    `UPDATE push_subscriptions SET revoked_at = COALESCE(revoked_at, now())
      WHERE id = $1 AND user_id = $2`,
    [id, verified.userId as string],
  );
}

/**
 * Expired-endpoint cleanup: a 410/404 from the push service means the
 * endpoint is gone — mark it revoked so it is never tried again.
 * Returns true when a row was revoked. (Called by the future sender;
 * no sender exists yet — see getPushConfigStatus.)
 */
export async function revokePushEndpoint(endpoint: string): Promise<boolean> {
  const pool = getPool();
  const res = await pool.query(
    `UPDATE push_subscriptions SET revoked_at = now()
      WHERE endpoint = $1 AND revoked_at IS NULL`,
    [endpoint],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * The payload a future sender would transmit for a notification: the
 * generic title/body + safe deep link only. Kept as a function (not a
 * sender) so the payload rule is testable while delivery is pending.
 */
export function pushPayloadForNotification(
  notification: NotificationDto,
): ReturnType<typeof buildSafePushPayload> {
  return buildSafePushPayload(notification.deepLink);
}

/* ------------------------------------------------- invitation listing */

export interface InvitationListResult {
  data: InvitationListItem[];
  page: { nextCursor: string | null };
}

/**
 * GET /groups/:id/invitations — organizer only. Returns metadata only
 * (id / groupId / created_at / expires_at / revoked_at). The token hash
 * is NEVER selected, let alone returned — tokens are shown once at
 * creation and can never be read back. Status (ACTIVE/REVOKED/EXPIRED)
 * is derived by the caller from revoked_at/expires_at.
 */
export async function listGroupInvitations(
  actor: Actor,
  groupId: string,
  params: PageParams,
): Promise<InvitationListResult> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const owner = await pool.query<{ owner_id: string }>(
    `SELECT owner_id FROM groups WHERE id = $1`,
    [groupId],
  );
  const group = owner.rows[0];
  if (!group) throw new ApiError("NOT_FOUND", "Group not found");
  if (group.owner_id !== verified.userId) {
    throw new ApiError("FORBIDDEN", "Only the group organizer can list invitations");
  }
  const res = await pool.query<{
    id: string;
    created_at: Date;
    expires_at: Date;
    revoked_at: Date | null;
  }>(
    `SELECT id, created_at, expires_at, revoked_at FROM invitations
      WHERE group_id = $1
        AND ($2::timestamptz IS NULL OR created_at < $2
             OR (created_at = $2 AND id < $3))
      ORDER BY created_at DESC, id DESC
      LIMIT $4`,
    [
      groupId,
      params.cursor ? params.cursor.createdAt : null,
      params.cursor ? params.cursor.id : null,
      params.limit + 1,
    ],
  );
  const { items, nextCursor } = paginateRows(
    res.rows.map((row) => ({ ...row, createdAt: row.created_at })),
    params.limit,
  );
  return {
    data: items.map((row) =>
      invitationListItemDtoSchema.parse({
        id: row.id,
        groupId,
        expiresAt: row.expires_at.toISOString(),
        revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
        createdAt: row.created_at.toISOString(),
      }),
    ),
    page: { nextCursor },
  };
}
