import { describe, expect, it } from "vitest";
import {
  JOIN_INTENT_KEY,
  JOIN_INTENT_TTL_MS,
  clearJoinIntent,
  hasStoredJoinIntent,
  loadJoinIntent,
  normalizeJoinQuantity,
  parseJoinIntent,
  saveJoinIntent,
  type IntentStorage,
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
