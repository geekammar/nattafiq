/**
 * Quantity snap diagnostics panel (B02f round 7 — OBSERVE ONLY,
 * 2026-12-11).
 *
 * The live 2 -> 1 snap cannot be reproduced locally, and the round-6
 * observation channel (`window.__nattafiqQtyLog()`) can never be
 * read live: the acceptance browser is pixel-only, with no JS
 * evaluation and no console. This panel renders the same snap log
 * as READABLE TEXT inside the page itself, so a pixel-only browser
 * can screenshot it and copy its lines verbatim into the report.
 *
 * It renders NOTHING unless `?debug=qty` is in the URL (or the
 * `nattafiq:debug-qty` localStorage flag is set) — the ordinary
 * guest / signed-in UI is byte-identical without the flag. When
 * enabled it refreshes every 500ms and shows, expanded (never
 * collapsed): the React-state quantity (prop), the live DOM value
 * of the quantity input, the stored join intent (session/local,
 * newest wins), the draft-cache value for this scope, the mount
 * count for this scope, and the last 30 snap-log events (time,
 * kind, scope, from -> to, cause).
 *
 * Privacy: quantities + causes + scopes only — the same content
 * the snap log already records. No identity, no token, no price,
 * nothing is sent anywhere; the panel only reads.
 *
 * It changes NO quantity, intent or draft-cache logic: it only
 * reads state, the DOM, the stores and the log.
 */
"use client";

import { useEffect, useState } from "react";
import { getCachedDraft } from "@/lib/draft-cache";
import { loadJoinIntentFromAny } from "@/lib/join-intent";
import { getQtyMountCount, getQtySnapLog, type QtySnapEvent } from "@/lib/qty-snap-log";
import { readLiveQuantityValue } from "./use-live-quantity-reconciler";

export const QTY_DEBUG_FLAG = "nattafiq:debug-qty";

type PanelSnapshot = {
  enabled: boolean;
  domQty: number | null;
  intentQty: number | null;
  intentSavedAt: number | null;
  draft: string | null;
  mounts: number;
  events: QtySnapEvent[];
};

function isDebugQtyEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (new URLSearchParams(window.location.search).get("debug") === "qty") return true;
    return window.localStorage.getItem(QTY_DEBUG_FLAG) === "1";
  } catch {
    return false;
  }
}

function formatEventTime(t: number): string {
  const d = new Date(t);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(
    d.getMilliseconds(),
    3,
  )}`;
}

function formatEvent(e: QtySnapEvent): string {
  const from = e.qtyFrom === null ? "-" : String(e.qtyFrom);
  const to = e.qtyTo === null ? "-" : String(e.qtyTo);
  const detail = e.detail ? ` ${e.detail}` : "";
  return `${formatEventTime(e.t)} ${e.kind} ${e.scope} ${from}->${to} ${e.cause}${detail}`;
}

export default function QtySnapPanel({
  scope,
  stateQty,
  inputId,
}: {
  /** Form scope, e.g. `join:<groupId>:<offerVersionId>` or `amend:<participationId>`. */
  scope: string;
  /** The quantity React state currently holds (the form's derived quantity). */
  stateQty: number;
  /** The DOM id of the quantity input to read live. */
  inputId: string;
}) {
  const [snapshot, setSnapshot] = useState<PanelSnapshot>({
    enabled: false,
    domQty: null,
    intentQty: null,
    intentSavedAt: null,
    draft: null,
    mounts: 0,
    events: [],
  });

  useEffect(() => {
    const tick = () => {
      if (!isDebugQtyEnabled()) {
        setSnapshot((prev) =>
          prev.enabled
            ? { ...prev, enabled: false }
            : prev,
        );
        return;
      }
      const intent = loadJoinIntentFromAny();
      setSnapshot({
        enabled: true,
        domQty: readLiveQuantityValue(inputId),
        intentQty: intent?.quantity ?? null,
        intentSavedAt: intent?.savedAt ?? null,
        draft: getCachedDraft(scope),
        mounts: getQtyMountCount(scope),
        events: getQtySnapLog().slice(-30),
      });
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [scope, inputId]);

  if (!snapshot.enabled) return null;

  const lines = [
    `qty-debug scope=${scope} input=${inputId}`,
    `state=${stateQty} dom=${snapshot.domQty === null ? "-" : snapshot.domQty} intent=${
      snapshot.intentQty === null ? "-" : snapshot.intentQty
    }${snapshot.intentSavedAt !== null ? ` @${formatEventTime(snapshot.intentSavedAt)}` : ""} draft-cache=${
      snapshot.draft ?? "-"
    } mounts=${snapshot.mounts}`,
    `events (last ${snapshot.events.length}):`,
    ...snapshot.events.map(formatEvent),
  ];

  return (
    <section
      className="mt-4 rounded-md border-2 border-dashed border-warning bg-warning-soft p-3"
      aria-label="تشخيص الكمية"
    >
      <h3 className="text-sm font-bold">تشخيص الكمية — debug=qty (للتشخيص فقط)</h3>
      <pre
        data-testid="qty-debug-panel"
        dir="ltr"
        className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words text-left text-xs"
      >
        {lines.join("\n")}
      </pre>
    </section>
  );
}
