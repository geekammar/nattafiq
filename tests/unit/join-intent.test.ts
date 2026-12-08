import { describe, expect, it } from "vitest";
import {
  JOIN_INTENT_KEY,
  JOIN_INTENT_LOCAL_KEY,
  JOIN_INTENT_LOCAL_TTL_MS,
  JOIN_INTENT_TTL_MS,
  clearExpiredJoinIntents,
  clearJoinIntent,
  clearJoinIntentFromAll,
  consumeJoinIntent,
  hasExpiredJoinIntentForGroup,
  hasStoredJoinIntent,
  loadJoinIntent,
  loadJoinIntentFromAny,
  normalizeJoinQuantity,
  parseJoinIntent,
  parseJoinIntentLenient,
  peekJoinIntent,
  saveJoinIntent,
  saveJoinIntentToAll,
  type IntentStorage,
  type IntentStores,
  type JoinIntent,
} from "@/lib/join-intent";

function memoryStorage(): IntentStorage & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
}

const NOW = 1_800_000_000_000;
const INTENT: JoinIntent = {
  groupId: "group-1",
  offerVersionId: "offer-1",
  quantity: 3,
  savedAt: NOW - 1000,
};

describe("normalizeJoinQuantity", () => {
  it("accepts integers in range", () => {
    expect(normalizeJoinQuantity(1)).toBe(1);
    expect(normalizeJoinQuantity(1000)).toBe(1000);
  });

  it("rejects out-of-range and non-numeric input; floors fractions", () => {
    expect(normalizeJoinQuantity(0)).toBeNull();
    expect(normalizeJoinQuantity(1001)).toBeNull();
    expect(normalizeJoinQuantity(2.5)).toBe(2);
    expect(normalizeJoinQuantity("3")).toBeNull();
    expect(normalizeJoinQuantity(NaN)).toBeNull();
    expect(normalizeJoinQuantity(undefined)).toBeNull();
  });
});

describe("parseJoinIntent", () => {
  it("accepts a well-formed fresh intent", () => {
    expect(parseJoinIntent(JSON.stringify(INTENT), NOW)).toEqual(INTENT);
  });

  it("rejects malformed JSON, wrong shapes, and bad quantities", () => {
    expect(parseJoinIntent(null, NOW)).toBeNull();
    expect(parseJoinIntent("", NOW)).toBeNull();
    expect(parseJoinIntent("{not json", NOW)).toBeNull();
    expect(parseJoinIntent(JSON.stringify({ ...INTENT, groupId: "" }), NOW)).toBeNull();
    expect(parseJoinIntent(JSON.stringify({ ...INTENT, offerVersionId: 7 }), NOW)).toBeNull();
    expect(parseJoinIntent(JSON.stringify({ ...INTENT, quantity: 0 }), NOW)).toBeNull();
    expect(parseJoinIntent(JSON.stringify({ ...INTENT, quantity: 1001 }), NOW)).toBeNull();
    expect(parseJoinIntent(JSON.stringify({ ...INTENT, savedAt: "yesterday" }), NOW)).toBeNull();
  });

  it("rejects expired and future-dated intents", () => {
    expect(parseJoinIntent(JSON.stringify({ ...INTENT, savedAt: NOW - JOIN_INTENT_TTL_MS - 1 }), NOW)).toBeNull();
    expect(parseJoinIntent(JSON.stringify({ ...INTENT, savedAt: NOW + 1000 }), NOW)).toBeNull();
  });
});

describe("save/load/clear round-trip", () => {
  it("persists under the versioned key and clears one-shot", () => {
    const storage = memoryStorage();
    expect(saveJoinIntent(storage, INTENT)).toBe(true);
    expect(storage.store.get(JOIN_INTENT_KEY)).toBe(JSON.stringify(INTENT));
    expect(loadJoinIntent(storage, NOW)).toEqual(INTENT);
    clearJoinIntent(storage);
    expect(loadJoinIntent(storage, NOW)).toBeNull();
  });

  it("fails soft when storage is unavailable or throws", () => {
    expect(saveJoinIntent(null, INTENT)).toBe(false);
    expect(loadJoinIntent(null, NOW)).toBeNull();
    expect(() => clearJoinIntent(null)).not.toThrow();
    const throwing: IntentStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(saveJoinIntent(throwing, INTENT)).toBe(false);
    expect(loadJoinIntent(throwing, NOW)).toBeNull();
    expect(() => clearJoinIntent(throwing)).not.toThrow();
  });
});

