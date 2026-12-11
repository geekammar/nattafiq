/**
 * Join intent preservation (frictionless auth, B02 repair §6 — focused slice,
 * completed in B02 closure §8; new-tab survival added in the B02 final-closure
 * repair).
 *
 * A guest selects a quantity on a public group page, then signs in. The
 * intended group, quantity and offer version must survive the round-trip
 * to /sign-in (and back) so the user returns to the same group with the
 * same quantity — never to a generic dashboard, never silently reset.
 *
 * Mechanism: `sessionStorage` is the PRIMARY store (same-tab, same-origin).
 * It survives the same-tab navigation to Clerk's in-app sign-in page and
 * back, including the hop out to Google and back, and it is NOT persistent
 * across tabs or sessions — so a stale intent cannot leak into a later visit.
 *
 * New-tab / popup survival: authentication does NOT always complete in the
 * same tab. Clerk's Google OAuth can complete in a new tab or popup, mobile
 * browsers may hand the OAuth step to a separate browser tab, and a guest
 * may open the full-page sign-in link in a new tab. `sessionStorage` is
 * per-tab, so the intent is lost in exactly those cases — the quantity
 * silently resets to 1 on return (live-acceptance defect). The fallback is
 * a short-lived `localStorage` entry (same origin, shared across tabs):
 * same payload, 30-minute TTL, cleared on successful restore or expiry.
 * The intent carries NO identity, NO token and NO personal data: only the
 * group id, the offer-version id, a quantity and a timestamp.
 *
 * Why not a redirect URL param instead: Clerk's `forceRedirectUrl` would
 * carry a query param back faithfully, but the param would live in a
 * shareable URL — a copied group link would smuggle one visitor's quantity
 * choice into another visitor's session, and a bookmarked link would
 * prefill a stale quantity forever. `localStorage` is per-browser and
 * TTL-bounded, so it cannot leak through a shared link. The redirect
 * itself already returns the user to the exact group page; the intent
 * only ever supplies the quantity prefill.
 *
 * Safety: the intent is only ever a *prefill*. The reservation itself is
 * still created by the signed-in form with explicit confirmation, and the
 * server revalidates capacity, price, offer version, deadlines and
 * authorization before committing (STALE_OFFER etc.). A mismatched or
 * expired intent is discarded, never applied. A mismatched intent is
 * NEVER cleared on mismatch — only on a successful restore or on TTL
 * expiry — so an intent naming another group stays available for that
 * group, and a same-group / changed-offer intent keeps surfacing its
 * stale notice until it expires instead of vanishing silently on the
 * first non-matching load. If storage is unavailable (private mode,
 * disabled cookies) every helper fails soft and the user simply gets
 * the default quantity of 1.
 *
 * This module is deliberately storage-agnostic: the pure helpers take a
 * minimal storage interface so unit tests run in the node environment
 * without a DOM. The `*FromSession` / `*FromLocal` wrappers are the only
 * places that touch `sessionStorage` / `localStorage`, guarded so server
 * rendering never crashes.
 */

export type JoinIntent = {
  groupId: string;
  offerVersionId: string;
  quantity: number;
  savedAt: number;
};

export const JOIN_INTENT_KEY = "nattafiq:join-intent:v1";
export const JOIN_INTENT_LOCAL_KEY = "nattafiq:join-intent:local:v1";

/** An intent older than this is discarded (the offer may have changed). */
export const JOIN_INTENT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Cross-tab fallback TTL: deliberately short. The local entry only
 * exists to bridge the auth round-trip when it lands in another tab;
 * 30 minutes covers a slow sign-in (including an email-code retry)
 * without letting a stale quantity linger into a later visit.
 */
export const JOIN_INTENT_LOCAL_TTL_MS = 30 * 60 * 1000;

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
 * `ttlMs` lets the short-lived local fallback use its own TTL.
 */
export function parseJoinIntent(
  raw: string | null | undefined,
  now: number = Date.now(),
  ttlMs: number = JOIN_INTENT_TTL_MS,
): JoinIntent | null {
  if (!raw) return null;
  const parsed = parseJoinIntentLenient(raw);
  if (parsed === null) return null;
  if (parsed.savedAt > now || now - parsed.savedAt > ttlMs) return null;
  return parsed;
}

