/**
 * Notifications — Workstream D (B02).
 *
 * Pure helpers only (no DB, no network): event catalogue, Arabic copy,
 * dedupe-key generation, safe-deep-link validation, and Web Push payload
 * sanitization.
 *
 * Rules (B02 mission §5 + briefing §1c/§5):
 *  - One notification per user + event + entity (dedupe_key UNIQUE).
 *  - Titles/bodies are generic Arabic copy — they never contain amounts,
 *    prices, user names, or other PII. The in-app body names no person
 *    and no money; the push payload is even stricter (see below).
 *  - Deep links are same-origin app paths only, from an explicit
 *    allowlist. Never a full URL, never an /invite/ link (tokens are
 *    never carried in notifications), never an external URL.
 *  - Web Push payloads carry ONLY a generic title/body + a safe deep
 *    link. Lock-screen text must reveal nothing about the group, the
 *    user, or any amount.
 */
export const NOTIFICATION_EVENTS = [
  "MEMBERSHIP_APPROVED",
  "MEMBERSHIP_REVOKED",
  "FINAL_OFFER_AVAILABLE",
  "OFFER_CHANGED",
  "MINIMUM_REACHED",
  "CONFIRMATION_OPENED",
  "CONFIRMATION_DEADLINE_SOON",
  "WAITLIST_PROMOTED",
  "ORDER_EXECUTED",
  "PAYMENT_ACKNOWLEDGED",
  "FULFILLMENT_READY",
  "GROUP_CANCELLED",
  "DELIVERY_ISSUE",
] as const;

export type NotificationEventType = (typeof NOTIFICATION_EVENTS)[number];

export function isNotificationEvent(value: string): value is NotificationEventType {
  return (NOTIFICATION_EVENTS as readonly string[]).includes(value);
}

/**
 * In-app copy per event. Generic on purpose: no amounts, no names, no
 * PII — the detail lives behind the deep link, after the user opens the
 * app and is authorized there.
 */
export const NOTIFICATION_COPY: Record<
  NotificationEventType,
  { title: string; body: string }
> = {
  MEMBERSHIP_APPROVED: {
    title: "تمت الموافقة على عضويتك",
    body: "تمت الموافقة على انضمامك إلى المجموعة الخاصة. يمكنك الآن الاطلاع على العرض والمشاركة.",
  },
  MEMBERSHIP_REVOKED: {
    title: "أُلغيت عضويتك في المجموعة",
    body: "ألغى المنظم عضويتك في هذه المجموعة. مشاركاتك السابقة والاتفاقات المنفذة الخاصة بك محفوظة ويمكنك مراجعتها من مشاركاتي.",
  },
  FINAL_OFFER_AVAILABLE: {
    title: "العرض النهائي متاح الآن",
    body: "أصبح العرض النهائي متاحًا لهذه المجموعة. راجعه قبل تأكيد مشاركتك.",
  },
  OFFER_CHANGED: {
    title: "تغيّر العرض",
    body: "تم نشر نسخة جديدة من العرض. راجع الشروط الجديدة وأكّد موافقتك عليها.",
  },
  MINIMUM_REACHED: {
    title: "اكتمل الحد الأدنى",
    body: "وصلت المجموعة إلى الحد الأدنى من الكمية المطلوبة.",
  },
  CONFIRMATION_OPENED: {
    title: "فُتحت جولة التأكيد",
    body: "فُتحت جولة تأكيد جديدة. أكّد مشاركتك قبل انتهاء المهلة.",
  },
  CONFIRMATION_DEADLINE_SOON: {
    title: "اقترب موعد التأكيد",
    body: "يقترب موعد انتهاء جولة التأكيد. أكّد مشاركتك قبل انتهاء المهلة.",
  },
  WAITLIST_PROMOTED: {
    title: "تمت ترقيتك من قائمة الانتظار",
    body: "أصبح لك مكان محجوز في المجموعة. راجع مشاركتك.",
  },
  ORDER_EXECUTED: {
    title: "تم تنفيذ الطلب",
    body: "سجّل المنظم الطلب الخارجي للمجموعة. تابع خطوات الدفع والتسليم.",
  },
  PAYMENT_ACKNOWLEDGED: {
    title: "تم تأكيد استلام بلاغ الدفع",
    body: "أكّد المنظم استلام بلاغ الدفع الخاص بك. هذا التأكيد ليس تحققًا بنكيًا.",
  },
  FULFILLMENT_READY: {
    title: "التسليم جاهز",
    body: "أصبح الاستلام أو التسليم متاحًا. راجع تفاصيل الاستلام.",
  },
  GROUP_CANCELLED: {
    title: "أُلغيت المجموعة",
    body: "ألغى المنظم هذه المجموعة. لن يتم تنفيذ أي طلب لها.",
  },
  DELIVERY_ISSUE: {
    title: "مشكلة في التسليم",
    body: "تم تسجيل مشكلة متعلقة بالتسليم في مجموعتك. راجع التفاصيل.",
  },
};

