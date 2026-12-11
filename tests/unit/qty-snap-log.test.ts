import { describe, expect, it } from "vitest";
import {
  clearQtySnapLog,
  getQtySnapLog,
  noteQtyMount,
  recordQtyEvent,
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
});
