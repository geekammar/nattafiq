import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  acknowledgePaymentReportSchema,
  createPaymentReportSchema,
  createPushSubscriptionSchema,
  cursorListQuerySchema,
  disputePaymentReportSchema,
  founderConsoleSummaryDtoSchema,
  invitationListItemDtoSchema,
  markNotificationReadSchema,
  notificationDtoSchema,
  openConfirmationRoundSchema,
  receiveItemSchema,
  reopenGroupSchema,
  reportDeliverySchema,
  reportIssueSchema,
  resolveIssueSchema,
  resolvePaymentReportSchema,
  startFulfillmentSchema,
} from "@/shared/contracts";

const UUID = "00000000-0000-4000-8000-000000000001";
const ISO = "2027-01-01T00:00:00.000Z";

describe("B02 command contracts", () => {
  it("open-round requires expectedRevision, offerVersionId, deadline", () => {
    expect(
      openConfirmationRoundSchema.safeParse({ expectedRevision: 3, offerVersionId: UUID, deadline: ISO }).success,
    ).toBe(true);
    expect(
      openConfirmationRoundSchema.safeParse({ expectedRevision: 3, offerVersionId: UUID }).success,
    ).toBe(false);
    expect(
      openConfirmationRoundSchema.safeParse({
        expectedRevision: 3,
        offerVersionId: UUID,
        deadline: ISO,
        extra: 1,
      }).success,
    ).toBe(false);
  });

  it("reopen takes expectedRevision with an optional collectionDeadline", () => {
    expect(reopenGroupSchema.safeParse({ expectedRevision: 0 }).success).toBe(true);
    expect(
      reopenGroupSchema.safeParse({ expectedRevision: 0, collectionDeadline: ISO }).success,
    ).toBe(true);
    expect(reopenGroupSchema.safeParse({ expectedRevision: -1 }).success).toBe(false);
  });

  it("start-fulfillment, report-delivery, receive and acknowledge take empty bodies", () => {
    for (const schema of [
      startFulfillmentSchema,
      reportDeliverySchema,
      receiveItemSchema,
      acknowledgePaymentReportSchema,
      markNotificationReadSchema,
    ]) {
      expect(schema.safeParse({}).success).toBe(true);
      expect(schema.safeParse({ unexpected: true }).success).toBe(false);
    }
  });

  it("report-issue requires a non-empty plain-text issueCode", () => {
    expect(reportIssueSchema.safeParse({ issueCode: "DAMAGED", details: "box torn" }).success).toBe(true);
    expect(reportIssueSchema.safeParse({ issueCode: "   " }).success).toBe(false);
    expect(reportIssueSchema.safeParse({ issueCode: "<b>DAMAGED</b>" }).success).toBe(false);
    expect(reportIssueSchema.safeParse({ details: "no code" }).success).toBe(false);
  });

  it("resolve-issue accepts only RECEIVED / FAILED", () => {
    expect(resolveIssueSchema.safeParse({ outcome: "RECEIVED" }).success).toBe(true);
    expect(resolveIssueSchema.safeParse({ outcome: "FAILED", reason: "never arrived" }).success).toBe(true);
    expect(resolveIssueSchema.safeParse({ outcome: "PENDING" }).success).toBe(false);
  });

  it("payment-report create bounds the amount and restricts kind", () => {
    expect(
      createPaymentReportSchema.safeParse({ amountMinor: "60000", kind: "PAYMENT_REPORTED" }).success,
    ).toBe(true);
    expect(
      createPaymentReportSchema.safeParse({
        amountMinor: "60000",
        kind: "REFUND_REPORTED",
        referenceNote: "ref 123",
      }).success,
    ).toBe(true);
    expect(
      createPaymentReportSchema.safeParse({ amountMinor: "25.5", kind: "PAYMENT_REPORTED" }).success,
    ).toBe(false);
    expect(
      createPaymentReportSchema.safeParse({ amountMinor: "60000", kind: "OTHER" }).success,
    ).toBe(false);
  });

  it("dispute requires a reasonCode; resolve requires outcome + reason", () => {
    expect(disputePaymentReportSchema.safeParse({ reasonCode: "WRONG_AMOUNT" }).success).toBe(true);
    expect(disputePaymentReportSchema.safeParse({}).success).toBe(false);
    expect(
      resolvePaymentReportSchema.safeParse({ outcome: "ACKNOWLEDGED", reason: "verified with supplier" }).success,
    ).toBe(true);
    expect(resolvePaymentReportSchema.safeParse({ outcome: "VOIDED" }).success).toBe(false);
    expect(resolvePaymentReportSchema.safeParse({ outcome: "IGNORED", reason: "x" }).success).toBe(false);
  });
});

describe("B02 notification / invitation / founder-console contracts", () => {
  it("cursor list query caps limit at 50", () => {
    expect(cursorListQuerySchema.safeParse({}).success).toBe(true);
    expect(cursorListQuerySchema.safeParse({ limit: 50 }).success).toBe(true);
    expect(cursorListQuerySchema.safeParse({ limit: 51 }).success).toBe(false);
    expect(cursorListQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
  });

  it("notification DTO carries safe-only fields with nullable links", () => {
    const base = {
      id: UUID,
      eventType: "CONFIRMATION_ROUND_OPENED",
      groupId: UUID,
      participationId: null,
      title: "بدأت جولة التأكيد",
      body: "أكّد مشاركتك قبل الموعد النهائي.",
      deepLink: "/my-reservations/" + UUID,
      readAt: null,
      createdAt: ISO,
    };
    expect(notificationDtoSchema.safeParse(base).success).toBe(true);
    expect(notificationDtoSchema.safeParse({ ...base, secret: "x" }).success).toBe(false);
  });

  it("push subscription requires a URL endpoint and base64url keys", () => {
    // Keys are generated per run — never hardcode key-looking literals
    // (the secret scanner flags them, and example keys are not secrets).
    const base = {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
      p256dh: randomBytes(65).toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    };
    expect(createPushSubscriptionSchema.safeParse(base).success).toBe(true);
    expect(createPushSubscriptionSchema.safeParse({ ...base, endpoint: "not-a-url" }).success).toBe(false);
    expect(createPushSubscriptionSchema.safeParse({ ...base, auth: "has space" }).success).toBe(false);
  });

  it("invitation list item is metadata only — no token field exists", () => {
    const row = { id: UUID, groupId: UUID, expiresAt: ISO, revokedAt: null, createdAt: ISO };
    expect(invitationListItemDtoSchema.safeParse(row).success).toBe(true);
    expect(invitationListItemDtoSchema.safeParse({ ...row, token: "abc" }).success).toBe(false);
  });

  it("founder console summary is counts + cohort metrics, no PII", () => {
    const summary = {
      publishedGroups: 3,
      reservations: 12,
      finalConfirmations: 9,
      executedOrders: 2,
      completedPurchases: 1,
      groupsRequiringAttention: 1,
      openReports: 0,
      overdueFulfillment: 0,
      conversionByCohort: [
        {
          cohort: "2026-11",
          groupsPublished: 3,
          reservations: 12,
          confirmations: 9,
          ordersExecuted: 2,
          groupsCompleted: 1,
        },
      ],
    };
    expect(founderConsoleSummaryDtoSchema.safeParse(summary).success).toBe(true);
    expect(
      founderConsoleSummaryDtoSchema.safeParse({ ...summary, conversionByCohort: [] }).success,
    ).toBe(true);
  });
});