describe("hasStoredJoinIntent", () => {
  it("is true for any stored key — even an expired or malformed one — and false when absent", () => {
    const storage = memoryStorage();
    expect(hasStoredJoinIntent(storage)).toBe(false);
    // Expired: parse rejects it, but the key still exists, so the
    // join form can surface a stale-intent notice instead of
    // silently resetting the quantity.
    storage.setItem(JOIN_INTENT_KEY, JSON.stringify({ ...INTENT, savedAt: NOW - JOIN_INTENT_TTL_MS - 1 }));
    expect(loadJoinIntent(storage, NOW)).toBeNull();
    expect(hasStoredJoinIntent(storage)).toBe(true);
    // Malformed JSON: same distinction.
    storage.setItem(JOIN_INTENT_KEY, "{not json");
    expect(loadJoinIntent(storage, NOW)).toBeNull();
    expect(hasStoredJoinIntent(storage)).toBe(true);
    clearJoinIntent(storage);
    expect(hasStoredJoinIntent(storage)).toBe(false);
  });

  it("fails soft when storage is unavailable or throws", () => {
    expect(hasStoredJoinIntent(null)).toBe(false);
    const throwing: IntentStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(hasStoredJoinIntent(throwing)).toBe(false);
  });
});

describe("localStorage fallback (new-tab / popup auth)", () => {
  function twoStores(): IntentStores & { session: IntentStorage & { store: Map<string, string> }; local: IntentStorage & { store: Map<string, string> } } {
    return { session: memoryStorage(), local: memoryStorage() };
  }

  it("the local entry uses its own 30-minute TTL", () => {
    expect(parseJoinIntent(JSON.stringify(INTENT), NOW, JOIN_INTENT_LOCAL_TTL_MS)).toEqual(INTENT);
    const old = { ...INTENT, savedAt: NOW - JOIN_INTENT_LOCAL_TTL_MS - 1 };
    expect(parseJoinIntent(JSON.stringify(old), NOW, JOIN_INTENT_LOCAL_TTL_MS)).toBeNull();
    // The same age is still fresh under the 24h session TTL.
    expect(parseJoinIntent(JSON.stringify(old), NOW, JOIN_INTENT_TTL_MS)).toEqual(old);
  });

  it("parseJoinIntentLenient validates shape but ignores the TTL", () => {
    const old = { ...INTENT, savedAt: NOW - JOIN_INTENT_TTL_MS - 1 };
    expect(parseJoinIntentLenient(JSON.stringify(old))).toEqual(old);
    expect(parseJoinIntentLenient("{not json")).toBeNull();
    expect(parseJoinIntentLenient(JSON.stringify({ ...INTENT, quantity: 0 }))).toBeNull();
  });

  it("save/load round-trips through both stores; session wins on load", () => {
    const stores = twoStores();
    expect(saveJoinIntentToAll(INTENT, stores)).toBe(true);
    expect(stores.session.store.get(JOIN_INTENT_KEY)).toBe(JSON.stringify(INTENT));
    expect(stores.local.store.get(JOIN_INTENT_LOCAL_KEY)).toBe(JSON.stringify(INTENT));
    expect(loadJoinIntentFromAny(NOW, stores)).toEqual(INTENT);
    // Session empty (new tab): the local fallback still restores it.
    clearJoinIntent(stores.session);
    expect(loadJoinIntentFromAny(NOW, stores)).toEqual(INTENT);
    // Expired locally (31 min old): the fallback is gone too.
    const stale = { ...INTENT, savedAt: NOW - JOIN_INTENT_LOCAL_TTL_MS - 1 };
    saveJoinIntent(stores.local, stale, JOIN_INTENT_LOCAL_KEY);
    expect(loadJoinIntentFromAny(NOW, stores)).toBeNull();
    clearJoinIntentFromAll(stores);
    expect(loadJoinIntentFromAny(NOW, stores)).toBeNull();
    expect(hasStoredJoinIntent(stores.session)).toBe(false);
    expect(hasStoredJoinIntent(stores.local, JOIN_INTENT_LOCAL_KEY)).toBe(false);
  });

  it("newest wins across stores (B02f round 3): a stale session entry must not shadow a fresh local one", () => {
    const stores = twoStores();
    // Session holds another group's older qty-1 intent; local holds
    // this group's newer qty-2 intent — the fresh one must win.
    const OTHER = { groupId: "group-2", offerVersionId: "offer-9", quantity: 1, savedAt: NOW - 60_000 };
    const FRESH = { ...INTENT, quantity: 2, savedAt: NOW };
    saveJoinIntent(stores.session, OTHER, JOIN_INTENT_KEY);
    saveJoinIntent(stores.local, FRESH, JOIN_INTENT_LOCAL_KEY);
    expect(loadJoinIntentFromAny(NOW, stores)).toEqual(FRESH);
    // Same group, older session qty-1 vs newer local qty-2.
    const OLD = { ...INTENT, quantity: 1, savedAt: NOW - 120_000 };
    saveJoinIntent(stores.session, OLD, JOIN_INTENT_KEY);
    expect(loadJoinIntentFromAny(NOW, stores)).toEqual(FRESH);
    // Reverse: newer session wins over older local; ties go to session.
    const NEWER = { ...INTENT, quantity: 3, savedAt: NOW + 1000 };
    saveJoinIntent(stores.session, NEWER, JOIN_INTENT_KEY);
    expect(loadJoinIntentFromAny(NOW + 1000, stores)).toEqual(NEWER);
    const TIE_LOCAL = { ...INTENT, quantity: 9, savedAt: NEWER.savedAt };
    saveJoinIntent(stores.local, TIE_LOCAL, JOIN_INTENT_LOCAL_KEY);
    expect(loadJoinIntentFromAny(NOW + 1000, stores)).toEqual(NEWER);
    // An expired local entry never wins, however new it claims to be.
    const EXPIRED_LOCAL = { ...INTENT, quantity: 2, savedAt: NOW - JOIN_INTENT_LOCAL_TTL_MS - 1 };
    saveJoinIntent(stores.local, EXPIRED_LOCAL, JOIN_INTENT_LOCAL_KEY);
    expect(loadJoinIntentFromAny(NOW + 1000, stores)).toEqual(NEWER);
  });
});

