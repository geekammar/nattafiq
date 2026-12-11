"use client";

import { useEffect, useRef } from "react";
import { recordQtyEvent } from "@/lib/qty-snap-log";

/**
 * Live-quantity reconciler (B02f round 4 — live-acceptance defect,
 * 2026-12-09).
 *
 * A controlled quantity input trusts React state — but a user's
 * keystrokes do not always reach React state. A value written
 * straight to the DOM (automation / autofill / a guest typing while
 * the bundle is still loading — anything that sets the field without
 * a React-visible input event) leaves state "1" while the field shows
 * "2". That desync is invisible until the next re-render: the
 * freshness poll (15s) / Clerk load / cross-tab invalidation calls
 * `router.refresh()`, React re-renders the controlled input with
 * state "1", and the DOM value the user typed is overwritten back to
 * "1" — before the join/auth/amend action reads it. The action then
 * faithfully books qty 1 (live: quantity 1 behind the open Clerk
 * dialog, intent qty 1, amend prompt "you chose quantity 1").
 *
 * Round 8 note: the inputs are now digit-entry-only text inputs
 * (`type="text"` + `inputMode="numeric"`, no native stepping), so
 * the ArrowUp/ArrowDown stepping that caused the round-7 live S2
 * snap (a native decrement of the focused number input firing a
 * genuine `input` event with value "1" — probe P3) can no longer
 * happen. The reconciler stays as defense-in-depth for the
 * DOM-only-write desync above, which text inputs can still have
 * (pre-hydration typing, autofill). Reading the live DOM value at
 * action time (round 3) could not help either — by then the refresh
 * had already snapped the DOM back to 1.
 *
 * The reconciler closes the gap: every 500ms it reads the live DOM
 * value of the field and, when it differs from React state, adopts it
 * through the same handler the field's onChange uses (so intent /
 * consent bookkeeping stays identical). A DOM-only quantity is
 * therefore adopted into state within half a second — long before
 * any refresh can snap the field back — and the total preview
 * corrects itself too. It never fights the user: it only adopts the
 * value the user can already see in the field, it is a no-op whenever
 * DOM and state agree (the normal typing path), and it ignores an
 * empty or out-of-range field (mid-edit / clamped on blur as before).
 */
/**
 * Read the quantity the user can currently see in the field, straight
 * from the DOM — null when the field is missing, empty or unusable.
 * Shared by the reconciler below and by the click-time captures in
 * JoinForm / ParticipationActions (B02f round 5): a controlled input
 * trusts React state, but a value written straight to the DOM leaves
 * state "1" while the field shows "2", and the next re-render snaps
 * the field back to state before the action reads it. The action
 * handlers must therefore read (and adopt) this live value BEFORE
 * any re-render the click itself causes.
 */
export function readLiveQuantityValue(inputId: string): number | null {
  if (typeof document === "undefined") return null;
  const el = document.querySelector(`#${inputId}`);
  if (!(el instanceof HTMLInputElement)) return null;
  const n = Math.trunc(Number(el.value));
  if (!Number.isFinite(n) || n < 1 || n > 1000) return null;
  return n;
}

export function useLiveQuantityReconciler(
  inputId: string,
  quantity: number,
  onAdopt: (liveQty: number) => void,
  intervalMs = 500,
  /**
   * Optional snap-log scope (e.g. `join:<groupId>:<offerVersionId>`).
   * When given, a change of the input's DOM node identity between
   * ticks is recorded as a "remount" event — the live signal for a
   * form remount (B02f round 6: the remount is the prime suspect for
   * the at-click 2 -> 1 reset, and node identity is the only cheap
   * way to observe it from inside the component).
   */
  logScope?: string,
): void {
  const quantityRef = useRef(quantity);
  const onAdoptRef = useRef(onAdopt);
  const lastElRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    quantityRef.current = quantity;
    onAdoptRef.current = onAdopt;
  });
  useEffect(() => {
    const tick = () => {
      const el = document.querySelector(`#${inputId}`);
      if (logScope && el instanceof HTMLInputElement) {
        if (lastElRef.current !== null && el !== lastElRef.current) {
          recordQtyEvent(
            "remount",
            logScope,
            quantityRef.current,
            readLiveQuantityValue(inputId),
            "input-node-changed",
          );
        }
        lastElRef.current = el;
      }
      const n = readLiveQuantityValue(inputId);
      if (n === null) return;
      if (n !== quantityRef.current) onAdoptRef.current(n);
    };
    tick();
    const id = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(id);
  }, [inputId, intervalMs, logScope]);
}
