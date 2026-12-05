/**
 * Join intent preservation (frictionless auth, B02 repair §6 — focused slice).
 *
 * A guest selects a quantity on a public group page, then signs in. The
 * intended group, quantity and offer version must survive the round-trip
 * to /sign-in (and back) so the user returns to the same group with the
 * same quantity — never to a generic dashboard, never silently reset.
 *
 * Mechanism: `sessionStorage` (same-tab, same-origin). It survives the
 * same-tab navigation to Clerk's in-app sign-in page and back, including
 * the hop out to Google and back, and it is NOT persistent across tabs
 * or sessions — so a stale intent cannot leak into a later visit. The
 * intent carries NO identity, NO token and NO personal data: only the
 * group id, the offer-version id, a quantity and a timestamp.
 *
 * Safety: the intent is only ever a *prefill*. The reservation itself is
 * still created by the signed-in form with explicit confirmation, and the
 * server revalidates capacity, price, offer version, deadlines and
 * authorization before committing (STALE_OFFER etc.). A mismatched or
 * expired intent is discarded, never applied. If storage is unavailable
 * (private mode, disabled cookies) every helper fails soft and the user
 * simply gets the default quantity of 1.
 *
 * This module is deliberately storage-agnostic: the pure helpers take a
 * minimal storage interface so unit tests run in the node environment
 * without a DOM. The `*FromSession` wrappers are the only place that
 * touches `sessionStorage`, guarded so server rendering never crashes.
 */

export type JoinIntent = {
  groupId: string;
  offerVersionId: string;
  quantity: number;
  savedAt: number;
};

export const JOIN_INTENT_KEY = "nattafiq:join-intent:v1";

/** An intent older than this is discarded (the offer may have changed). */
export const JOIN_INTENT_TTL_MS = 24 * 60 * 60 * 1000;

export const JOIN_QUANTITY_MIN = 1;
export const JOIN_QUANTITY_MAX = 1000;

export type IntentStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Clamp/validate a quantity to the join form's range; null when unusable. */
export function normalizeJoinQuantity(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const qty = Math.floor(raw);
  if (qty < JOIN_QUANTITY_MIN || qty > JOIN_QUANTITY_MAX) return null;
  return qty;
}

/**
 * Parse + validate a stored intent. Returns null for anything missing,
 * malformed, mismatched in shape, or older than the TTL — never throws.
 */
export function parseJoinIntent(raw: string | null | undefined, now: number = Date.now()): JoinIntent | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { groupId, offerVersionId, quantity, savedAt } = parsed as Record<string, unknown>;
  if (typeof groupId !== "string" || groupId === "") return null;
  if (typeof offerVersionId !== "string" || offerVersionId === "") return null;
  const qty = normalizeJoinQuantity(quantity);
  if (qty === null) return null;
  if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) return null;
  if (savedAt > now || now - savedAt > JOIN_INTENT_TTL_MS) return null;
  return { groupId, offerVersionId, quantity: qty, savedAt };
}

export function saveJoinIntent(
  storage: IntentStorage | null | undefined,
  intent: JoinIntent,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(JOIN_INTENT_KEY, JSON.stringify(intent));
    return true;
  } catch {
    return false;
  }
}

export function loadJoinIntent(
  storage: IntentStorage | null | undefined,
  now: number = Date.now(),
): JoinIntent | null {
  if (!storage) return null;
  try {
    return parseJoinIntent(storage.getItem(JOIN_INTENT_KEY), now);
  } catch {
    return null;
  }
}

export function clearJoinIntent(storage: IntentStorage | null | undefined): void {
  if (!storage) return;
  try {
    storage.removeItem(JOIN_INTENT_KEY);
  } catch {
    // Intent storage is best-effort; a stale key is discarded by TTL.
  }
}

/**
 * True when a stored intent key exists at all — even one that is
 * malformed, mismatched or expired. Lets the join form tell the user
 * their earlier quantity choice no longer applies (offer changed /
 * intent expired) instead of silently resetting to 1.
 */
export function hasStoredJoinIntent(storage: IntentStorage | null | undefined): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(JOIN_INTENT_KEY) !== null;
  } catch {
    return false;
  }
}

/** `sessionStorage` when available (browser), null during SSR / when blocked. */
export function getSessionStorage(): IntentStorage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveJoinIntentToSession(intent: JoinIntent): boolean {
  return saveJoinIntent(getSessionStorage(), intent);
}

export function loadJoinIntentFromSession(now: number = Date.now()): JoinIntent | null {
  return loadJoinIntent(getSessionStorage(), now);
}

export function clearJoinIntentFromSession(): void {
  clearJoinIntent(getSessionStorage());
}

export function hasStoredJoinIntentFromSession(): boolean {
  return hasStoredJoinIntent(getSessionStorage());
}
