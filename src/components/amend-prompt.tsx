/**
 * AmendPrompt — the existing-reservation case (frictionless auth, B02
 * final-closure repair).
 *
 * A guest picks a quantity (say 2), signs in, and returns to a group
 * where they ALREADY hold an active reservation (say qty 1). The old
 * outcome was silent confusion: the group page showed the old qty-1
 * reservation card above the join form, and the restored qty-2 choice
 * sat invisibly inside that form. This component asks explicitly
 * instead: "لديك حجز بكمية 1 — هل تريد تعديله إلى 2؟" and links to the
 * existing amendment flow (/my-reservations/[id], ADR-004) — the
 * reservation itself never changes from this prompt; the user confirms
 * the amendment there, against the current server-authoritative terms.
 *
 * Rendered by /g/[slug] in the owner/member branch, where the join form
 * is hidden for a viewer who already holds an active reservation
 * (canJoin excludes them). The public branch renders the same card
 * through JoinForm instead (see AmendPromptCard below) — the two paths
 * never render together for one viewer, so the intent is consumed by
 * exactly one of them.
 *
 * The prompt reads the join intent with consumeJoinIntent: a restored
 * intent whose quantity differs from the reservation shows the prompt;
 * a same-quantity restore is consumed silently (nothing to amend); an
 * offer-changed / expired / foreign-group intent for this page shows
 * the stale notice (and is NOT cleared on mismatch — only on
 * successful restore or TTL expiry). No reservation is ever created
 * or changed here.
 */
"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { consumeJoinIntent, normalizeJoinQuantity } from "@/lib/join-intent";
import { recordFunnelEvent } from "@/lib/funnel";

export function AmendPromptCard({
  currentQuantity,
  intendedQuantity,
  reservationId,
  onDismiss,
}: {
  currentQuantity: number;
  intendedQuantity: number;
  reservationId: string;
  onDismiss: () => void;
}) {
  return (
    <div className="card" role="status" aria-label="تعديل كمية حجزك">
      <p className="font-bold">
        لديك حجز بكمية {currentQuantity} — هل تريد تعديله إلى {intendedQuantity}؟
      </p>
      <p className="mt-2 text-sm text-muted">
        اخترت كمية {intendedQuantity} قبل تسجيل الدخول، وحجزك الحالي بكمية {currentQuantity}. لن يتغيّر
        حجزك قبل أن تراجع التفاصيل وتؤكد التعديل بنفسك من صفحة حجزك.
      </p>
      <Link href={`/my-reservations/${reservationId}`} className="btn-primary mt-4 w-full">
        تعديل حجزك إلى {intendedQuantity}
      </Link>
      <button type="button" className="btn-secondary mt-2 w-full" onClick={onDismiss}>
        إبقاء حجزك بكمية {currentQuantity}
      </button>
    </div>
  );
}

export default function AmendPrompt({
  groupId,
  offerVersionId,
  reservationId,
  reservationQuantity,
}: {
  groupId: string;
  offerVersionId: string;
  reservationId: string;
  reservationQuantity: number;
}) {
  const [intendedQuantity, setIntendedQuantity] = useState<number | null>(null);
  const [staleIntent, setStaleIntent] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const authCompletedFired = useRef(false);

  // One-shot intent read: the prompt (or the stale notice) is client
  // state derived after hydration, exactly like JoinForm's restore —
  // the server-rendered reservation card below is untouched.
  useEffect(() => {
    const result = consumeJoinIntent(groupId, offerVersionId);
    if (result.outcome === "restored") {
      if (!authCompletedFired.current) {
        authCompletedFired.current = true;
        recordFunnelEvent(groupId, "auth_completed");
      }
      const restored = normalizeJoinQuantity(result.intent.quantity);
      if (restored !== null && restored !== reservationQuantity) {
        setIntendedQuantity(restored);
      }
    } else if (
      result.outcome === "offer-changed" ||
      result.outcome === "expired" ||
      result.outcome === "other-group"
    ) {
      setStaleIntent(true);
    }
    // "none": nothing stored at all.
  }, [groupId, offerVersionId, reservationQuantity]);

  if (dismissed) return null;
  if (intendedQuantity !== null) {
    return (
      <AmendPromptCard
        currentQuantity={reservationQuantity}
        intendedQuantity={intendedQuantity}
        reservationId={reservationId}
        onDismiss={() => setDismissed(true)}
      />
    );
  }
  if (staleIntent) {
    return (
      <div className="card" role="status">
        <p className="text-sm font-bold">
          تغيّر العرض أو انتهت صلاحية اختيارك السابق — راجع التفاصيل الحالية والكمية قبل تعديل حجزك.
        </p>
      </div>
    );
  }
  return null;
}
