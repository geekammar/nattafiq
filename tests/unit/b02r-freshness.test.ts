import { describe, expect, it } from "vitest";
import {
  FRESHNESS_BASE_POLL_MS,
  FRESHNESS_CHANNEL,
  FRESHNESS_EVENT,
  FRESHNESS_MAX_POLL_MS,
  RefreshGate,
  createInvalidationSignal,
  isValidInvalidationSignal,
  matchesSignal,
  nextPollDelayMs,
  shouldPoll,
} from "@/shared/freshness";

describe("freshness signals (invalidation only, never data)", () => {
  it("exposes the stable channel and window event names", () => {
    expect(FRESHNESS_CHANNEL).toBe("nattafiq-invalidate");
    expect(FRESHNESS_EVENT).toBe("nattafiq:invalidate");
  });

  it("creates a slug-scoped signal and a generic signal", () => {
    expect(createInvalidationSignal("ymDQ_wjX5vHcpTbovktvJQ")).toEqual({
      scope: "group",
      slug: "ymDQ_wjX5vHcpTbovktvJQ",
    });
    expect(createInvalidationSignal()).toEqual({ scope: "all" });
    expect(createInvalidationSignal(null)).toEqual({ scope: "all" });
    expect(createInvalidationSignal("")).toEqual({ scope: "all" });
  });

  it("rejects slugs outside the server-issued shape", () => {
    expect(() => createInvalidationSignal("has space")).toThrow(RangeError);
    expect(() => createInvalidationSignal("slug/with/slashes")).toThrow(RangeError);
    expect(() => createInvalidationSignal("a".repeat(65))).toThrow(RangeError);
  });

  it("accepts exactly the two signal shapes", () => {
    expect(isValidInvalidationSignal({ scope: "all" })).toBe(true);
    expect(isValidInvalidationSignal({ scope: "group" })).toBe(true);
    expect(isValidInvalidationSignal({ scope: "group", slug: "abc-123_X" })).toBe(true);
  });

  it("rejects everything else — including extra keys carrying data", () => {
    expect(isValidInvalidationSignal(null)).toBe(false);
    expect(isValidInvalidationSignal("nattafiq-invalidate")).toBe(false);
    expect(isValidInvalidationSignal({})).toBe(false);
    expect(isValidInvalidationSignal({ scope: "group", slug: "abc", quantity: 2 })).toBe(false);
    expect(isValidInvalidationSignal({ scope: "group", slug: "abc", userId: "u1" })).toBe(false);
    expect(isValidInvalidationSignal({ scope: "all", slug: "abc" })).toBe(false);
    expect(isValidInvalidationSignal({ scope: "GROUP", slug: "abc" })).toBe(false);
    expect(isValidInvalidationSignal({ scope: "group", slug: "bad slug!" })).toBe(false);
    expect(isValidInvalidationSignal({ scope: "group", slug: 42 })).toBe(false);
    expect(isValidInvalidationSignal(["group"])).toBe(false);
  });

  it("matches a scoped signal only to its slug; generic matches all", () => {
    const scoped = { scope: "group", slug: "abc" } as const;
    expect(matchesSignal(scoped, "abc")).toBe(true);
    expect(matchesSignal(scoped, "other")).toBe(false);
    expect(matchesSignal(scoped, null)).toBe(false);
    expect(matchesSignal({ scope: "group" }, "anything")).toBe(true);
    expect(matchesSignal({ scope: "all" }, "anything")).toBe(true);
    expect(matchesSignal({ scope: "all" }, null)).toBe(true);
    expect(matchesSignal({ scope: "group", slug: "abc", quantity: 2 }, "abc")).toBe(false);
    expect(matchesSignal(null, "abc")).toBe(false);
  });
});

describe("freshness polling policy", () => {
  it("starts at the 15s base and doubles per failure up to the cap", () => {
    expect(nextPollDelayMs(0)).toBe(FRESHNESS_BASE_POLL_MS);
    expect(nextPollDelayMs(0)).toBe(15_000);
    expect(nextPollDelayMs(1)).toBe(30_000);
    expect(nextPollDelayMs(2)).toBe(60_000);
    expect(nextPollDelayMs(3)).toBe(FRESHNESS_MAX_POLL_MS);
    expect(nextPollDelayMs(3)).toBe(120_000);
    expect(nextPollDelayMs(10)).toBe(120_000);
    expect(nextPollDelayMs(-1)).toBe(15_000);
  });

  it("rejects an invalid base/max window", () => {
    expect(() => nextPollDelayMs(0, 0)).toThrow(RangeError);
    expect(() => nextPollDelayMs(0, 15_000, 10_000)).toThrow(RangeError);
  });

  it("polls only when visible, online, and non-terminal", () => {
    expect(shouldPoll({ visible: true, online: true, terminal: false })).toBe(true);
    expect(shouldPoll({ visible: false, online: true, terminal: false })).toBe(false);
    expect(shouldPoll({ visible: true, online: false, terminal: false })).toBe(false);
    expect(shouldPoll({ visible: true, online: true, terminal: true })).toBe(false);
    expect(shouldPoll({ visible: false, online: false, terminal: true })).toBe(false);
  });
});

describe("RefreshGate (no overlapping refreshes)", () => {
  it("allows the first refresh and coalesces bursts inside the window", () => {
    const gate = new RefreshGate(1_000);
    expect(gate.tryAcquire(10_000)).toBe(true);
    expect(gate.tryAcquire(10_000)).toBe(false);
    expect(gate.tryAcquire(10_500)).toBe(false);
    expect(gate.tryAcquire(10_999)).toBe(false);
    expect(gate.tryAcquire(11_000)).toBe(true);
    expect(gate.tryAcquire(11_001)).toBe(false);
  });

  it("reset() forgets the last run; gates are independent", () => {
    const a = new RefreshGate(1_000);
    const b = new RefreshGate(1_000);
    expect(a.tryAcquire(0)).toBe(true);
    expect(b.tryAcquire(0)).toBe(true);
    a.reset();
    expect(a.tryAcquire(0)).toBe(true);
    expect(b.tryAcquire(0)).toBe(false);
  });

  it("rejects a negative window", () => {
    expect(() => new RefreshGate(-1)).toThrow(RangeError);
  });
});
