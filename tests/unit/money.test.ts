import { describe, expect, it } from "vitest";
import {
  MAX_MONEY_MINOR,
  computeTotal,
  formatEgp,
  minorFromString,
  minorToString,
} from "@/shared/money";

describe("money (bigint minor units, EGP)", () => {
  it("computes total = qty*(unit+extraUnit)+extraParticipant", () => {
    expect(
      computeTotal(2, { unitPriceMinor: 25000n, extraPerUnitMinor: 5000n, extraPerParticipantMinor: 1000n }),
    ).toBe(61000n);
  });

  it("§2 required example: unit 100 EGP + 5 EGP/unit + 10 EGP/participant, qty 2 → 220 EGP", () => {
    expect(
      computeTotal(2, { unitPriceMinor: 10000n, extraPerUnitMinor: 500n, extraPerParticipantMinor: 1000n }),
    ).toBe(22000n);
  });

  it("returns null when the price is an estimate/unknown", () => {
    expect(
      computeTotal(2, { unitPriceMinor: null, extraPerUnitMinor: 0n, extraPerParticipantMinor: 0n }),
    ).toBeNull();
  });

  it("rejects zero/negative/non-integer quantities and over-cap quantities", () => {
    const pricing = { unitPriceMinor: 100n, extraPerUnitMinor: 0n, extraPerParticipantMinor: 0n };
    expect(() => computeTotal(0, pricing)).toThrow(RangeError);
    expect(() => computeTotal(1001, pricing)).toThrow(RangeError);
  });

  it("rejects negative money and totals above the per-operation cap", () => {
    expect(() =>
      computeTotal(1, { unitPriceMinor: -1n, extraPerUnitMinor: 0n, extraPerParticipantMinor: 0n }),
    ).toThrow(RangeError);
    expect(() =>
      computeTotal(1, { unitPriceMinor: MAX_MONEY_MINOR, extraPerUnitMinor: 1n, extraPerParticipantMinor: 0n }),
    ).toThrow(RangeError);
  });

  it("round-trips money as a decimal string for JSON", () => {
    expect(minorToString(60000n)).toBe("60000");
    expect(minorFromString("60000")).toBe(60000n);
    expect(() => minorFromString("60.5")).toThrow(RangeError);
    expect(() => minorFromString("-1")).toThrow(RangeError);
  });

  it("formats EGP display without floats", () => {
    expect(formatEgp(60000n)).toBe("600.00 ج.م");
    expect(formatEgp(5n)).toBe("0.05 ج.م");
  });
});
