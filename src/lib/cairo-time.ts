/**
 * Cairo time policy (B02 closure §3) — the single source of truth for
 * every date-time the product shows or accepts.
 *
 * POLICY
 * --------
 * 1. STORAGE is always UTC. Database columns are timestamptz; APIs
 *    carry ISO 8601 UTC strings; the server never stores a wall time.
 *    Nothing in this module changes a stored timestamp.
 * 2. DISPLAY is always Africa/Cairo wall time, on every surface and
 *    for every device, regardless of the server's or the device's own
 *    timezone. `formatDate` (components/format.ts) pins
 *    timeZone: "Africa/Cairo"; no display call site may format a date
 *    with the ambient (device/server) timezone.
 * 3. INPUT is always Cairo wall time. A date-time a user types or
 *    picks (create-wizard text input, confirmation-round and reopen
 *    `datetime-local` inputs) means that wall time IN CAIRO — not in
 *    the device's timezone. An organizer in London typing 23:59 gets
 *    a 23:59 Cairo deadline, the same instant an organizer in Cairo
 *    typing 23:59 gets.
 * 4. NO hardcoded offset. Cairo observes daylight saving (UTC+2 in
 *    winter, UTC+3 in summer, transitions decided by the IANA tz
 *    database). Every conversion below derives the offset from
 *    `Intl.DateTimeFormat` with timeZone "Africa/Cairo" at runtime —
 *    never `+2`, never `getTimezoneOffset()`.
 * 5. DST edge cases: a wall time inside the spring-forward gap
 *    (00:00–00:59 on the transition day) never occurs — it resolves
 *    to the first valid instant after the gap (01:00). A wall time
 *    inside the autumn fold (23:00–23:59 on the transition day)
 *    occurs twice — it resolves to the FIRST occurrence (summer
 *    offset). Both are documented, tested, and visible in the
 *    "will be saved as" preview before the user commits.
 *
 * The live B01 acceptance found the old behaviour: the create-wizard
 * preview (client, Egypt TZ) showed 11:59 PM while the group page
 * (server, UTC) showed 9:59 PM for the same deadline. The reviewer
 * patch pinned Africa/Cairo in `formatDate` only; this module extends
 * the same pin to the remaining display sites and to input parsing,
 * so the instant a user types is the instant everyone sees.
 */

/** The one timezone this product displays and accepts. */
export const CAIRO_TIME_ZONE = "Africa/Cairo";

/** Label appended to deadline values so users know which clock applies. */
export const CAIRO_TIME_LABEL = "بتوقيت القاهرة";

export type CairoWallParts = {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
};

const cairoPartsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: CAIRO_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Cairo wall-clock parts of a UTC instant (derived from ICU, never +2/+3). */
export function cairoWallParts(instant: Date): CairoWallParts {
  const parts: Record<string, number> = {};
  for (const p of cairoPartsFormatter.formatToParts(instant)) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/** Cairo's UTC offset in milliseconds at a given instant (DST-aware). */
export function cairoOffsetMs(instant: Date): number {
  const w = cairoWallParts(instant);
  const wallAsUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  // Wall parts carry second precision, so the instant's sub-second
  // part would otherwise leak into the offset (e.g. 2.99972h) and
  // break the strict-equality DST searches below. Floor the instant
  // to whole seconds first: IANA offsets are whole minutes, so the
  // result is then exact.
  return wallAsUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

function sameParts(a: CairoWallParts, b: CairoWallParts): boolean {
  return (
    a.year === b.year &&
    a.month === b.month &&
    a.day === b.day &&
    a.hour === b.hour &&
    a.minute === b.minute &&
    a.second === b.second
  );
}

function validRanges(p: CairoWallParts): boolean {
  return (
    Number.isInteger(p.year) &&
    Number.isInteger(p.month) &&
    Number.isInteger(p.day) &&
    Number.isInteger(p.hour) &&
    Number.isInteger(p.minute) &&
    Number.isInteger(p.second) &&
    p.month >= 1 &&
    p.month <= 12 &&
    p.day >= 1 &&
    p.day <= 31 &&
    p.hour >= 0 &&
    p.hour <= 23 &&
    p.minute >= 0 &&
    p.minute <= 59 &&
    p.second >= 0 &&
    p.second <= 59
  );
}

/**
 * Cairo wall time -> UTC instant. Returns null for out-of-range
 * components or impossible calendar dates (e.g. 30 February — never
 * silently rolled over to March).
 *
 * DST fold: the wall time occurs twice; the FIRST occurrence (summer
 * offset) wins. DST gap: the wall time never occurs; the first valid
 * instant after the gap (the transition instant, 01:00 wall) wins.
 */
export function cairoWallToUtcOrNull(parts: CairoWallParts): Date | null {
  if (!validRanges(parts)) return null;
  const wallAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  // Date.UTC rolls 30 February over to March — reject by probing the
  // calendar date instead of trusting the rollover.
  const probe = new Date(wallAsUtc);
  if (
    probe.getUTCFullYear() !== parts.year ||
    probe.getUTCMonth() !== parts.month - 1 ||
    probe.getUTCDate() !== parts.day
  ) {
    return null;
  }
  // Candidate offsets sampled hourly around the wall time: a 1h DST
  // jump next to it shows up as a second distinct offset. Every
  // candidate whose round-trip reproduces the requested wall time is
  // a real occurrence; the earliest is the first occurrence.
  const offsets = new Set<number>();
  for (let dh = -6; dh <= 2; dh++) {
    offsets.add(cairoOffsetMs(new Date(wallAsUtc + dh * 3_600_000)));
  }
  const matches: number[] = [];
  for (const off of offsets) {
    const candidate = wallAsUtc - off;
    if (sameParts(cairoWallParts(new Date(candidate)), parts)) matches.push(candidate);
  }
  if (matches.length > 0) return new Date(Math.min(...matches));
  // No occurrence: the wall time falls inside the spring-forward gap.
  // Binary-search the transition instant between either side of the
  // gap (the offset changes exactly once in this window for Egypt).
  const lo = wallAsUtc - 7 * 3_600_000;
  const hi = wallAsUtc + 3 * 3_600_000;
  const offHi = cairoOffsetMs(new Date(hi));
  if (cairoOffsetMs(new Date(lo)) === offHi) return new Date(wallAsUtc - offHi);
  let a = lo;
  let b = hi;
  for (let i = 0; i < 50; i++) {
    const mid = (a + b) / 2;
    if (cairoOffsetMs(new Date(mid)) === offHi) b = mid;
    else a = mid;
  }
  // b converges on the transition instant from above; floor to whole
  // seconds so the result is exactly the transition, not a hair after it.
  return new Date(Math.floor(b / 1000) * 1000);
}

/**
 * Parse a `datetime-local` value ("YYYY-MM-DDTHH:mm", optional ":ss")
 * as Cairo wall time. Returns null for anything malformed or
 * impossible. The browser's `new Date(value)` would parse it as
 * DEVICE-local time — never use that for deadlines.
 */
export function parseDatetimeLocalCairo(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  return cairoWallToUtcOrNull({
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
    hour: Number(m[4]),
    minute: Number(m[5]),
    second: m[6] === undefined ? 0 : Number(m[6]),
  });
}

/**
 * Format a UTC instant as a `datetime-local` value ("YYYY-MM-DDTHH:mm")
 * in Cairo wall time — the default shown in the organizer's deadline
 * pickers. Replaces the old `getTimezoneOffset()` trick, which
 * produced device-local wall time.
 */
export function toDatetimeLocalCairo(instant: Date): string {
  const w = cairoWallParts(instant);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}`;
}
