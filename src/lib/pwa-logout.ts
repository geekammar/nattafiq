/**
 * Logout / account-change cache isolation.
 *
 * On sign-out (and on account switch) every cache the service worker
 * owns must be deleted so no authenticated or private content can
 * survive into the next session. The service worker itself is NOT
 * unregistered — the offline shell stays available for the signed-out
 * experience; only the cached payloads go.
 *
 * `clearAllServiceWorkerCaches` takes the CacheStorage object as a
 * parameter so it is unit-testable with a fake; the client wrapper
 * below passes the real `caches` global.
 */

export interface CacheStorageLike {
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

/**
 * Delete EVERY cache the SW owns. Returns the names that were deleted.
 * Never throws for a missing CacheStorage (e.g. an old browser) — it
 * resolves with an empty list instead, so sign-out can never be
 * blocked by cache cleanup.
 */
export async function clearAllServiceWorkerCaches(
  storage: CacheStorageLike | undefined,
): Promise<string[]> {
  if (!storage || typeof storage.keys !== "function") return [];
  const names = await storage.keys();
  const deleted: string[] = [];
  for (const name of names) {
    try {
      const ok = await storage.delete(name);
      if (ok) deleted.push(name);
    } catch {
      // One stubborn cache must not stop the rest from being deleted.
    }
  }
  return deleted;
}

/**
 * PWA-stored keys that hold sensitive state. (Today the PWA stores no
 * sensitive values — install dismissal is a non-sensitive preference
 * and is deliberately NOT in this list, so dismissing the install
 * prompt survives sign-out.)
 */
export const PWA_SENSITIVE_STORAGE_PREFIXES: readonly string[] = ["nattafiq-pwa-"];

/** Remove every PWA-stored sensitive key from a Storage-like object. */
export function clearPwaSensitiveState(storage: Storage | undefined): string[] {
  if (!storage) return [];
  const removed: string[] = [];
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key) keys.push(key);
  }
  for (const key of keys) {
    if (PWA_SENSITIVE_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      storage.removeItem(key);
      removed.push(key);
    }
  }
  return removed;
}

/**
 * Client entry point: delete all SW caches + clear PWA sensitive state.
 * Safe to call when no service worker is registered (no-op).
 */
export async function clearPwaCachesOnSignOut(): Promise<string[]> {
  const storage = typeof caches !== "undefined" ? caches : undefined;
  const deleted = await clearAllServiceWorkerCaches(
    storage as unknown as CacheStorageLike | undefined,
  );
  if (typeof localStorage !== "undefined") {
    clearPwaSensitiveState(localStorage);
  }
  return deleted;
}
