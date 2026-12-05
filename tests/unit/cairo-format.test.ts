import { describe, expect, it } from "vitest";
import { formatDate } from "../../src/components/format";
import { cairoWallParts } from "../../src/lib/cairo-time";

/** Arabic-Indic / Eastern Arabic digits -> Latin, for assertions. */
function latin(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
}

describe("Cairo deadline display", () => {
  it("uses Cairo in winter and summer regardless of server timezone", () => {
    for (const iso of ["2026-12-20T21:59:00.000Z", "2026-07-20T20:59:00.000Z"]) {
      expect(formatDate(iso)).toBe(new Intl.DateTimeFormat("ar-EG", {
        dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Cairo",
      }).format(new Date(iso)));
    }
  });

  it("renders the same Cairo wall time from different UTC instants in winter vs summer (DST, never +2)", () => {
    // Winter: 21:59 UTC == 23:59 Cairo (UTC+2). Summer: 20:59 UTC ==
    // 23:59 Cairo (UTC+3). The same wall time, one hour apart in UTC —
    // a hardcoded +2 would render the summer deadline as 22:59.
    expect(latin(formatDate("2026-12-20T21:59:00.000Z"))).toContain("11:59");
    expect(latin(formatDate("2026-07-20T20:59:00.000Z"))).toContain("11:59");
    expect(cairoWallParts(new Date("2026-12-20T21:59:00.000Z"))).toMatchObject({
      year: 2026, month: 12, day: 20, hour: 23, minute: 59,
    });
    expect(cairoWallParts(new Date("2026-07-20T20:59:00.000Z"))).toMatchObject({
      year: 2026, month: 7, day: 20, hour: 23, minute: 59,
    });
  });

  it("is identical under a far-away device timezone (the old UTC-vs-EET split)", () => {
    // The live B01 acceptance showed 9:59 PM (server, UTC) vs 11:59 PM
    // (client, EET) for the same deadline. With the Cairo pin, the
    // rendered wall time must not move when the ambient timezone does.
    const before = formatDate("2026-12-20T21:59:00.000Z");
    const prevTz = process.env.TZ;
    try {
      for (const tz of ["Pacific/Kiritimati", "America/New_York", "Asia/Tokyo"]) {
        process.env.TZ = tz;
        expect(formatDate("2026-12-20T21:59:00.000Z")).toBe(before);
      }
    } finally {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    }
    expect(latin(before)).toContain("11:59");
  });

  it("returns — for null, undefined, and invalid dates (never a rolled-over date)", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate("not-a-date")).toBe("—");
    expect(formatDate("2026-13-40T99:99:00.000Z")).toBe("—");
  });
});
