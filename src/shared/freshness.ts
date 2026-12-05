/**
 * Freshness — cross-tab / cross-device invalidation signals + adaptive
 * polling policy (B02 integrated repair, Defect 2).
 *
 * Live acceptance found a group page open in another tab NEVER updated
 * on its own: router.refresh() only revalidates the tab where the
 * mutation happened, and there was no polling, no focus/visibility
 * revalidation, and no BroadcastChannel anywhere.
 *
 * This module is the PURE, framework-free half of the fix (no DOM, no
 * React, no Next.js) so it can be unit-tested in node:
 *
 * - Invalidation signals: the ONLY thing ever broadcast. A signal
 *   carries a group slug at most — NEVER group data, user data,
 *   quantities, prices, or tokens. Receiving a signal only ever
 *   triggers a re-fetch of authoritative server data via
 *   router.refresh(); it is never itself treated as data.
 * - Polling policy: adaptive interval with exponential backoff on
 *   failure, paused while hidden/offline, stopped for terminal groups,
 *   never overlapping (RefreshGate coalescing). Failure is observed
 *   with probeServerReachable() (GET /api/v1/healthz): router.refresh()
 *   is fire-and-forget and cannot report a silent RSC failure, so the
 *   poll loop must not treat "refresh was called" as "refresh worked".
 *
 * The DOM/React half lives in src/components/freshness.tsx
 * (BroadcastChannel wiring, window event, useFreshness hook,
 * FreshnessSync component). No WebSockets, no Redis, no paid infra.
 */

/** BroadcastChannel name shared by every tab of this origin. */
export const FRESHNESS_CHANNEL = "nattafiq-invalidate" as const;

/**
 * Stable window event name for invalidation. Client-fetched components
 * subscribe to it with window.addEventListener(FRESHNESS_EVENT, ...):
 * the integrator wires the invitation list to this event (the list
 * itself is owned by another workstream — this module only defines and
 * fires the event). The event detail is an InvalidationSignal.
 */
export const FRESHNESS_EVENT = "nattafiq:invalidate" as const;

/** First poll delay for a visible, online, non-terminal group view. */
export const FRESHNESS_BASE_POLL_MS = 15_000;
/** Backoff ceiling for the poll delay after consecutive failures. */
export const FRESHNESS_MAX_POLL_MS = 120_000;
/** Minimum gap between two router.refresh() calls from any trigger. */
export const FRESHNESS_MIN_REFRESH_INTERVAL_MS = 1_000;

/**
 * The only payload ever broadcast. `slug` narrows the signal to one
 * group page; omitting it means "every group view, refresh". There is
 * deliberately no other field: anything else (quantities, prices,
 * user ids, tokens) would leak data to every open tab and must never
 * be added here.
 */
export type InvalidationSignal = { scope: "group"; slug?: string } | { scope: "all" };

/**
 * Public group slugs are the short random ids issued by the server
 * (see groups service: public_slug). Accept only that shape so a
 * compromised or buggy tab cannot smuggle arbitrary strings through
 * the channel; anything else is dropped by the receiver.
 */
const SLUG_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Build a signal for one group, or a generic signal when no slug is known. */
export function createInvalidationSignal(slug?: string | null): InvalidationSignal {
  if (slug !== undefined && slug !== null && slug !== "") {
    if (!SLUG_PATTERN.test(slug)) {
      throw new RangeError("invalid group slug in invalidation signal");
    }
    return { scope: "group", slug };
  }
  return { scope: "all" };
}

/**
 * Strictly validate an inbound signal (BroadcastChannel messages are
 * same-origin, but a stale tab or a buggy sender can still post junk).
 * Returns false for anything that is not exactly one of the two signal
 * shapes — including objects with extra keys, which is how sensitive
 * data would try to sneak in. Receivers must drop invalid signals.
 */
export function isValidInvalidationSignal(value: unknown): value is InvalidationSignal {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (record.scope === "all") {
    return keys.length === 1;
  }
  if (record.scope === "group") {
    if (keys.length > 2 || keys.length < 1) return false;
    if (!keys.every((k) => k === "scope" || k === "slug")) return false;
    if (record.slug === undefined) return true;
    return typeof record.slug === "string" && SLUG_PATTERN.test(record.slug);
  }
  return false;
}

/**
 * Does this signal apply to the group view with the given slug?
 * A group-scoped signal with a slug matches only that slug; a generic
 * signal (scope "all", or a group signal without a slug) matches every
 * view. Invalid signals never match.
 */
export function matchesSignal(signal: unknown, slug?: string | null): boolean {
  if (!isValidInvalidationSignal(signal)) return false;
  if (signal.scope === "all") return true;
  if (signal.slug === undefined) return true;
  return slug !== undefined && slug !== null && signal.slug === slug;
}

