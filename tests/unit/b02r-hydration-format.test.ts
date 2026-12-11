import { describe, expect, it } from "vitest";
import { formatDate } from "../../src/components/format";
import { cairoOffsetMs, cairoWallParts } from "../../src/lib/cairo-time";

/**
 * B02 closure (workstream 3) — formatDate at the 2026 Cairo DST
 * transitions. The hydration investigation found formatDate itself is
 * NOT a mismatch source (Node 24 and Chromium render the same string
 * for the same instant — verified live in the repro run), because it
 * pins timeZone Africa/Cairo and is only called from server
 * components on /g/[slug]. These tests pin the transition behaviour
 * so a future formatter change cannot silently move a deadline:
 *
 * - Spring forward (last Friday of April, 2026-04-24 00:00 -> 01:00):
 *   2026-04-23T21:00Z is 23:00 Apr 23 (+2); 2026-04-23T22:00Z is
 *   already 01:00 Apr 24 (+3) — the 00:00 wall hour never occurs.
 * - Autumn fold (last Thursday of October, 2026-10-29 24:00 -> 23:00):
 *   2026-10-29T20:00Z and 2026-10-29T21:00Z are BOTH 23:00 Oct 29
 *   (first +3, then +2) — display cannot distinguish the two
 *   occurrences, and must show the same wall time for both.
 */

/** Arabic-Indic / Eastern Arabic digits -> Latin, for assertions. */
function latin(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
}

describe("formatDate at Cairo DST transitions (2026)", () => {
  it("spring forward: the 00:00 wall hour never occurs", () => {
    expect(cairoOffsetMs(new Date("2026-04-23T21:00:00.000Z"))).toBe(2 * 3_600_000);
    expect(cairoOffsetMs(new Date("2026-04-23T22:00:00.000Z"))).toBe(3 * 3_600_000);
    expect(cairoWallParts(new Date("2026-04-23T21:00:00.000Z"))).toMatchObject({
      year: 2026, month: 4, day: 23, hour: 23, minute: 0,
    });
    expect(cairoWallParts(new Date("2026-04-23T22:00:00.000Z"))).toMatchObject({
      year: 2026, month: 4, day: 24, hour: 1, minute: 0,
    });
    // Display jumps 23:00 -> 01:00 (next day); no 00:00 deadline.
    expect(latin(formatDate("2026-04-23T21:00:00.000Z"))).toContain("11:00");
    expect(latin(formatDate("2026-04-23T22:00:00.000Z"))).toContain("1:00");
  });

  it("autumn fold: both occurrences display the same wall time", () => {
    expect(cairoOffsetMs(new Date("2026-10-29T20:00:00.000Z"))).toBe(3 * 3_600_000);
    expect(cairoOffsetMs(new Date("2026-10-29T21:00:00.000Z"))).toBe(2 * 3_600_000);
    expect(cairoWallParts(new Date("2026-10-29T20:00:00.000Z"))).toMatchObject({
      year: 2026, month: 10, day: 29, hour: 23, minute: 0,
    });
    expect(cairoWallParts(new Date("2026-10-29T21:00:00.000Z"))).toMatchObject({
      year: 2026, month: 10, day: 29, hour: 23, minute: 0,
    });
    expect(formatDate("2026-10-29T20:00:00.000Z")).toBe(formatDate("2026-10-29T21:00:00.000Z"));
    expect(latin(formatDate("2026-10-29T20:00:00.000Z"))).toContain("11:00");
  });
});
