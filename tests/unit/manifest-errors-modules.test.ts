import { describe, expect, it } from "vitest";
import { ApiError, ERROR_HTTP_STATUS, errorEnvelope, successEnvelope } from "@/shared/errors";
import { ENDPOINT_MANIFEST } from "@/shared/endpoint-manifest";
import { capacityDecision, effectiveMaxUnits } from "@/modules/participation";
import { deriveGroupCompletion } from "@/modules/fulfillment";
import { isConfirmationCurrent, isRoundOpen } from "@/modules/commitment";
import { isOfferConfirmable, nextVersionNo } from "@/modules/offers";

describe("error envelope", () => {
  it("maps stable codes to HTTP statuses without leaking internals", () => {
    expect(ERROR_HTTP_STATUS.STALE_OFFER).toBe(409);
    expect(ERROR_HTTP_STATUS.POLICY_DISABLED).toBe(422);
    expect(ERROR_HTTP_STATUS.RATE_LIMITED).toBe(429);
    const env = errorEnvelope(new ApiError("STALE_OFFER", "Offer changed"), "req-1");
    expect(env.error.code).toBe("STALE_OFFER");
    expect(env.error.requestId).toBe("req-1");
    expect("stack" in env.error).toBe(false);
    expect(successEnvelope({ a: 1 })).toEqual({ data: { a: 1 } });
  });
});

describe("endpoint manifest", () => {
  it("has healthz + all 27 B01 endpoints + all 27 B02 endpoints implemented", () => {
    const implemented = ENDPOINT_MANIFEST.filter((e) => e.status === "IMPLEMENTED");
    expect(implemented).toHaveLength(55);
    expect(implemented.filter((e) => e.batch === "B01")).toHaveLength(27);
    expect(implemented.filter((e) => e.batch === "B00")).toHaveLength(1);
    expect(implemented.filter((e) => e.batch === "B02")).toHaveLength(27);
    expect(implemented.find((e) => e.method === "GET" && e.path === "/healthz")).toBeDefined();
    const b02 = ENDPOINT_MANIFEST.filter((e) => e.batch === "B02");
    expect(b02.length).toBe(27);
    expect(b02.every((e) => e.status === "IMPLEMENTED")).toBe(true);
    expect(ENDPOINT_MANIFEST.filter((e) => e.status === "NOT_IMPLEMENTED")).toHaveLength(0);
    // B02c §5 (C20): the membership-revocation endpoint is the 26th
    // B02 entry — owner-only, idempotency required.
    expect(
      implemented.find(
        (e) => e.method === "POST" && e.path === "/groups/:id/members/:userId/revoke",
      ),
    ).toMatchObject({ actor: "O", idempotency: "required", ownerModule: "modules/participation" });
  });

  it("has no duplicate method+path entries", () => {
    const keys = ENDPOINT_MANIFEST.map((e) => `${e.method} ${e.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("requires idempotency on every sensitive business mutation", () => {
    // The exceptions are the analytics-only share-intent and
    // funnel-event endpoints (C14/C21): they change no business
    // state, so no idempotency key is required for them. Every other
    // mutation requires one.
    const mutations = ENDPOINT_MANIFEST.filter(
      (e) =>
        e.method !== "GET" &&
        e.path !== "/groups/:id/share-intent" &&
        e.path !== "/groups/:id/funnel-event",
    );
    expect(mutations.every((e) => e.idempotency === "required")).toBe(true);
    const shareIntent = ENDPOINT_MANIFEST.find((e) => e.path === "/groups/:id/share-intent");
    expect(shareIntent?.ownerModule).toBe("modules/analytics");
    const funnelEvent = ENDPOINT_MANIFEST.find((e) => e.path === "/groups/:id/funnel-event");
    expect(funnelEvent?.ownerModule).toBe("modules/analytics");
    expect(funnelEvent?.batch).toBe("B02");
  });
});

describe("module pure helpers", () => {
  it("capacity: whole-quantity rule, no partial fill", () => {
    expect(capacityDecision(9, 0, 1, 10, false)).toBe("RESERVED");
    expect(capacityDecision(9, 0, 2, 10, false)).toBe("CAPACITY_FULL");
    expect(capacityDecision(9, 0, 2, 10, true)).toBe("WAITLISTED");
    expect(capacityDecision(9, 2, 3, 10, false)).toBe("RESERVED"); // own units excluded
    expect(effectiveMaxUnits(null)).toBe(10_000);
  });

  it("fulfillment completion is derived, never guessed", () => {
    expect(deriveGroupCompletion(["RECEIVED", "RECEIVED"])).toBe("COMPLETED");
    expect(deriveGroupCompletion(["RECEIVED", "FAILED"])).toBe("CLOSED_WITH_ISSUES");
    expect(deriveGroupCompletion(["RECEIVED", "PENDING"])).toBeNull();
    expect(deriveGroupCompletion([])).toBeNull();
  });

  it("offer versioning and confirmation currency", () => {
    expect(nextVersionNo(null)).toBe(1);
    expect(nextVersionNo(3)).toBe(4);
    expect(
      isOfferConfirmable({ pricingKind: "FINAL", unitPriceMinor: 100n, supplierAcceptanceSource: "واتساب", visibility: "PUBLIC_LINK" }),
    ).toBe(true);
    expect(
      isOfferConfirmable({ pricingKind: "FINAL", unitPriceMinor: 100n, supplierAcceptanceSource: null, visibility: "PUBLIC_LINK" }),
    ).toBe(false);
    expect(
      isOfferConfirmable({ pricingKind: "ESTIMATE", unitPriceMinor: null, supplierAcceptanceSource: null, visibility: "PRIVATE" }),
    ).toBe(false);
    const now = new Date("2027-01-01T00:00:00Z");
    expect(isRoundOpen("OPEN", new Date("2027-01-02T00:00:00Z"), now)).toBe(true);
    expect(isRoundOpen("OPEN", new Date("2026-12-31T00:00:00Z"), now)).toBe(false);
    expect(
      isConfirmationCurrent(
        { roundId: "r", offerVersionId: "o", quantity: 2, invalidatedAt: null },
        { roundId: "r", offerVersionId: "o", quantity: 2 },
      ),
    ).toBe(true);
    expect(
      isConfirmationCurrent(
        { roundId: "r", offerVersionId: "o", quantity: 2, invalidatedAt: new Date() },
        { roundId: "r", offerVersionId: "o", quantity: 2 },
      ),
    ).toBe(false);
  });
});
