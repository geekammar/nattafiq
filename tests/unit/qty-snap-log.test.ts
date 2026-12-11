import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import {
  clearQtySnapLog,
  getQtyMountCount,
  getQtySnapLog,
  loadQtySnapLogMirror,
  noteQtyMount,
  recordQtyEvent,
  QTY_SNAP_LOG_MIRROR_KEY,
  type QtySnapEvent,
} from "@/lib/qty-snap-log";

describe("qty-snap-log (B02f round 6 — live snap instrumentation)", () => {
  it("records events oldest-first and returns a copy", () => {
    clearQtySnapLog();
    recordQtyEvent("draft", "join:g:o", 1, 2, "typing");
    recordQtyEvent("draft", "join:g:o", 2, 1, "capture-checkbox");
    const log = getQtySnapLog();
    expect(log).toHaveLength(3); // draft 2->1 also records a "reset"
    expect(log[0]?.kind).toBe("draft");
    expect(log[0]?.qtyFrom).toBe(1);
    expect(log[0]?.qtyTo).toBe(2);
    expect(log[0]?.cause).toBe("typing");
    expect(log[1]?.kind).toBe("draft");
    expect(log[2]?.kind).toBe("reset");
    expect(log[2]?.qtyFrom).toBe(2);
    expect(log[2]?.qtyTo).toBe(1);
    // Mutating the returned copy never touches the buffer.
    log.push({ t: 0, kind: "draft", scope: "x", qtyFrom: null, qtyTo: null, cause: "x" });
    expect(getQtySnapLog()).toHaveLength(3);
  });

  it("does not flag a deliberate 1 -> 2 change as a reset, nor a 1 -> 1 no-op", () => {
    clearQtySnapLog();
    recordQtyEvent("draft", "join:g:o", 1, 2, "typing");
    recordQtyEvent("draft", "join:g:o", 1, 1, "blur");
    expect(getQtySnapLog().map((e) => e.kind)).toEqual(["draft", "draft"]);
  });

  it("caps the buffer at 200 events, dropping the oldest", () => {
    clearQtySnapLog();
    for (let i = 0; i < 250; i++) {
      recordQtyEvent("draft", "join:g:o", 1, 1, `typing-${i}`);
    }
    const log = getQtySnapLog();
    expect(log).toHaveLength(200);
    expect(log[0]?.cause).toBe("typing-50");
    expect(log[199]?.cause).toBe("typing-249");
  });

  it("mount counter starts at 1 per scope and increments (remount signal)", () => {
    clearQtySnapLog();
    expect(noteQtyMount("join:g:o")).toBe(1);
    expect(noteQtyMount("join:g:o")).toBe(2);
    expect(noteQtyMount("join:other:o")).toBe(1);
    expect(noteQtyMount("join:g:o")).toBe(3);
  });

  it("events carry no identity, token or secret fields", () => {
    clearQtySnapLog();
    recordQtyEvent("submit", "join:g:o", 2, 2, "submit", "group page");
    const event = getQtySnapLog()[0] as QtySnapEvent & Record<string, unknown>;
    expect(Object.keys(event).sort()).toEqual(
      ["cause", "detail", "kind", "qtyFrom", "qtyTo", "scope", "t"].sort(),
    );
    expect(JSON.stringify(event)).not.toMatch(/token|password|secret|email|userId/i);
  });

  it("mount-count getter reads without recording (round 7 panel)", () => {
    clearQtySnapLog();
    expect(getQtyMountCount("join:g:o")).toBe(0);
    noteQtyMount("join:g:o");
    noteQtyMount("join:g:o");
    expect(getQtyMountCount("join:g:o")).toBe(2);
    expect(getQtyMountCount("join:other:o")).toBe(0);
    expect(getQtySnapLog()).toHaveLength(0);
  });
});

describe("qty-snap-log mirror (B02f round 7 — sessionStorage trail)", () => {
  function memoryStorage(initial: Record<string, string> = {}) {
    const store = new Map(Object.entries(initial));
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

  let storage: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    storage = memoryStorage();
    vi.stubGlobal("window", { sessionStorage: storage });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearQtySnapLog();
  });

  it("mirrors every recorded event to sessionStorage (last 200)", () => {
    clearQtySnapLog();
    recordQtyEvent("draft", "join:g:o", 1, 2, "typing");
    recordQtyEvent("draft", "join:g:o", 2, 1, "capture-checkbox");
    const raw = storage.getItem(QTY_SNAP_LOG_MIRROR_KEY);
    expect(raw).not.toBeNull();
    const mirrored = JSON.parse(raw as string) as QtySnapEvent[];
    expect(mirrored.map((e) => [e.kind, e.qtyFrom, e.qtyTo, e.cause])).toEqual([
      ["draft", 1, 2, "typing"],
      ["draft", 2, 1, "capture-checkbox"],
      ["reset", 2, 1, "capture-checkbox"],
    ]);
  });

  it("reloads a previous lifetime's mirrored trail into the buffer", () => {
    clearQtySnapLog();
    const trail: QtySnapEvent[] = [
      { t: 1000, kind: "draft", scope: "join:g:o", qtyFrom: 1, qtyTo: 2, cause: "typing" },
      { t: 1001, kind: "dialog", scope: "join:g:o", qtyFrom: 2, qtyTo: 1, cause: "openAuth" },
    ];
    storage.setItem(QTY_SNAP_LOG_MIRROR_KEY, JSON.stringify(trail));
    loadQtySnapLogMirror();
    expect(getQtySnapLog()).toEqual(trail);
    // Second load is a no-op — no duplication.
    loadQtySnapLogMirror();
    expect(getQtySnapLog()).toEqual(trail);
  });

  it("ignores a malformed or non-array mirror", () => {
    clearQtySnapLog();
    storage.setItem(QTY_SNAP_LOG_MIRROR_KEY, "not json");
    expect(getQtySnapLog()).toEqual([]);
    clearQtySnapLog();
    storage.setItem(QTY_SNAP_LOG_MIRROR_KEY, JSON.stringify({ not: "an array" }));
    expect(getQtySnapLog()).toEqual([]);
    clearQtySnapLog();
    storage.setItem(
      QTY_SNAP_LOG_MIRROR_KEY,
      JSON.stringify([
        { t: 1, kind: "draft", scope: "join:g:o", qtyFrom: 1, qtyTo: 2, cause: "typing" },
        { t: 2, kind: "bogus", scope: "x", qtyFrom: null, qtyTo: null, cause: "x" },
        "garbage",
      ]),
    );
    const log = getQtySnapLog();
    expect(log).toHaveLength(1);
    expect(log[0]?.cause).toBe("typing");
  });
});
