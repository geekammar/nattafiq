/**
 * B01 commerce-core unit tests — pure functions only; no database.
 * Covers the slug generator (groups/service) and the whole-quantity
 * capacity rule (participation/index).
 */
import { describe, expect, it } from "vitest";
import { generatePublicSlug } from "@/modules/groups/service";
import { capacityDecision } from "@/modules/participation/index";

describe("generatePublicSlug", () => {
  it("returns 16 random bytes as 22 base64url chars, unique per call", () => {
    const slugs = new Set(Array.from({ length: 100 }, () => generatePublicSlug()));
    expect(slugs.size).toBe(100);
    for (const slug of slugs) {
      expect(slug).toMatch(/^[A-Za-z0-9_-]{22}$/);
    }
  });
});

describe("capacityDecision (whole-quantity rule)", () => {
  it("reserves when the whole quantity fits", () => {
    expect(capacityDecision(0, 0, 2, 10, false)).toBe("RESERVED");
    expect(capacityDecision(8, 0, 2, 10, false)).toBe("RESERVED");
  });

  it("never partially fills: one unit over capacity is full", () => {
    expect(capacityDecision(9, 0, 2, 10, false)).toBe("CAPACITY_FULL");
    expect(capacityDecision(10, 0, 1, 10, false)).toBe("CAPACITY_FULL");
  });

  it("waitlists only when explicitly requested", () => {
    expect(capacityDecision(9, 0, 2, 10, true)).toBe("WAITLISTED");
    expect(capacityDecision(9, 0, 2, 10, false)).toBe("CAPACITY_FULL");
  });

  it("excludes the caller's own existing reservation from the count", () => {
    // 8 reserved including my own 2; I grow to 4: 8 - 2 + 4 = 10 fits.
    expect(capacityDecision(8, 2, 4, 10, false)).toBe("RESERVED");
    // I grow to 5: 8 - 2 + 5 = 11 does not fit.
    expect(capacityDecision(8, 2, 5, 10, false)).toBe("CAPACITY_FULL");
  });

  it("falls back to the 10,000-unit group safety cap when maxUnits is null", () => {
    expect(capacityDecision(9_999, 0, 1, null, false)).toBe("RESERVED");
    expect(capacityDecision(10_000, 0, 1, null, false)).toBe("CAPACITY_FULL");
  });
});
