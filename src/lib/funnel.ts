/**
 * Frictionless-auth funnel — client-side fire-and-forget emission
 * (B02 closure §8, C21).
 *
 * Mirrors the share-intent pattern (src/components/share-buttons.tsx):
 * the POST never blocks the UI and its errors are never surfaced —
 * analytics only. The payload carries no quantity, no identity, no
 * token and no personal data: only the event name (the group id is in
 * the URL). The server stores the actor pseudonymously (or null for
 * guests) and deduplicates per event + group + actor + UTC day.
 *
 * Emission points:
 *  - group_viewed: <FunnelBeacon> on the public group page (mount).
 *  - join_intent + auth_started: JoinForm guest CTA (sheet opens).
 *  - auth_completed: JoinForm, when a saved intent is consumed on
 *    the authenticated return to the group.
 *  - reservation completion: NOT emitted here — it is the existing
 *    server-side `reservation_created` event from the join
 *    transaction, so it can never be lost by a closing tab.
 */
import type { FunnelEventName } from "@/shared/contracts";

export function recordFunnelEvent(groupId: string, event: FunnelEventName): void {
  try {
    void fetch(`/api/v1/groups/${groupId}/funnel-event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event }),
      // The auth-completion fire happens right after a redirect back
      // to the group page; keepalive lets it survive a fast
      // navigation away.
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Analytics must never break the join flow.
  }
}
