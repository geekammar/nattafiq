/**
 * Deadline input parsing — typed date-time values for the create-group
 * wizard (B02 repair, workstream 5 — usability).
 *
 * The live B01 acceptance found the old `<input type="datetime-local">`
 * did not accept directly typed values on mobile: the value had to be
 * entered segment by segment through the pickers. This module replaces
 * it with a plain text input the user can TYPE into, on mobile and
 * desktop, accepting the formats people actually type:
 *
 *   - `2026-12-05 23:59` / `2026-12-05T23:59` (ISO-like, with or
 *     without seconds)
 *   - `2026-12-05` / `2026/12/05` (date only — end of day, 23:59)
 *   - `05/12/2026 23:59` / `05-12-2026 10:30` (day-first, as typed in
 *     Egypt; day is always first in the slash/dash forms)
 *   - Arabic-Indic digits (`٢٠٢٦-١٢-٠٥ ٢٣:٥٩`) are normalized.
 *
 * Values are interpreted as CAIRO wall time (timezone policy in
 * src/lib/cairo-time.ts) — NOT the device's local timezone. The old
 * version parsed with `new Date(year, month - 1, ...)` (device-local),
 * so the same typed "23:59" stored a different instant on a device
 * outside Egypt than on one in Cairo, and the stored instant drifted
 * from the wall time every display showed. The server still receives
 * an ISO UTC string and still enforces "in the future" itself
 * (groups/service createGroup: DEADLINE_PASSED). Validation is strict:
 * out-of-range components (month 13, 30 February, hour 25) are
 * rejected, never silently rolled over by the Date constructor.
 * DST gap/fold handling follows cairo-time.ts: a gap wall time
 * resolves to the first valid instant after the gap, a fold wall time
 * to its first occurrence.
 */

import { cairoWallToUtcOrNull } from "./cairo-time";

export type DeadlineParseResult =
  | { ok: true; date: Date; iso: string }
  | { ok: false; error: string };

export const DEADLINE_FORMAT_HINT = "مثال: 2026-12-05 23:59";

const INVALID_FORMAT_ERROR = `صيغة التاريخ غير صحيحة. اكتب التاريخ والوقت بهذا الشكل: ${DEADLINE_FORMAT_HINT}.`;

/** Arabic-Indic + Eastern Arabic digits -> Latin digits. */
export function normalizeDigits(value: string): string {
  return value.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) =>
    String(d.charCodeAt(0) - 0x6f0),
  );
}

function strictDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): Date | null {
  // Cairo wall time (policy: src/lib/cairo-time.ts). The old code used
  // `new Date(year, month - 1, ...)` — device-local — so the same typed
  // deadline stored a different instant abroad than in Cairo.
  // cairoWallToUtcOrNull also rejects impossible dates (30 February)
  // instead of rolling them over.
  return cairoWallToUtcOrNull({ year, month, day, hour, minute, second });
}

function parseTimePart(part: string | undefined, dateOnly: boolean): { hour: number; minute: number; second: number } | null {
  // Date-only input means "end of that day" — the collection runs
  // through the whole day the organizer typed.
  if (part === undefined) {
    return dateOnly ? { hour: 23, minute: 59, second: 0 } : null;
  }
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(part.trim());
  if (!m) return null;
  return { hour: Number(m[1]), minute: Number(m[2]), second: m[3] === undefined ? 0 : Number(m[3]) };
}

/**
 * Parse a typed deadline. Empty input is invalid (the wizard reports
 * "حدّد موعد انتهاء التجميع." for it separately via
 * deadlineError); this function only answers "is this a real date?".
 */
export function parseDeadlineInput(raw: string): DeadlineParseResult {
  const value = normalizeDigits(raw).trim();
  if (value === "") return { ok: false, error: INVALID_FORMAT_ERROR };
  // Split off an optional time part ("... 23:59" or "...T23:59").
  const [datePart, timePart] = value.split(/[T ]/, 2);
  if (datePart === undefined || datePart === "") return { ok: false, error: INVALID_FORMAT_ERROR };
  if (value.split(/[T ]/).length > 2) return { ok: false, error: INVALID_FORMAT_ERROR };
  const time = parseTimePart(timePart, true);
  if (time === null) return { ok: false, error: INVALID_FORMAT_ERROR };

  // Year-first: YYYY-MM-DD or YYYY/MM/DD.
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(datePart);
  if (ymd) {
    const date = strictDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]), time.hour, time.minute, time.second);
    if (date === null) return { ok: false, error: INVALID_FORMAT_ERROR };
    return { ok: true, date, iso: date.toISOString() };
  }
  // Day-first: DD/MM/YYYY or DD-MM-YYYY.
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(datePart);
  if (dmy) {
    const date = strictDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]), time.hour, time.minute, time.second);
    if (date === null) return { ok: false, error: INVALID_FORMAT_ERROR };
    return { ok: true, date, iso: date.toISOString() };
  }
  return { ok: false, error: INVALID_FORMAT_ERROR };
}

/**
 * Wizard validation for the deadline field: the exact Arabic message to
 * show, or null when the value is acceptable. `nowMs` is injectable for
 * tests; the live wizard passes Date.now().
 */
export function deadlineError(raw: string, nowMs: number = Date.now()): string | null {
  if (raw.trim() === "") return "حدّد موعد انتهاء التجميع.";
  const parsed = parseDeadlineInput(raw);
  if (!parsed.ok) return parsed.error;
  if (parsed.date.getTime() <= nowMs) return "موعد الانتهاء يجب أن يكون في المستقبل.";
  return null;
}
