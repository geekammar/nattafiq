/**
 * FreshnessSync — cross-tab / cross-device freshness for group views
 * (B02 integrated repair, Defect 2).
 *
 * The problem: router.refresh() revalidates only the tab where the
 * mutation happened, so a group page open in another tab never updated
 * on its own. This component closes that gap with three mechanisms
 * that all end in the same place — router.refresh(), which re-fetches
 * authoritative server data without remounting anything, so unsaved
 * form state and keyboard focus survive (never location.reload()):
 *
 * 1. BroadcastChannel ("nattafiq-invalidate"): after a successful
 *    mutation the mutating tab posts an INVALIDATION SIGNAL ONLY
 *    (a group slug at most — never group/user data, quantities,
 *    prices, or tokens). Other same-origin tabs revalidate on receipt.
 *    Works in standalone PWA mode too: BroadcastChannel is a plain
 *    same-origin browser API and does not depend on the service worker
 *    or on installation.
 * 2. Focus / visibility / online revalidation: returning to the tab,
 *    restoring a hidden tab, or reconnecting revalidates immediately.
 * 3. Adaptive polling (15s base, doubling on failure up to 120s) for
 *    visible, online, non-terminal group views: this is what covers
 *    a DIFFERENT device / browser context, where BroadcastChannel
 *    cannot reach. Paused while hidden or offline; stopped entirely
 *    for terminal groups (COMPLETED / CLOSED_WITH_ISSUES / CANCELLED /
 *    EXPIRED — their server data can no longer change). Each poll
 *    tick first probes the server (GET /api/v1/healthz — see
 *    probeServerReachable in src/shared/freshness.ts) and refreshes
 *    only when the probe succeeds: router.refresh() is fire-and-
 *    forget and cannot report a silent RSC failure, so treating
 *    "refresh was called" as success kept the failure count at zero
 *    and the backoff never engaged. A failed probe counts as a
 *    failure (next tick backs off) and skips the futile refresh.
 *
 * Stable API (the pure policy lives in src/shared/freshness.ts):
 * - notifyGroupChanged(slug?) — call AFTER router.refresh() at every
 *   successful group mutation site. One helper, minimal touch.
 * - broadcastInvalidation(slug?) — the raw broadcast (window event +
 *   BroadcastChannel). notifyGroupChanged is the preferred entry point.
 * - useFreshness({ slug, lifecycle }) — the hook; use it from any
 *   client component that shows group data (dashboards, reservations).
 * - FreshnessSync({ slug, lifecycle }) — render-nothing component for
 *   server pages such as /g/[slug]; the proof consumer.
 * - Window event "nattafiq:invalidate" (FRESHNESS_EVENT) — any
 *   client-fetched component can subscribe with
 *   window.addEventListener("nattafiq:invalidate", handler) and read
 *   the InvalidationSignal from event.detail. The integrator wires
 *   the invitation list to this event; this module only defines and
 *   fires it.
 *
 * No optimistic counters are ever treated as authoritative: every
 * trigger ends in a server re-fetch, and the server value always wins.
 * No WebSockets, no Redis, no paid infrastructure.
 */
"use client";

import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  FRESHNESS_CHANNEL,
  FRESHNESS_EVENT,
  FRESHNESS_BASE_POLL_MS,
  RefreshGate,
  createInvalidationSignal,
  isValidInvalidationSignal,
  matchesSignal,
  nextPollDelayMs,
  probeServerReachable,
  shouldPoll,
  type InvalidationSignal,
} from "@/shared/freshness";
import { isGroupTerminal, type GroupLifecycle } from "@/shared/transitions";
import { recordQtyEvent } from "@/lib/qty-snap-log";

export interface FreshnessOptions {
  /** Public slug of the group shown, when known (narrows broadcasts). */
  slug?: string | null;
  /** Group lifecycle, when known (terminal groups stop polling). */
  lifecycle?: string | null;
  /** Base poll delay in ms (default 15_000). Tests may shorten it. */
  pollBaseMs?: number;
  /** Set false to mount the component without activating it. */
  enabled?: boolean;
}

/**
 * Broadcast an invalidation signal to other tabs (BroadcastChannel)
 * AND to listeners in this tab (window event "nattafiq:invalidate").
 * Never throws: when BroadcastChannel is unavailable (old browsers,
 * some embedded webviews) the window event still fires locally and
 * polling/focus revalidation still cover other tabs. The payload is
 * a signal only — see src/shared/freshness.ts.
 */
export function broadcastInvalidation(slug?: string | null): void {
  if (typeof window === "undefined") return;
  let signal: InvalidationSignal;
  try {
    signal = createInvalidationSignal(slug);
  } catch {
    // An invalid slug must never block the notification: fall back
    // to the generic signal (every view refreshes).
    signal = { scope: "all" };
  }
  // Same-tab listeners first (e.g. the invitation list, wired by the
  // integrator): they must fire even where BroadcastChannel is absent.
  try {
    window.dispatchEvent(new CustomEvent<InvalidationSignal>(FRESHNESS_EVENT, { detail: signal }));
  } catch {
    // Dispatch failure must never break the mutation flow.
  }
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(FRESHNESS_CHANNEL);
      channel.postMessage(signal);
      channel.close();
    }
  } catch {
    // Broadcast failure is non-fatal: polling/focus still cover it.
  }
}

/**
 * The ONE helper mutation sites call after a successful mutation,
 * immediately after router.refresh(): revalidate this tab first, then
 * tell every other tab (and same-tab listeners) to revalidate too.
 *
 *   router.refresh();
 *   notifyGroupChanged(groupSlug); // or notifyGroupChanged() when no slug is at hand
 */