/**
 * Parse + validate a stored intent IGNORING the TTL — shape only.
 * Lets callers tell an expired intent (offer changed / sign-in took too
 * long: surface a notice, then clear it) from a malformed one (ignore).
 * Future-dated intents are returned as-is; only the TTL check in
 * parseJoinIntent treats them as unusable.
 */
export function parseJoinIntentLenient(raw: string | null | undefined): JoinIntent | null {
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
  return { groupId, offerVersionId, quantity: qty, savedAt };
}

export function saveJoinIntent(
  storage: IntentStorage | null | undefined,
  intent: JoinIntent,
  key: string = JOIN_INTENT_KEY,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(intent));
    return true;
  } catch {
    return false;
  }
}

export function loadJoinIntent(
  storage: IntentStorage | null | undefined,
  now: number = Date.now(),
  ttlMs: number = JOIN_INTENT_TTL_MS,
  key: string = JOIN_INTENT_KEY,
): JoinIntent | null {
  if (!storage) return null;
  try {
    return parseJoinIntent(storage.getItem(key), now, ttlMs);
  } catch {
    return null;
  }
}

export function clearJoinIntent(
  storage: IntentStorage | null | undefined,
  key: string = JOIN_INTENT_KEY,
): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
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
export function hasStoredJoinIntent(
  storage: IntentStorage | null | undefined,
  key: string = JOIN_INTENT_KEY,
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(key) !== null;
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

/** `localStorage` when available (browser), null during SSR / when blocked. */
export function getLocalStorage(): IntentStorage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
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

export function saveJoinIntentToLocal(intent: JoinIntent): boolean {
  return saveJoinIntent(getLocalStorage(), intent, JOIN_INTENT_LOCAL_KEY);
}

export function loadJoinIntentFromLocal(now: number = Date.now()): JoinIntent | null {
  return loadJoinIntent(getLocalStorage(), now, JOIN_INTENT_LOCAL_TTL_MS, JOIN_INTENT_LOCAL_KEY);
}

export function clearJoinIntentFromLocal(): void {
  clearJoinIntent(getLocalStorage(), JOIN_INTENT_LOCAL_KEY);
}

export function hasStoredJoinIntentFromLocal(): boolean {
  return hasStoredJoinIntent(getLocalStorage(), JOIN_INTENT_LOCAL_KEY);
}

/**
 * Save the intent to BOTH stores: session first (primary), local as
 * the cross-tab fallback. True when at least one store accepted it.
 * `stores` is a test seam: unit tests pass memory storages; browser
 * callers omit it and the real storages are used.
 */
export type IntentStores = {
  session: IntentStorage | null;
  local: IntentStorage | null;
};

function resolveStores(stores?: IntentStores): IntentStores {
  return stores ?? { session: getSessionStorage(), local: getLocalStorage() };
}

export function saveJoinIntentToAll(intent: JoinIntent, stores?: IntentStores): boolean {
  const { session, local } = resolveStores(stores);
  const sessionSaved = saveJoinIntent(session, intent);
  const localSaved = saveJoinIntent(local, intent, JOIN_INTENT_LOCAL_KEY);
  return sessionSaved || localSaved;
}

/**
 * Load the newest valid intent from either store (B02f round 3 —
 * live-acceptance defect, 2026-12-08: the old session-first read
 * shadowed a NEWER intent in the other store — a stale session
 * entry for another group (or an older quantity for this group)
 * silently won over the fresh local entry, and the guest branch
 * never even rendered the stale notice, so the quantity reset to
 * 1 with no explanation. Each store is still validated under its
 * own TTL first (session 24h / local 30m); among the surviving
 * entries the NEWEST `savedAt` wins, session winning ties, so the
 * user's most recent choice is what restores — never an older one.
 */
export function loadJoinIntentFromAny(now: number = Date.now(), stores?: IntentStores): JoinIntent | null {
  const { session, local } = resolveStores(stores);
  const fromSession = loadJoinIntent(session, now);
  const fromLocal = loadJoinIntent(local, now, JOIN_INTENT_LOCAL_TTL_MS, JOIN_INTENT_LOCAL_KEY);
  if (fromSession && fromLocal) {
    return fromSession.savedAt >= fromLocal.savedAt ? fromSession : fromLocal;
  }
  return fromSession ?? fromLocal;
}

/** Clear the intent from both stores (successful restore). */
export function clearJoinIntentFromAll(stores?: IntentStores): void {
  const { session, local } = resolveStores(stores);
  clearJoinIntent(session);
  clearJoinIntent(local, JOIN_INTENT_LOCAL_KEY);
}

export function hasStoredJoinIntentFromAny(stores?: IntentStores): boolean {
  const { session, local } = resolveStores(stores);
  return hasStoredJoinIntent(session) || hasStoredJoinIntent(local, JOIN_INTENT_LOCAL_KEY);
}

/**
 * True when an intent naming THIS group exists in either store but is
 * expired under that store's TTL (session 24h / local 30m). A
 * well-shaped intent for another group, a malformed entry, or a
 * future-dated one is NOT expired — it is left alone.
 */
export function hasExpiredJoinIntentForGroup(
  groupId: string,
  now: number = Date.now(),
  stores?: IntentStores,
): boolean {
  const { session, local } = resolveStores(stores);
  const checks: Array<{ storage: IntentStorage | null; ttlMs: number; key: string }> = [
    { storage: session, ttlMs: JOIN_INTENT_TTL_MS, key: JOIN_INTENT_KEY },
    { storage: local, ttlMs: JOIN_INTENT_LOCAL_TTL_MS, key: JOIN_INTENT_LOCAL_KEY },
  ];
  for (const { storage, ttlMs, key } of checks) {
    if (!storage) continue;
    try {
      const parsed = parseJoinIntentLenient(storage.getItem(key));
      if (parsed && parsed.groupId === groupId && now - parsed.savedAt > ttlMs) return true;
    } catch {
      // Unreadable storage: not expired, just unavailable.
    }
  }
  return false;
}

/**
 * Clear entries that are expired under their store's TTL (session 24h /
 * local 30m). Well-shaped but unexpired entries — including mismatched
 * ones — are left untouched: only a successful restore or TTL expiry
 * clears an intent.
 */
export function clearExpiredJoinIntents(now: number = Date.now(), stores?: IntentStores): void {
  const { session, local } = resolveStores(stores);
  const checks: Array<{ storage: IntentStorage | null; ttlMs: number; key: string }> = [
    { storage: session, ttlMs: JOIN_INTENT_TTL_MS, key: JOIN_INTENT_KEY },
    { storage: local, ttlMs: JOIN_INTENT_LOCAL_TTL_MS, key: JOIN_INTENT_LOCAL_KEY },
  ];
  for (const { storage, ttlMs, key } of checks) {
    if (!storage) continue;
    try {
      const parsed = parseJoinIntentLenient(storage.getItem(key));
      if (parsed && parsed.savedAt <= now && now - parsed.savedAt > ttlMs) {
        clearJoinIntent(storage, key);
      }
    } catch {
      // Best-effort only.
    }
  }
}

export type ConsumedJoinIntent =
  | { outcome: "restored"; intent: JoinIntent }
  | { outcome: "offer-changed"; intent: JoinIntent }
  | { outcome: "expired"; intent: JoinIntent }
  | { outcome: "other-group" }
  | { outcome: "none" };

/**
 * Non-destructive read of the stored intent for this group + offer
 * version (B02f round 2 — live-acceptance defect, 2026-12-08).
 *
 * Why peek instead of consume: `consumeJoinIntent` is one-shot — it
 * clears the intent on the first successful restore. After a real
 * Clerk sign-in the group page re-renders more than once (in-modal
 * sign-in → soft navigation to the same URL → RSC re-fetch with a
 * changed tree: the reservation card appears above the join form and
 * the signed-in branch replaces the guest branch, which remounts the
 * form). The first post-auth mount consumed the intent; the remount
 * found nothing and silently reset the quantity to 1 — and the amend
 * prompt never appeared, because the intent it needed was already
 * gone. The fixture-based e2e never caught this: fixture auth is a
 * single full page load (one mount), while real Clerk auth remounts.
 *
 * `peekJoinIntent` returns the same outcomes but NEVER clears: the
 * caller re-derives quantity / amend prompt / stale notice from the
 * stored intent on every mount, so any number of remounts restores
 * the same quantity. The intent is cleared only when it is fulfilled
 * (successful join submit), explicitly dismissed (amend prompt), or
 * overwritten by a newer quantity choice — see `clearJoinIntentFromAll`
 * callers. A mismatched/expired intent is still never cleared here
 * (only on TTL expiry, via `clearExpiredJoinIntents`).
 */
export function peekJoinIntent(
  groupId: string,
  offerVersionId: string,
  now: number = Date.now(),
  stores?: IntentStores,
): ConsumedJoinIntent {
  const resolved = resolveStores(stores);
  const intent = loadJoinIntentFromAny(now, resolved);
  if (intent) {
    if (intent.groupId === groupId && intent.offerVersionId === offerVersionId) {
      return { outcome: "restored", intent };
    }
    if (intent.groupId === groupId) {
      return { outcome: "offer-changed", intent };
    }
    return { outcome: "other-group" };
  }
  if (hasExpiredJoinIntentForGroup(groupId, now, resolved)) {
    const readRaw = (storage: IntentStorage | null, key: string): string | null => {
      if (!storage) return null;
      try {
        return storage.getItem(key);
      } catch {
        return null;
      }
    };
    const candidates = [
      parseJoinIntentLenient(readRaw(resolved.session, JOIN_INTENT_KEY)),
      parseJoinIntentLenient(readRaw(resolved.local, JOIN_INTENT_LOCAL_KEY)),
    ];
    const expired = candidates.find((c) => c !== null && c.groupId === groupId) ?? null;
    if (expired) {
      return { outcome: "expired", intent: expired };
    }
  }
  return { outcome: "none" };
}

/**
 * Single owner of the "don't clear on mismatch" rule. Consume the stored
 * intent for this group + offer version:
 *  - "restored": it still names this group and this offer — the quantity
 *    is applied, and the intent is cleared from BOTH stores (one-shot).
 *  - "offer-changed": it names this group but a different offer version
 *    — the caller surfaces a stale notice; the intent is KEPT, so the
 *    notice keeps showing until the TTL expires instead of vanishing
 *    on the first non-matching load.
 *  - "expired": it named this group but its TTL ran out while the user
 *    was signing in — the caller surfaces a stale notice; the expired
 *    entry is cleared (TTL expiry is a legitimate clear).
 *  - "other-group": a valid intent for a different group — left alone
 *    (never cleared here, so it is still there when the user returns
 *    to that group). Callers surface a stale notice for it, exactly
 *    as for a changed offer: the user is told their earlier choice
 *    does not apply on THIS page, instead of silently resetting to 1.
 *  - "none": nothing stored at all.
 */
export function consumeJoinIntent(
  groupId: string,
  offerVersionId: string,
  now: number = Date.now(),
  stores?: IntentStores,
): ConsumedJoinIntent {
  const resolved = resolveStores(stores);
  const intent = loadJoinIntentFromAny(now, resolved);
  if (intent) {
    if (intent.groupId === groupId && intent.offerVersionId === offerVersionId) {
      clearJoinIntentFromAll(resolved);
      return { outcome: "restored", intent };
    }
    if (intent.groupId === groupId) {
      return { outcome: "offer-changed", intent };
    }
    return { outcome: "other-group" };
  }
  if (hasExpiredJoinIntentForGroup(groupId, now, resolved)) {
    // Recover the expired intent's payload for the notice before
    // clearing — prefer the entry naming this group when both stores
    // hold an expired intent.
    const readRaw = (storage: IntentStorage | null, key: string): string | null => {
      if (!storage) return null;
      try {
        return storage.getItem(key);
      } catch {
        return null;
      }
    };
    const candidates = [
      parseJoinIntentLenient(readRaw(resolved.session, JOIN_INTENT_KEY)),
      parseJoinIntentLenient(readRaw(resolved.local, JOIN_INTENT_LOCAL_KEY)),
    ];
    const expired = candidates.find((c) => c !== null && c.groupId === groupId) ?? null;
    clearExpiredJoinIntents(now, resolved);
    if (expired) {
      return { outcome: "expired", intent: expired };
    }
  }
  return { outcome: "none" };
}
