import { describe, expect, it } from "vitest";
import { formatDate } from "../../src/components/format";

describe("Cairo deadline display", () => {
  it("uses Cairo in winter and summer regardless of server timezone", () => {
    for (const iso of ["2026-12-20T21:59:00.000Z", "2026-07-20T20:59:00.000Z"]) {
      expect(formatDate(iso)).toBe(new Intl.DateTimeFormat("ar-EG", {
        dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Cairo",
      }).format(new Date(iso)));
    }
  });
});