describe("consumeJoinIntent — one-shot restore, never clear on mismatch", () => {
  function twoStores(): IntentStores {
    return { session: memoryStorage(), local: memoryStorage() };
  }

  it("restores a matching intent and clears BOTH stores", () => {
    const stores = twoStores();
    saveJoinIntentToAll(INTENT, stores);
    expect(consumeJoinIntent("group-1", "offer-1", NOW, stores)).toEqual({
      outcome: "restored",
      intent: INTENT,
    });
    expect(loadJoinIntentFromAny(NOW, stores)).toBeNull();
    // Second consume: nothing left to restore.
    expect(consumeJoinIntent("group-1", "offer-1", NOW, stores)).toEqual({ outcome: "none" });
  });

  it("restores from the local fallback alone when the session store is empty (new tab)", () => {
    const stores = twoStores();
    saveJoinIntent(stores.local, INTENT, JOIN_INTENT_LOCAL_KEY);
    expect(consumeJoinIntent("group-1", "offer-1", NOW, stores)).toEqual({
      outcome: "restored",
      intent: INTENT,
    });
    expect(loadJoinIntentFromAny(NOW, stores)).toBeNull();
  });

  it("a same-group / changed-offer intent surfaces stale AND IS KEPT (not cleared on mismatch)", () => {
    const stores = twoStores();
    saveJoinIntentToAll(INTENT, stores);
    expect(consumeJoinIntent("group-1", "offer-2", NOW, stores)).toEqual({
      outcome: "offer-changed",
      intent: INTENT,
    });
    // Still stored after the mismatch — a second load still sees it.
    expect(loadJoinIntentFromAny(NOW, stores)).toEqual(INTENT);
    expect(consumeJoinIntent("group-1", "offer-2", NOW, stores).outcome).toBe("offer-changed");
  });

  it("an intent for another group is left alone (not cleared)", () => {
    const stores = twoStores();
    saveJoinIntentToAll(INTENT, stores);
    expect(consumeJoinIntent("group-2", "offer-1", NOW, stores)).toEqual({ outcome: "other-group" });
    expect(loadJoinIntentFromAny(NOW, stores)).toEqual(INTENT);
  });

  it("an expired intent for this group surfaces stale and IS cleared (TTL expiry)", () => {
    const stores = twoStores();
    const expiredLocal = { ...INTENT, savedAt: NOW - JOIN_INTENT_LOCAL_TTL_MS - 1 };
    saveJoinIntent(stores.local, expiredLocal, JOIN_INTENT_LOCAL_KEY);
    expect(consumeJoinIntent("group-1", "offer-1", NOW, stores)).toEqual({
      outcome: "expired",
      intent: expiredLocal,
    });
    expect(loadJoinIntentFromAny(NOW, stores)).toBeNull();
    expect(hasStoredJoinIntent(stores.local, JOIN_INTENT_LOCAL_KEY)).toBe(false);
  });

  it("hasExpiredJoinIntentForGroup distinguishes this group, other groups, and stores", () => {
    const stores = twoStores();
    expect(hasExpiredJoinIntentForGroup("group-1", NOW, stores)).toBe(false);
    saveJoinIntent(stores.local, { ...INTENT, savedAt: NOW - JOIN_INTENT_LOCAL_TTL_MS - 1 }, JOIN_INTENT_LOCAL_KEY);
    expect(hasExpiredJoinIntentForGroup("group-1", NOW, stores)).toBe(true);
    expect(hasExpiredJoinIntentForGroup("group-2", NOW, stores)).toBe(false);
    clearExpiredJoinIntents(NOW, stores);
    expect(hasExpiredJoinIntentForGroup("group-1", NOW, stores)).toBe(false);
    // A fresh local intent is not expired; a 25h-old session intent is.
    saveJoinIntentToAll(INTENT, stores);
    expect(hasExpiredJoinIntentForGroup("group-1", NOW, stores)).toBe(false);
    saveJoinIntent(stores.session, { ...INTENT, savedAt: NOW - JOIN_INTENT_TTL_MS - 1 });
    expect(hasExpiredJoinIntentForGroup("group-1", NOW, stores)).toBe(true);
  });
});