export function notifyGroupChanged(slug?: string | null): void {
  broadcastInvalidation(slug);
}

function isTerminalLifecycle(lifecycle: string | null | undefined): boolean {
  if (!lifecycle) return false;
  return isGroupTerminal(lifecycle as GroupLifecycle);
}

/**
 * Subscribe this view to invalidation signals + focus/visibility/
 * online revalidation + adaptive polling. All triggers funnel through
 * one RefreshGate so bursts never fire overlapping refreshes, and all
 * end in router.refresh() — server data wins, form state survives.
 */
export function useFreshness({ slug, lifecycle, pollBaseMs, enabled = true }: FreshnessOptions): void {
  const router = useRouter();
  const gateRef = useRef<RefreshGate | null>(null);
  if (gateRef.current === null) gateRef.current = new RefreshGate();
  const failuresRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const baseMs = pollBaseMs ?? FRESHNESS_BASE_POLL_MS;

  // requestRefresh fires router.refresh() and reports only whether
  // the call could be issued — it deliberately does NOT touch the
  // failure count. router.refresh() is fire-and-forget (void): a
  // call that "succeeds" here may still have failed silently on the
  // server, so resetting failures here kept the backoff at zero
  // forever (B02 closure §6). Only a VERIFIED success resets the
  // count — the poll tick's healthz probe (below). A throw from
  // router.refresh() itself is a genuine failure and counts.
  const requestRefresh = useCallback((cause: string = "refresh"): boolean => {
    const gate = gateRef.current;
    if (!gate || !gate.tryAcquire(Date.now())) return false;
    try {
      router.refresh();
      // B02f round 6 — every issued refresh is logged to the snap
      // log with its cause (poll | focus | visibility | online |
      // signal), so a live snap can be matched to the exact trigger:
      // the round-4 model says a refresh re-render snaps a DOM-only
      // quantity, and the log shows whether a refresh happened in
      // the snap window. Gate-blocked calls issue no refresh and
      // log nothing.
      recordQtyEvent("refresh", `page:${slug ?? "unknown"}`, null, null, cause);
      return true;
    } catch {
      failuresRef.current += 1;
      return false;
    }
  }, [router, slug]);

  useEffect(() => {
    if (!enabled) return;
    const terminal = isTerminalLifecycle(lifecycle);
    let cancelled = false;
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    const pollState = () => ({
      visible: typeof document === "undefined" ? true : !document.hidden,
      online: typeof navigator === "undefined" ? true : navigator.onLine,
      terminal,
    });
    const schedulePoll = () => {
      clearTimer();
      if (!shouldPoll(pollState())) return;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void pollTick();
      }, nextPollDelayMs(failuresRef.current, baseMs));
    };
    // One poll tick: verify the server can actually serve a refresh
    // BEFORE refreshing. A failed probe (server/DB down, network
    // drop, hung request) counts as a failure — the next tick is
    // scheduled at the backed-off delay — and the futile
    // router.refresh() is skipped. A successful probe resets the
    // failure count: this is the ONLY place the count is reset, so
    // backoff now genuinely engages on silent RSC failure.
    const pollTick = async () => {
      if (cancelled || !shouldPoll(pollState())) return;
      let reachable = false;
      try {
        reachable = await probeServerReachable(
          fetch,
          AbortSignal.timeout(5_000),
        );
      } catch {
        reachable = false;
      }
      if (cancelled) return;
      if (reachable) {
        failuresRef.current = 0;
        requestRefresh("poll");
      } else {
        failuresRef.current += 1;
      }
      if (!cancelled) schedulePoll();
    };
    const resumePolling = (cause: "visibility" | "online") => {
      if (!shouldPoll(pollState())) return;
      // A resumed tab revalidates NOW (focus/visibility/online), then
      // the regular poll cadence takes over from the fresh state.
      requestRefresh(cause);
      schedulePoll();
    };

    const onSignal = (signal: unknown) => {
      if (!isValidInvalidationSignal(signal)) return;
      if (matchesSignal(signal, slug ?? null)) requestRefresh("signal");
    };
    const onBroadcast = (event: MessageEvent) => onSignal(event.data);
    const onWindowEvent = (event: Event) =>
      onSignal((event as CustomEvent<InvalidationSignal>).detail);
    const onFocus = () => requestRefresh("focus");
    const onVisibility = () => {
      if (!document.hidden) resumePolling("visibility");
      else clearTimer();
    };
    const onOnline = () => resumePolling("online");
    const onOffline = () => clearTimer();

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel(FRESHNESS_CHANNEL);
        channel.onmessage = onBroadcast;
      }
    } catch {
      channel = null;
    }
    window.addEventListener(FRESHNESS_EVENT, onWindowEvent);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    schedulePoll();

    return () => {
      cancelled = true;
      clearTimer();
      window.removeEventListener(FRESHNESS_EVENT, onWindowEvent);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      try {
        channel?.close();
      } catch {
        // Close failure on unmount is harmless.
      }
    };
  }, [slug, lifecycle, baseMs, enabled, requestRefresh]);
}

/**
 * Render-nothing component for server pages (e.g. /g/[slug]): mount
 * it inside the page and the view gains cross-tab freshness. It adds
 * no markup, no layout shift, and no network traffic of its own —
 * every refresh it triggers is a standard Next.js RSC revalidation.
 */
export default function FreshnessSync({ slug, lifecycle }: FreshnessOptions) {
  useFreshness({ slug, lifecycle });
  return null;
}
