/**
 * B02 closure §3 — Cairo wall-time conversion (src/lib/cairo-time.ts).
 *
 * Pins the policy with exact UTC instants, so a hardcoded UTC+2 or a
 * device-local parse fails loudly: winter is UTC+2, summer is UTC+3,
 * the spring-forward gap (2026-04-24 00:00–00:59 never occurs) and the
 * autumn fold (2026-10-29 23:00–23:59 occurs twice) are covered, and a
 * round-trip sweep over all of 2026 proves the converter never drifts.
 * No database needed. All expectations are derived from the IANA
 * Africa/Cairo zone as shipped in Node 24's ICU — never from a
 * hardcoded offset.
 */
import { describe, expect, it } from "vitest";
import {
  cairoOffsetMs,
  cairoWallParts,
  cairoWallToUtcOrNull,
  parseDatetimeLocalCairo,
  toDatetimeLocalCairo,
} from "@/lib/cairo-time";

describe("cairoOffsetMs", () => {
  it("is +2h in winter and +3h in summer (DST from ICU, never hardcoded)", () => {
    expect(cairoOffsetMs(new Date("2026-01-15T12:00:00Z"))).toBe(2 * 3_600_000);
    expect(cairoOffsetMs(new Date("2026-12-20T12:00:00Z"))).toBe(2 * 3_600_000);
    expect(cairoOffsetMs(new Date("2026-07-20T12:00:00Z"))).toBe(3 * 3_600_000);
    // either side of the spring-forward transition (22:00 UTC, 2026-04-23)
    expect(cairoOffsetMs(new Date("2026-04-23T21:00:00Z"))).toBe(2 * 3_600_000);
    expect(cairoOffsetMs(new Date("2026-04-23T22:00:00Z"))).toBe(3 * 3_600_000);
    // either side of the fall-back transition (21:00 UTC, 2026-10-29)
    expect(cairoOffsetMs(new Date("2026-10-29T20:00:00Z"))).toBe(3 * 3_600_000);
    expect(cairoOffsetMs(new Date("2026-10-29T21:00:00Z"))).toBe(2 * 3_600_000);
  });
});

