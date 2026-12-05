import { describe, expect, it } from "vitest";
import { computeTotalMinor } from "@/components/format";
import { joinGroupSchema, quantityPatchSchema } from "@/shared/contracts";

const UUID = "00000000-0000-4000-8000-000000000001";

describe("B02c pricing validation — client preview + request schemas", () => {
  it("computeTotalMinor delegates to the shared calculator: the 220 EGP example", () => {
    // unit 100 EGP (10000 minor) + 5 EGP/unit (500) + 10 EGP/participant (1000), qty 2 → 22000.
    expect(computeTotalMinor(2, "10000", "500", "1000")).toBe("22000");
    expect(computeTotalMinor(3, "15000", "500", "1000")).toBe("47500");
  });

  it("computeTotalMinor returns null with no final price, an invalid quantity, or an over-cap total", () => {
    expect(computeTotalMinor(2, null, "500", "1000")).toBeNull();
    expect(computeTotalMinor(2, undefined, "500", "1000")).toBeNull();
    // Fractional quantity: BigInt() via the shared calculator throws → null, never a rounded total.
    expect(computeTotalMinor(2.5, "10000", "500", "1000")).toBeNull();
    expect(computeTotalMinor(0, "10000", "500", "1000")).toBeNull();
    expect(computeTotalMinor(1001, "10000", "500", "1000")).toBeNull();
    // qty 1 at the cap + 1 extra minor → over the per-operation cap.
    expect(computeTotalMinor(1, "10000000000", "1", "0")).toBeNull();
    // Missing extras default to zero, as the server does for a zero-fee offer.
    expect(computeTotalMinor(2, "10000", null, null)).toBe("20000");
  });

  it("joinGroupSchema rejects fractional, zero and over-cap quantities", () => {
    const base = { offerVersionId: UUID, acceptedTerms: true };
    expect(joinGroupSchema.safeParse({ ...base, quantity: 2.5 }).success).toBe(false);
    expect(joinGroupSchema.safeParse({ ...base, quantity: 0 }).success).toBe(false);
    expect(joinGroupSchema.safeParse({ ...base, quantity: 1001 }).success).toBe(false);
    expect(joinGroupSchema.safeParse({ ...base, quantity: 2 }).success).toBe(true);
  });

  it("quantityPatchSchema rejects fractional quantities", () => {
    const base = { offerVersionId: UUID, amendmentConsent: true };
    expect(quantityPatchSchema.safeParse({ ...base, quantity: 2.5 }).success).toBe(false);
    expect(quantityPatchSchema.safeParse({ ...base, quantity: 2 }).success).toBe(true);
  });
});
