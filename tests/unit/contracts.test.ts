import { describe, expect, it } from "vitest";
import {
  confirmParticipationSchema,
  createGroupSchema,
  funnelEventSchema,
  healthResponseSchema,
  joinGroupSchema,
  offerPayloadSchema,
  paymentInstructionsSchema,
  quantityPatchSchema,
  reportAbuseSchema,
} from "@/shared/contracts";

describe("Zod contracts (strict: unknown keys rejected)", () => {
  const validOffer = {
    title: "أرز بسمتي 5 كجم",
    unitLabel: "كيس",
    pricingKind: "FINAL",
    currency: "EGP",
    unitPriceMinor: "25000",
  } as const;

  it("accepts a valid FINAL offer and rejects FINAL without a price", () => {
    expect(offerPayloadSchema.safeParse(validOffer).success).toBe(true);
    const noPrice = { ...validOffer, unitPriceMinor: undefined };
    expect(offerPayloadSchema.safeParse(noPrice).success).toBe(false);
  });

  it("rejects unknown keys and HTML in text fields", () => {
    expect(offerPayloadSchema.safeParse({ ...validOffer, extra: 1 }).success).toBe(false);
    expect(
      offerPayloadSchema.safeParse({ ...validOffer, title: "<b>عرض</b>" }).success,
    ).toBe(false);
  });

  it("rejects non-integer money strings and negative quantities", () => {
    expect(
      offerPayloadSchema.safeParse({ ...validOffer, unitPriceMinor: "25.5" }).success,
    ).toBe(false);
    expect(joinGroupSchema.safeParse({ quantity: 0, offerVersionId: "00000000-0000-4000-8000-000000000001", acceptedTerms: true }).success).toBe(false);
    expect(joinGroupSchema.safeParse({ quantity: 1001, offerVersionId: "00000000-0000-4000-8000-000000000001", acceptedTerms: true }).success).toBe(false);
  });

  it("createGroup enforces maxUnits >= minUnits", () => {
    const base = {
      intent: "KNOWN_OFFER",
      visibility: "PUBLIC_LINK",
      paymentPolicy: "COD",
      fulfillmentPolicy: "SUPPLIER",
      productKind: "PHYSICAL",
      minUnits: 10,
      collectionDeadline: "2027-01-01T00:00:00.000Z",
      offer: validOffer,
    };
    expect(createGroupSchema.safeParse({ ...base, maxUnits: 5 }).success).toBe(false);
    expect(createGroupSchema.safeParse({ ...base, maxUnits: 20 }).success).toBe(true);
  });

  it("confirm requires acceptedTerms=true and a real round/offer", () => {
    expect(
      confirmParticipationSchema.safeParse({
        roundId: "not-a-uuid",
        offerVersionId: "00000000-0000-4000-8000-000000000001",
        quantity: 1,
        acceptedTerms: true,
      }).success,
    ).toBe(false);
    expect(
      confirmParticipationSchema.safeParse({
        roundId: "00000000-0000-4000-8000-000000000001",
        offerVersionId: "00000000-0000-4000-8000-000000000001",
        quantity: 1,
        acceptedTerms: false,
      }).success,
    ).toBe(false);
  });

  it("report and payment-instructions schemas accept their enums only", () => {
    expect(reportAbuseSchema.safeParse({ reasonCode: "SPAM" }).success).toBe(true);
    expect(reportAbuseSchema.safeParse({ reasonCode: "NOPE" }).success).toBe(false);
    expect(
      paymentInstructionsSchema.safeParse({
        expectedRevision: 0,
        method: "BANK_TRANSFER",
        recipient: "أحمد",
        instructions: "حوّل إلى الحساب",
      }).success,
    ).toBe(true);
  });

  it("quantity amendment requires the current offer version AND explicit consent (ADR-004)", () => {
    const base = {
      quantity: 2,
      offerVersionId: "00000000-0000-4000-8000-000000000001",
      amendmentConsent: true,
    };
    expect(quantityPatchSchema.safeParse(base).success).toBe(true);
    // Missing consent: refused — the amendment is never implied.
    const { amendmentConsent: _omitted, ...noConsent } = base;
    void _omitted;
    expect(quantityPatchSchema.safeParse(noConsent).success).toBe(false);
    expect(quantityPatchSchema.safeParse({ ...base, amendmentConsent: false }).success).toBe(false);
    expect(quantityPatchSchema.safeParse({ ...base, offerVersionId: "not-a-uuid" }).success).toBe(false);
    expect(quantityPatchSchema.safeParse({ ...base, quantity: 0 }).success).toBe(false);
  });

  it("health response shape validates", () => {
    expect(
      healthResponseSchema.safeParse({
        status: "ok",
        buildSha: "dev-local",
        db: "not_configured",
        time: new Date().toISOString(),
      }).success,
    ).toBe(true);
  });

  it("funnel events accept only the four client funnel names (C21)", () => {
    for (const event of ["group_viewed", "join_intent", "auth_started", "auth_completed"]) {
      expect(funnelEventSchema.safeParse({ event }).success).toBe(true);
    }
    // Reservation completion is server-side only (reservation_created)
    // and must never arrive through this endpoint.
    expect(funnelEventSchema.safeParse({ event: "reservation_completed" }).success).toBe(false);
    expect(funnelEventSchema.safeParse({ event: "reservation_created" }).success).toBe(false);
    expect(funnelEventSchema.safeParse({ event: "share_clicked" }).success).toBe(false);
    // Strict: no quantity, identity, or extra payload smuggled in.
    expect(funnelEventSchema.safeParse({ event: "group_viewed", quantity: 3 }).success).toBe(false);
    expect(funnelEventSchema.safeParse({ event: "group_viewed", userId: "u1" }).success).toBe(false);
  });
});
