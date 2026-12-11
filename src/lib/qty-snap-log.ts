/**
 * Quantity snap log (B02f round 6 — live-acceptance defect,
 * 2026-12-09).
 *
 * Local diagnosis variants cannot reproduce the live 2 -> 1 snap
 * (round 6 diagnosis: 4/4 PASS locally with real typing + real
 * clicks), so the next diagnosis must OBSERVE the snap live. This
 * module is the observation channel: a small in-memory ring buffer
 * (max 200 events) recording every quantity-draft transition and
 * every event that can reset it — mounts/remounts, draft changes
 * with their cause, freshness refreshes, session flips, dialog
 * opens, submits — with the quantities before/after and the cause,
 * and nothing else.
 *
 * Privacy: an event carries only a form scope (group/offer or
 * participation id — the same ids the page already renders), the
 * quantities, and a cause label. No identity, no token, no personal
 * data, no price beyond the quantity itself. The log is exposed to
 * the page as `window.__nattafiqQtyLog()` (a function returning a
 * copy) so a live-acceptance browser task can read it, and each
 * event is also mirrored to `console.debug` for the browser console.
 * It is never sent to the server.
 */

export type QtySnapEventKind =
  | "mount"
  | "remount"
  | "draft"
  | "reset"
  | "refresh"
  | "session"
  | "dialog"
  | "submit";

export type QtySnapEvent = {
  /** ms since epoch (Date.now()). */
  t: number;
  kind: QtySnapEventKind;
  /** Form scope, e.g. `join:<groupId>:<offerVersionId>`,
   *  `amend:<participationId>`, or `page:<slug>` for refreshes. */
  scope: string;
  /** Quantity before the transition (null when not applicable). */
  qtyFrom: number | null;
  /** Quantity after the transition (null when not applicable). */
  qtyTo: number | null;
  /** What caused it: typing | blur | reconciler | capture-pointerdown |
   *  capture-checkbox | restore-layout | dom-adopt | openAuth | submit |
   *  poll | focus | visibility | signal | signed-in | signed-out | mount */
  cause: string;
  /** Short free text, never identity/token/secret. */
  detail?: string;
};

const MAX_QTY_SNAP_EVENTS = 200;

const events: QtySnapEvent[] = [];

/** Per-scope mount counter (module state resets on a full page load,
 *  so count > 1 means a soft remount within this page lifetime). */
const mountCounts = new Map<string, number>();

declare global {
  interface Window {
    __nattafiqQtyLog?: () => QtySnapEvent[];
  }
}

function exposeQtySnapLog(): void {
  if (typeof window === "undefined") return;
  if (typeof window.__nattafiqQtyLog !== "function") {
    window.__nattafiqQtyLog = getQtySnapLog;
  }
}

/**
 * Record one event. Also flags the snap signature: any draft
 * transition from a quantity > 1 down to 1 is recorded a second
 * time as a "reset" event (same cause), so the live log shows the
 * snap itself, not just the transitions around it.
 */
export function recordQtyEvent(
  kind: QtySnapEventKind,
  scope: string,
  qtyFrom: number | null,
  qtyTo: number | null,
  cause: string,
  detail?: string,
): void {
  const event: QtySnapEvent = {
    t: Date.now(),
    kind,
    scope,
    qtyFrom,
    qtyTo,
    cause,
    ...(detail !== undefined ? { detail } : {}),
  };
  events.push(event);
  if (events.length > MAX_QTY_SNAP_EVENTS) events.splice(0, events.length - MAX_QTY_SNAP_EVENTS);
  // Browser console only: in node (unit tests, SSR) the log lives in
  // memory and console.debug would only pollute test output. The
  // mirror is deliberate — live acceptance reads the snap trail from
  // the browser console as well as from window.__nattafiqQtyLog.
  /* eslint-disable no-console -- intentional live-diagnosis mirror (B02f round 6) */
  if (typeof window !== "undefined" && typeof console !== "undefined" && typeof console.debug === "function") {
    console.debug("[nattafiq-qty]", event.kind, event.scope, `${String(event.qtyFrom)}->${String(event.qtyTo)}`, event.cause);
  }
  /* eslint-enable no-console */
  if (kind === "draft" && qtyFrom !== null && qtyFrom > 1 && qtyTo === 1) {
    recordQtyEvent("reset", scope, qtyFrom, qtyTo, cause, detail);
  }
  exposeQtySnapLog();
}

/** Return a copy of the recorded events, oldest first. */
export function getQtySnapLog(): QtySnapEvent[] {
  return [...events];
}

/** Test-only: empty the buffer. */
export function clearQtySnapLog(): void {
  events.length = 0;
  mountCounts.clear();
}

/**
 * Note a form mount for a scope; returns the mount number (1 on a
 * fresh page load, > 1 on a soft remount within this page lifetime).
 */
export function noteQtyMount(scope: string): number {
  const next = (mountCounts.get(scope) ?? 0) + 1;
  mountCounts.set(scope, next);
  return next;
}