/**
 * Dedupe key: one notification per user + event + entity. The entity is
 * the group for group-wide events, the participation for per-member
 * events, or the round id for round events — the caller picks the
 * stable entity id and passes it here. A replayed business command
 * reuses the same key, so the ON CONFLICT (dedupe_key) DO NOTHING
 * insert in the service can never create a duplicate.
 */
export function notificationDedupeKey(
  eventType: NotificationEventType,
  userId: string,
  entityId: string,
): string {
  return `${eventType}:${userId}:${entityId}`;
}

/* ------------------------------------------------------- deep links */

/** Same-origin app paths a notification may link to. Nothing else. */
const SAFE_DEEP_LINK_PREFIXES = [
  "/g/",
  "/my-groups/",
  "/my-reservations/",
  "/notifications",
  "/admin/",
] as const;

/**
 * A deep link is safe only when it is a relative same-origin path from
 * the allowlist: starts with "/", no "//" (protocol-relative), no
 * scheme, no backslash, no ".." segment, no query carrying a token.
 */
export function isSafeDeepLink(link: string | null | undefined): boolean {
  if (!link) return false;
  if (!link.startsWith("/")) return false;
  if (link.startsWith("//")) return false;
  if (link.includes("\\")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(link)) return false;
  const path = link.split(/[?#]/)[0];
  if (path.split("/").includes("..")) return false;
  if (link.toLowerCase().includes("token=")) return false;
  return SAFE_DEEP_LINK_PREFIXES.some(
    (prefix) => link === prefix || link.startsWith(prefix),
  );
}

/** Deep link for a group (public page) — the only group link used. */
export function groupDeepLink(slug: string): string {
  return `/g/${slug}`;
}

/** Deep link for a participant's own reservation. */
export function reservationDeepLink(participationId: string): string {
  return `/my-reservations/${participationId}`;
}

/** Deep link for the organizer's dashboard for a group. */
export function organizerDeepLink(groupId: string): string {
  return `/my-groups/${groupId}`;
}

/* ------------------------------------------------------- push payload */

/**
 * The Web Push payload. Deliberately generic: the same title/body for
 * every event, plus a safe deep link. It never carries the event type
 * detail, a group title, a user name, or any amount — nothing sensitive
 * may appear on a lock screen. The app shows the real (still generic)
 * in-app copy only after the user opens it.
 */
export const GENERIC_PUSH_TITLE = "تحديث على مجموعتك";
export const GENERIC_PUSH_BODY = "يوجد تحديث جديد. افتح التطبيق لعرض التفاصيل.";

export interface SafePushPayload {
  title: string;
  body: string;
  deepLink: string | null;
}

/**
 * Build the push payload for a notification. Any caller-supplied title
 * or body is IGNORED — the payload is always the generic text. A deep
 * link is included only when it passes isSafeDeepLink.
 */
export function buildSafePushPayload(deepLink: string | null | undefined): SafePushPayload {
  return {
    title: GENERIC_PUSH_TITLE,
    body: GENERIC_PUSH_BODY,
    deepLink: isSafeDeepLink(deepLink) ? (deepLink as string) : null,
  };
}

/**
 * Guard: assert a would-be push payload carries no sensitive content.
 * Rejects anything that looks like an amount (digits), a user/group
 * name is impossible to detect generically, so the rule is structural:
 * the payload must equal the generic text exactly. Used by tests and
 * by the (future) sender before any bytes leave the server.
 */
export function isSafePushPayload(payload: SafePushPayload): boolean {
  if (payload.title !== GENERIC_PUSH_TITLE) return false;
  if (payload.body !== GENERIC_PUSH_BODY) return false;
  if (payload.deepLink !== null && !isSafeDeepLink(payload.deepLink)) return false;
  // No digits anywhere: amounts must never leak into lock-screen text.
  if (/\d/.test(payload.title) || /\d/.test(payload.body)) return false;
  return true;
}

/* ------------------------------------------------- push delivery rules */

/** Max delivery attempts per notification per subscription. */
export const PUSH_MAX_ATTEMPTS = 3;

/**
 * Classify a push-service HTTP status into what the sender must do.
 * 410/404 = the endpoint is gone: revoke the subscription, never retry.
 * 429/5xx = transient: retry (bounded by PUSH_MAX_ATTEMPTS).
 * 2xx = delivered. Anything else = permanent failure, drop it.
 */
export type PushDeliveryOutcome = "delivered" | "revoke_endpoint" | "retryable" | "failed";

export function classifyPushDeliveryStatus(status: number): PushDeliveryOutcome {
  if (status >= 200 && status < 300) return "delivered";
  if (status === 404 || status === 410) return "revoke_endpoint";
  if (status === 429 || status >= 500) return "retryable";
  return "failed";
}