describe("peekJoinIntent — non-destructive restore (B02f round 2)", () => {
  function twoStores(): IntentStores {
    return { session: memoryStorage(), local: memoryStorage() };
  }

  it("restores a matching intent WITHOUT clearing it, so any number of remounts re-derive the same quantity", () => {
    const stores = twoStores();
    saveJoinIntentToAll(INTENT, stores);
    // The live defect: one-shot consume cleared the intent on the
    // first post-auth mount, and the remount found nothing (qty 1).
    // Peeking must return the same intent on every call.
    expect(peekJoinIntent("group-1", "offer-1", NOW, stores)).toEqual({
      outcome: "restored",
      intent: INTENT,
    });
    expect(peekJoinIntent("group-1", "offer-1", NOW, stores)).toEqual({
      outcome: "restored",
      intent: INTENT,
    });
    expect(peekJoinIntent("group-1", "offer-1", NOW, stores)).toEqual({
      outcome: "restored",
      intent: INTENT,
    });
    expect(loadJoinIntentFromAny(NOW, stores)).toEqual(INTENT);
    // Only an explicit clear (fulfilment / dismiss) removes it.
    clearJoinIntentFromAll(stores);
    expect(peekJoinIntent("group-1", "offer-1", NOW, stores)).toEqual({ outcome: "none" });
  });

  it("a same-group / changed-offer intent surfaces stale and is kept", () => {
    const stores = twoStores();
    saveJoinIntentToAll(INTENT, stores);
    expect(peekJoinIntent("group-1", "offer-2", NOW, stores)).toEqual({
      outcome: "offer-changed",
      intent: INTENT,
    });
    expect(loadJoinIntentFromAny(NOW, stores)).toEqual(INTENT);
  });

  it("an intent for another group is left alone", () => {
    const stores = twoStores();
    saveJoinIntentToAll(INTENT, stores);
    expect(peekJoinIntent("group-2", "offer-1", NOW, stores)).toEqual({ outcome: "other-group" });
    expect(loadJoinIntentFromAny(NOW, stores)).toEqual(INTENT);
  });

  it("an expired intent for this group surfaces stale and is NOT cleared by the peek itself", () => {
    const stores = twoStores();
    const expiredLocal = { ...INTENT, savedAt: NOW - JOIN_INTENT_LOCAL_TTL_MS - 1 };
    saveJoinIntent(stores.local, expiredLocal, JOIN_INTENT_LOCAL_KEY);
    expect(peekJoinIntent("group-1", "offer-1", NOW, stores)).toEqual({
      outcome: "expired",
      intent: expiredLocal,
    });
    // The expired entry stays until TTL cleanup runs (callers clear
    // it on expiry via clearExpiredJoinIntents, as consume did).
    expect(hasStoredJoinIntent(stores.local, JOIN_INTENT_LOCAL_KEY)).toBe(true);
    clearExpiredJoinIntents(NOW, stores);
    expect(peekJoinIntent("group-1", "offer-1", NOW, stores)).toEqual({ outcome: "none" });
  });
});
