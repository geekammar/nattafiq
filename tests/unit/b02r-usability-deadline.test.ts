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

describe("parseDeadlineInput", () => {
  it("accepts ISO-like values with T or space, with or without seconds", () => {
    for (const value of ["2030-12-05T23:59", "2030-12-05 23:59", "2030-12-05 23:59:30"]) {
      const parsed = parseDeadlineInput(value);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.date.getFullYear()).toBe(2030);
        expect(parsed.date.getMonth()).toBe(11);
        expect(parsed.date.getDate()).toBe(5);
        expect(parsed.date.getHours()).toBe(23);
        expect(parsed.date.getMinutes()).toBe(59);
        expect(parsed.iso).toBe(parsed.date.toISOString());
      }
    }
  });

  it("accepts a date alone as end of day (23:59), year-first or day-first", () => {
    for (const value of ["2030-12-05", "2030/12/05", "05/12/2030", "05-12-2030"]) {
      const parsed = parseDeadlineInput(value);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.date.getHours()).toBe(23);
        expect(parsed.date.getMinutes()).toBe(59);
      }
    }
  });

  it("accepts day-first values with a time (05/12 = 5 December, not 12 May)", () => {
    const parsed = parseDeadlineInput("05/12/2030 10:30");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.date.getMonth()).toBe(11);
      expect(parsed.date.getDate()).toBe(5);
      expect(parsed.date.getHours()).toBe(10);
      expect(parsed.date.getMinutes()).toBe(30);
    }
  });

  it("accepts Arabic-Indic digits", () => {
    expect(normalizeDigits("٢٠٢٦-١٢-٠٥ ٢٣:٥٩")).toBe("2026-12-05 23:59");
    const parsed = parseDeadlineInput("٢٠٣٠-١٢-٠٥ ٢٣:٥٩");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.date.getFullYear()).toBe(2030);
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
