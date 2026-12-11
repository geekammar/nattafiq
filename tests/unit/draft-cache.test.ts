import { describe, expect, it } from "vitest";
import {
  amendDraftScope,
  clearCachedDraft,
  getCachedDraft,
  joinDraftScope,
  setCachedDraft,
} from "@/lib/draft-cache";

describe("draft-cache (B02f round 6 — remount-proof draft)", () => {
  it("returns null for a scope never written", () => {
    expect(getCachedDraft(joinDraftScope("g-1", "o-1"))).toBeNull();
  });

  it("round-trips a draft per scope and isolates scopes", () => {
    const joinA = joinDraftScope("g-1", "o-1");
    const joinB = joinDraftScope("g-2", "o-1");
    const amendA = amendDraftScope("p-1");
    setCachedDraft(joinA, "2");
    setCachedDraft(joinB, "3");
    setCachedDraft(amendA, "5");
    expect(getCachedDraft(joinA)).toBe("2");
    expect(getCachedDraft(joinB)).toBe("3");
    expect(getCachedDraft(amendA)).toBe("5");
    // Overwriting one scope never touches another.
    setCachedDraft(joinA, "1");
    expect(getCachedDraft(joinA)).toBe("1");
    expect(getCachedDraft(joinB)).toBe("3");
  });

  it("clear removes only that scope", () => {
    const scope = joinDraftScope("g-9", "o-9");
    setCachedDraft(scope, "2");
    clearCachedDraft(scope);
    expect(getCachedDraft(scope)).toBeNull();
    // Clearing an absent scope is a no-op, not a throw.
    clearCachedDraft(scope);
    expect(getCachedDraft(scope)).toBeNull();
  });

  it("scope keys differ by group, offer and participation", () => {
    expect(joinDraftScope("g-1", "o-1")).not.toBe(joinDraftScope("g-1", "o-2"));
    expect(joinDraftScope("g-1", "o-1")).not.toBe(joinDraftScope("g-2", "o-1"));
    expect(amendDraftScope("p-1")).not.toBe(amendDraftScope("p-2"));
    expect(amendDraftScope("p-1")).not.toBe(joinDraftScope("p-1", "o-1"));
  });
});
