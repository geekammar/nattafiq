/**
 * Join/amend draft cache (B02f round 6 — live-acceptance defect,
 * 2026-12-09).
 *
 * The quantity draft lives in React state, initialised to the
 * form's default ("1" for join, the current reservation quantity
 * for amend). Any REMOUNT of the form resets it to that default —
 * and the live snap signature in rounds 2–5 is exactly a reset to
 * the initial value at the click (join 2 -> 1; amend 3 -> 2, the
 * current reservation quantity). The mount-effect restore runs
 * after paint (useEffect), so between the remount and the restore
 * the form paints the default — and a click in that window (or a
 * capture that reads the DOM as-is) persists the default as the
 * user's choice (brief F2).
 *
 * This module is the first layer of the remount-proof draft: a
 * module-level cache, keyed by form scope, updated on EVERY draft
 * change. Module scope survives remounts within the page lifetime
 * (soft navigation, RSC re-fetch remount, Clerk branch swap) but
 * is empty on a full page load — so the lazy `useState` initializer
 * that reads it is hydration-safe: SSR and the first client render
 * both see "no cached draft" and render the default, while a
 * remount initialises straight from the user's last draft with no
 * snap window at all. Cross-load survival still comes from the
 * intent stores (join) — the cache is deliberately page-lifetime
 * only, and it is cleared when the draft is fulfilled (successful
 * join) so a later visit starts fresh.
 *
 * The cache holds only a quantity draft string for a group/offer or
 * a participation — the same data the page already renders. No
 * identity, no token, no personal data.
 */

const cache = new Map<string, string>();

/** Scope key for a join-form draft (one draft per group + offer). */
export function joinDraftScope(groupId: string, offerVersionId: string): string {
  return `join:${groupId}:${offerVersionId}`;
}

/** Scope key for an amend-form draft (one draft per participation). */
export function amendDraftScope(participationId: string): string {
  return `amend:${participationId}`;
}

export function getCachedDraft(scope: string): string | null {
  return cache.get(scope) ?? null;
}

export function setCachedDraft(scope: string, draft: string): void {
  cache.set(scope, draft);
}

export function clearCachedDraft(scope: string): void {
  cache.delete(scope);
}