/**
 * Adaptive poll delay: base interval, doubling per consecutive
 * failure, capped at max. 0 (or negative) failures means "healthy" —
 * the base interval. The caller resets its failure count after any
 * successful refresh.
 */
export function nextPollDelayMs(
  consecutiveFailures: number,
  baseMs: number = FRESHNESS_BASE_POLL_MS,
  maxMs: number = FRESHNESS_MAX_POLL_MS,
): number {
  if (!Number.isFinite(baseMs) || baseMs <= 0) {
    throw new RangeError("baseMs must be a positive finite number");
  }
  if (!Number.isFinite(maxMs) || maxMs < baseMs) {
    throw new RangeError("maxMs must be finite and >= baseMs");
  }
  const failures = Math.max(0, Math.floor(consecutiveFailures));
  if (failures === 0) return baseMs;
  // 2 ** failures grows fast; cap the exponent so the multiply cannot
  // overflow before the min() clamps it.
  const doubled = baseMs * 2 ** Math.min(failures, 30);
  return Math.min(doubled, maxMs);
}

/**
 * Server-reachability probe for the poll loop (B02 closure §6).
 *
 * The gap it closes: `router.refresh()` is fire-and-forget — it
 * returns void and never reports whether the RSC revalidation it
 * triggered actually succeeded. The old poll loop therefore reset
 * its failure count on every tick and the backoff above could never
 * engage: a tab whose RSC refreshes were silently failing (server
 * down, DB down, network drop mid-fetch) kept polling at the 15s
 * base rate forever, hammering a failing server.
 *
 * The probe gives the poll loop a real success signal without new
 * infrastructure: it calls the existing no-auth, no-PII health
 * endpoint (GET /api/v1/healthz). Reachable means HTTP 2xx AND
 * `status === "ok"` — healthz answers 200 with `"degraded"` while
 * the database is down, and a degraded server cannot serve an RSC
 * refresh either, so that counts as a failure too. Any throw,
 * abort, non-2xx, or non-"ok" body is a failure. The caller
 * (useFreshness) refreshes only after a successful probe and
 * increments its failure count — driving nextPollDelayMs() — on a
 * failed one; the probe itself never throws.
 *
 * The fetcher is injected so this stays pure and unit-testable (the
 * hook passes the global fetch). The caller owns the timeout: pass
 * an AbortSignal (e.g. AbortSignal.timeout(5_000)) so a hung probe
 * cannot stall the poll loop.
 */
export type HealthFetcher = (
  url: string,
  init: {
    method: string;
    cache: "no-store";
    credentials: "same-origin";
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

export async function probeServerReachable(
  fetcher: HealthFetcher,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const res = await fetcher("/api/v1/healthz", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { status?: unknown };
    return body.status === "ok";
  } catch {
    return false;
  }
}

export interface PollState {
  /** document.visibilityState === "visible" (or unknown — assume visible). */
  visible: boolean;
  /** navigator.onLine (or unknown — assume online). */
  online: boolean;
  /** Group lifecycle is terminal (COMPLETED / CLOSED_WITH_ISSUES / CANCELLED / EXPIRED). */
  terminal: boolean;
}

/**
 * Poll only while the view is visible, the device is online, and the
 * group can still change. Hidden tabs pause (no background churn);
 * offline pauses (no failed requests); terminal groups stop entirely
 * (their server data can no longer change).
 */
export function shouldPoll(state: PollState): boolean {
  return state.visible && state.online && !state.terminal;
}

/**
 * Coalesces refresh triggers (BroadcastChannel message, focus,
 * visibility restore, online event, poll tick) so a burst of triggers
 * never fires overlapping router.refresh() calls. At most one refresh
 * per minIntervalMs; later triggers inside the window are dropped, not
 * queued — the next poll tick or focus event picks up any stragglers.
 * `nowMs` is injected so the logic is unit-testable without timers.
 */
export class RefreshGate {
  private lastRefreshAtMs: number | null = null;

  constructor(private readonly minIntervalMs: number = FRESHNESS_MIN_REFRESH_INTERVAL_MS) {
    if (!Number.isFinite(minIntervalMs) || minIntervalMs < 0) {
      throw new RangeError("minIntervalMs must be a finite non-negative number");
    }
  }

  /** True when a refresh may run now; records the run. False when still inside the window. */
  tryAcquire(nowMs: number): boolean {
    if (this.lastRefreshAtMs === null || nowMs - this.lastRefreshAtMs >= this.minIntervalMs) {
      this.lastRefreshAtMs = nowMs;
      return true;
    }
    return false;
  }

  /** Forget the last run (tests / unmount). */
  reset(): void {
    this.lastRefreshAtMs = null;
  }
}