describe("cairoWallToUtcOrNull", () => {
  it("converts winter wall time at UTC+2", () => {
    const d = cairoWallToUtcOrNull({ year: 2030, month: 12, day: 5, hour: 23, minute: 59, second: 0 });
    expect(d?.toISOString()).toBe("2030-12-05T21:59:00.000Z");
  });

  it("converts summer wall time at UTC+3", () => {
    const d = cairoWallToUtcOrNull({ year: 2030, month: 7, day: 5, hour: 23, minute: 59, second: 0 });
    expect(d?.toISOString()).toBe("2030-07-05T20:59:00.000Z");
  });

  it("resolves a spring-forward gap wall time to the first valid instant after the gap", () => {
    // 2026-04-24 00:30 never occurs in Cairo (00:00 -> 01:00). The
    // transition instant is 2026-04-23T22:00:00Z, whose wall time is 01:00.
    const d = cairoWallToUtcOrNull({ year: 2026, month: 4, day: 24, hour: 0, minute: 30, second: 0 });
    expect(d?.toISOString()).toBe("2026-04-23T22:00:00.000Z");
    expect(cairoWallParts(d!)).toMatchObject({ year: 2026, month: 4, day: 24, hour: 1, minute: 0 });
  });

  it("resolves an autumn fold wall time to its FIRST occurrence (summer offset)", () => {
    // 2026-10-29 23:30 occurs twice: 20:30 UTC (EEST, first) and
    // 21:30 UTC (EET, second). First occurrence wins.
    const d = cairoWallToUtcOrNull({ year: 2026, month: 10, day: 29, hour: 23, minute: 30, second: 0 });
    expect(d?.toISOString()).toBe("2026-10-29T20:30:00.000Z");
  });

  it("rejects impossible dates and out-of-range components (never rolls over)", () => {
    for (const parts of [
      { year: 2026, month: 2, day: 30, hour: 10, minute: 0, second: 0 },
      { year: 2026, month: 13, day: 1, hour: 10, minute: 0, second: 0 },
      { year: 2026, month: 0, day: 10, hour: 10, minute: 0, second: 0 },
      { year: 2026, month: 12, day: 32, hour: 10, minute: 0, second: 0 },
      { year: 2026, month: 12, day: 5, hour: 25, minute: 0, second: 0 },
      { year: 2026, month: 12, day: 5, hour: 10, minute: 60, second: 0 },
      { year: 2026, month: 12, day: 5, hour: 10, minute: 0, second: 60 },
    ]) {
      expect(cairoWallToUtcOrNull(parts), JSON.stringify(parts)).toBeNull();
    }
  });

  it("round-trips every sampled wall time in 2026 (except the one gap hour)", () => {
    // Three wall times a day, all year: each must survive wall -> UTC
    // -> wall unchanged. The gap hour 2026-04-24 00:xx is excluded —
    // it resolves to 01:00 by design (covered above).
    for (let day = 0; day < 365; day++) {
      const base = Date.UTC(2026, 0, 1 + day);
      for (const [hour, minute] of [[0, 30], [12, 0], [23, 59]] as const) {
        const probe = new Date(base);
        const parts = {
          year: probe.getUTCFullYear(),
          month: probe.getUTCMonth() + 1,
          day: probe.getUTCDate(),
          hour,
          minute,
          second: 0,
        };
        if (parts.year === 2026 && parts.month === 4 && parts.day === 24 && hour === 0) continue;
        const utc = cairoWallToUtcOrNull(parts);
        expect(utc, JSON.stringify(parts)).not.toBeNull();
        expect(cairoWallParts(utc!), JSON.stringify(parts)).toEqual(parts);
      }
    }
  });

  it("round-trips every 15 minutes across both transition days", () => {
    for (const [y, m, d] of [[2026, 4, 24], [2026, 10, 29]] as const) {
      for (let mins = 0; mins < 24 * 60; mins += 15) {
        const parts = { year: y, month: m, day: d, hour: Math.floor(mins / 60), minute: mins % 60, second: 0 };
        const utc = cairoWallToUtcOrNull(parts);
        expect(utc, JSON.stringify(parts)).not.toBeNull();
        const back = cairoWallParts(utc!);
        if (y === 2026 && m === 4 && d === 24 && parts.hour === 0) {
          // gap hour -> first valid instant, wall 01:00
          expect(back).toMatchObject({ year: 2026, month: 4, day: 24, hour: 1, minute: 0 });
        } else {
          expect(back, JSON.stringify(parts)).toEqual(parts);
        }
      }
    }
  });
});

describe("parseDatetimeLocalCairo", () => {
  it("parses datetime-local values as Cairo wall time, with or without seconds", () => {
    expect(parseDatetimeLocalCairo("2026-12-20T23:59")?.toISOString()).toBe("2026-12-20T21:59:00.000Z");
    expect(parseDatetimeLocalCairo("2026-07-20T23:59:30")?.toISOString()).toBe("2026-07-20T20:59:30.000Z");
    // date-only default semantics live in the wizard; datetime-local
    // itself has no date-only form.
    expect(parseDatetimeLocalCairo("2026-12-20")).toBeNull();
    expect(parseDatetimeLocalCairo("2026-12-20 23:59")).toBeNull();
    expect(parseDatetimeLocalCairo("2026-02-30T10:00")).toBeNull();
    expect(parseDatetimeLocalCairo("not-a-date")).toBeNull();
    expect(parseDatetimeLocalCairo("")).toBeNull();
  });
});

describe("toDatetimeLocalCairo", () => {
  it("formats UTC instants as Cairo wall time for datetime-local defaults", () => {
    expect(toDatetimeLocalCairo(new Date("2026-12-20T21:59:00.000Z"))).toBe("2026-12-20T23:59");
    expect(toDatetimeLocalCairo(new Date("2026-07-20T20:59:00.000Z"))).toBe("2026-07-20T23:59");
    // round-trip: the value a picker shows parses back to the same instant
    expect(parseDatetimeLocalCairo(toDatetimeLocalCairo(new Date("2026-12-20T21:59:00.000Z")))?.toISOString()).toBe(
      "2026-12-20T21:59:00.000Z",
    );
  });
});
