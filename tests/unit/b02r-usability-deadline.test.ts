/**
 * B02 repair (usability) — typed deadline input: parser unit tests.
 *
 * The wizard's old datetime-local input did not accept directly typed
 * values on mobile. The new text input parses what the user types;
 * these tests pin the accepted formats and the strict rejections.
 * No database needed.
 */
import { describe, expect, it } from "vitest";
import { deadlineError, normalizeDigits, parseDeadlineInput } from "@/lib/deadline-input";
import { cairoWallParts } from "@/lib/cairo-time";

describe("parseDeadlineInput", () => {
  it("accepts ISO-like values with T or space, with or without seconds", () => {
    for (const value of ["2030-12-05T23:59", "2030-12-05 23:59", "2030-12-05 23:59:30"]) {
      const parsed = parseDeadlineInput(value);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        // Cairo wall time, winter (UTC+2): 23:59 Cairo == 21:59 UTC
        // (23:59:30 -> 21:59:30 UTC). Device-local getters are
        // deliberately NOT used: the result must not depend on the
        // device's timezone.
        expect(cairoWallParts(parsed.date)).toMatchObject({
          year: 2030, month: 12, day: 5, hour: 23, minute: 59,
        });
        expect(parsed.iso).toBe(parsed.date.toISOString());
      }
    }
    const winter = parseDeadlineInput("2030-12-05T23:59");
    expect(winter.ok).toBe(true);
    if (winter.ok) expect(winter.iso).toBe("2030-12-05T21:59:00.000Z");
    const withSeconds = parseDeadlineInput("2030-12-05 23:59:30");
    expect(withSeconds.ok).toBe(true);
    if (withSeconds.ok) expect(withSeconds.iso).toBe("2030-12-05T21:59:30.000Z");
  });

  it("uses the summer offset in summer (UTC+3, never a hardcoded +2)", () => {
    const parsed = parseDeadlineInput("2030-07-05 23:59");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.iso).toBe("2030-07-05T20:59:00.000Z");
  });

  it("is identical on a device outside Egypt (typed wall time is Cairo wall time)", () => {
    const prevTz = process.env.TZ;
    try {
      for (const tz of ["America/New_York", "Pacific/Kiritimati", "UTC"]) {
        process.env.TZ = tz;
        const parsed = parseDeadlineInput("2030-12-05 23:59");
        expect(parsed.ok).toBe(true);
        if (parsed.ok) expect(parsed.iso).toBe("2030-12-05T21:59:00.000Z");
      }
    } finally {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    }
  });

  it("resolves DST gap and fold wall times like cairo-time does", () => {
    // Spring-forward gap: 2026-04-24 00:30 never occurs -> 01:00 wall.
    const gap = parseDeadlineInput("2026-04-24 00:30");
    expect(gap.ok).toBe(true);
    if (gap.ok) expect(gap.iso).toBe("2026-04-23T22:00:00.000Z");
    // Autumn fold: 2026-10-29 23:30 occurs twice -> first occurrence.
    const fold = parseDeadlineInput("2026-10-29 23:30");
    expect(fold.ok).toBe(true);
    if (fold.ok) expect(fold.iso).toBe("2026-10-29T20:30:00.000Z");
  });

  it("accepts a date alone as end of day (23:59), year-first or day-first", () => {
    for (const value of ["2030-12-05", "2030/12/05", "05/12/2030", "05-12-2030"]) {
      const parsed = parseDeadlineInput(value);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(cairoWallParts(parsed.date)).toMatchObject({ hour: 23, minute: 59 });
        expect(parsed.iso).toBe("2030-12-05T21:59:00.000Z");
      }
    }
  });

  it("accepts day-first values with a time (05/12 = 5 December, not 12 May)", () => {
    const parsed = parseDeadlineInput("05/12/2030 10:30");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(cairoWallParts(parsed.date)).toMatchObject({ year: 2030, month: 12, day: 5, hour: 10, minute: 30 });
      expect(parsed.iso).toBe("2030-12-05T08:30:00.000Z");
    }
  });

  it("accepts Arabic-Indic digits", () => {
    expect(normalizeDigits("٢٠٢٦-١٢-٠٥ ٢٣:٥٩")).toBe("2026-12-05 23:59");
    const parsed = parseDeadlineInput("٢٠٣٠-١٢-٠٥ ٢٣:٥٩");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(cairoWallParts(parsed.date)).toMatchObject({ year: 2030, month: 12, day: 5, hour: 23, minute: 59 });
      expect(parsed.iso).toBe("2030-12-05T21:59:00.000Z");
    }
  });

  it("rejects garbage, impossible dates, and out-of-range times (never rolls over)", () => {
    for (const value of [
      "",
      "hello",
      "2026-13-01",
      "2026-00-10",
      "2026-02-30",
      "2026-12-05 25:00",
      "2026-12-05 23:60",
      "2026-12-05 23:59:60",
      "12/05/2026 10:30 extra",
      "2026/13/05",
      "32/12/2026",
      "2026-12-05T",
      "2026-12-05 10",
    ]) {
      expect(parseDeadlineInput(value).ok, value).toBe(false);
    }
  });
});

describe("deadlineError", () => {
  const now = new Date("2026-12-02T00:00:00Z").getTime();

  it("empty -> pick a deadline; past -> must be in the future; future -> null", () => {
    expect(deadlineError("", now)).toBe("حدّد موعد انتهاء التجميع.");
    expect(deadlineError("2026-12-01 23:59", now)).toBe("موعد الانتهاء يجب أن يكون في المستقبل.");
    expect(deadlineError("2026-12-05 23:59", now)).toBeNull();
  });

  it("invalid format -> the format message with the example", () => {
    const err = deadlineError("not a date", now);
    expect(err).toContain("صيغة التاريخ غير صحيحة");
    expect(err).toContain("2026-12-05 23:59");
  });
});
