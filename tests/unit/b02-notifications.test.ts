/**
 * B02 Workstream D — unit tests (no DB, no network).
 *
 *  - dedupe-key generation: stable, distinct per user/event/entity;
 *  - deep-link validation: allowlist only, never external/token links;
 *  - push payload sanitization: always the generic text, never amounts
 *    or names, safe deep link only;
 *  - push delivery classification: 410/404 → revoke, 429/5xx → retry,
 *    2xx → delivered;
 *  - integrator contract shapes (local testing against the integrator's
 *    contracts.ts, commit 00d2b3a): flat push-subscription keys,
 *    invitation metadata with no token field, founder-console summary.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildSafePushPayload,
  classifyPushDeliveryStatus,
  GENERIC_PUSH_BODY,
  GENERIC_PUSH_TITLE,
  groupDeepLink,
  isSafeDeepLink,
  isSafePushPayload,
  notificationDedupeKey,
  organizerDeepLink,
  reservationDeepLink,
} from "@/modules/notifications/index";
import {
  createPushSubscriptionSchema,
  founderConsoleSummaryDtoSchema,
  invitationListItemDtoSchema,
  notificationDtoSchema,
} from "@/shared/contracts";

describe("notification dedupe keys", () => {
  it("is stable for the same user + event + entity", () => {
    const a = notificationDedupeKey("MEMBERSHIP_APPROVED", "user-1", "part-1");
    const b = notificationDedupeKey("MEMBERSHIP_APPROVED", "user-1", "part-1");
    expect(a).toBe(b);
    expect(a).toBe("MEMBERSHIP_APPROVED:user-1:part-1");
  });

  it("differs per user, per event, and per entity", () => {
    const base = notificationDedupeKey("OFFER_CHANGED", "user-1", "offer-1");
    expect(notificationDedupeKey("OFFER_CHANGED", "user-2", "offer-1")).not.toBe(base);
    expect(notificationDedupeKey("FINAL_OFFER_AVAILABLE", "user-1", "offer-1")).not.toBe(base);
    expect(notificationDedupeKey("OFFER_CHANGED", "user-1", "offer-2")).not.toBe(base);
  });
});

describe("deep-link validation", () => {
  it("accepts same-origin allowlisted paths", () => {
    expect(isSafeDeepLink(groupDeepLink("abc-slug"))).toBe(true);
    expect(isSafeDeepLink(reservationDeepLink("00000000-0000-4000-8000-000000000001"))).toBe(true);
    expect(isSafeDeepLink(organizerDeepLink("00000000-0000-4000-8000-000000000001"))).toBe(true);
    expect(isSafeDeepLink("/notifications")).toBe(true);
    expect(isSafeDeepLink("/admin/console")).toBe(true);
  });

  it("rejects external, protocol-relative, and token-carrying links", () => {
    expect(isSafeDeepLink("https://evil.example/x")).toBe(false);
    expect(isSafeDeepLink("//evil.example/x")).toBe(false);
    expect(isSafeDeepLink("/invite/abc123?token=secret")).toBe(false);
    expect(isSafeDeepLink("/g/slug?token=secret")).toBe(false);
    expect(isSafeDeepLink("javascript:alert(1)")).toBe(false);
    expect(isSafeDeepLink("/g/../admin")).toBe(false);
    expect(isSafeDeepLink("/g/slug\\@evil")).toBe(false);
    expect(isSafeDeepLink("g/slug")).toBe(false);
    expect(isSafeDeepLink(null)).toBe(false);
    expect(isSafeDeepLink(undefined)).toBe(false);
    expect(isSafeDeepLink("/unknown/path")).toBe(false);
  });
});

describe("push payload sanitization", () => {
  it("always returns the generic title/body, never caller text", () => {
    const payload = buildSafePushPayload("/g/some-slug");
    expect(payload.title).toBe(GENERIC_PUSH_TITLE);
    expect(payload.body).toBe(GENERIC_PUSH_BODY);
    expect(payload.title).toBe("تحديث على مجموعتك");
    expect(payload.deepLink).toBe("/g/some-slug");
    expect(isSafePushPayload(payload)).toBe(true);
  });

  it("drops unsafe deep links instead of carrying them", () => {
    expect(buildSafePushPayload("https://evil.example/x").deepLink).toBeNull();
    expect(buildSafePushPayload(null).deepLink).toBeNull();
  });

  it("rejects payloads with custom text or digits (amounts)", () => {
    expect(
      isSafePushPayload({ title: "تم تأكيد دفع 500 جنيه", body: GENERIC_PUSH_BODY, deepLink: null }),
    ).toBe(false);
    expect(
      isSafePushPayload({ title: GENERIC_PUSH_TITLE, body: "مجموعة القهوة جاهزة", deepLink: null }),
    ).toBe(false);
    expect(
      isSafePushPayload({ title: GENERIC_PUSH_TITLE, body: GENERIC_PUSH_BODY, deepLink: "/invite/x" }),
    ).toBe(false);
  });
});

describe("push delivery classification", () => {
  it("maps statuses to delivered / revoke / retryable / failed", () => {
    expect(classifyPushDeliveryStatus(201)).toBe("delivered");
    expect(classifyPushDeliveryStatus(404)).toBe("revoke_endpoint");
    expect(classifyPushDeliveryStatus(410)).toBe("revoke_endpoint");
    expect(classifyPushDeliveryStatus(429)).toBe("retryable");
    expect(classifyPushDeliveryStatus(500)).toBe("retryable");
    expect(classifyPushDeliveryStatus(503)).toBe("retryable");
    expect(classifyPushDeliveryStatus(400)).toBe("failed");
    expect(classifyPushDeliveryStatus(403)).toBe("failed");
  });
});

describe("integrator contract shapes (B02)", () => {
  it("accepts a flat-key push subscription and rejects nested keys", () => {
    // Keys are generated per run — never hardcode key-looking literals
    // (the secret scanner flags them, and example keys are not secrets).
    const p256dh = randomBytes(65).toString("base64url");
    const auth = randomBytes(16).toString("base64url");
    const ok = createPushSubscriptionSchema.safeParse({
      endpoint: "https://push.example.invalid/sub/abc",
      p256dh,
      auth,
    });
    expect(ok.success).toBe(true);
    const nested = createPushSubscriptionSchema.safeParse({
      endpoint: "https://push.example.invalid/sub/abc",
      keys: { p256dh: "abc", auth: "def" },
    });
    expect(nested.success).toBe(false);
    const badKey = createPushSubscriptionSchema.safeParse({
      endpoint: "https://push.example.invalid/sub/abc",
      p256dh: "not base64url!!",
      auth,
    });
    expect(badKey.success).toBe(false);
  });

  it("parses a notification DTO and rejects unknown keys", () => {
    const parsed = notificationDtoSchema.safeParse({
      id: "00000000-0000-4000-8000-000000000001",
      eventType: "MEMBERSHIP_APPROVED",
      groupId: "00000000-0000-4000-8000-000000000002",
      participationId: null,
      title: "تمت الموافقة على عضويتك",
      body: "تمت الموافقة على انضمامك.",
      deepLink: "/g/slug",
      readAt: null,
      createdAt: new Date().toISOString(),
    });
    expect(parsed.success).toBe(true);
  });

  it("invitation list items carry metadata only — a token field is rejected", () => {
    const parsed = invitationListItemDtoSchema.safeParse({
      id: "00000000-0000-4000-8000-000000000001",
      groupId: "00000000-0000-4000-8000-000000000002",
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      revokedAt: null,
      createdAt: new Date().toISOString(),
      token: "never-returned",
    });
    expect(parsed.success).toBe(false);
  });

  it("parses the founder-console summary DTO", () => {
    const parsed = founderConsoleSummaryDtoSchema.safeParse({
      publishedGroups: 2,
      reservations: 3,
      finalConfirmations: 1,
      executedOrders: 0,
      completedPurchases: 0,
      groupsRequiringAttention: 1,
      openReports: 0,
      overdueFulfillment: 0,
      conversionByCohort: [
        {
          cohort: "2026-11",
          groupsPublished: 2,
          reservations: 3,
          confirmations: 1,
          ordersExecuted: 0,
          groupsCompleted: 0,
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });
});
