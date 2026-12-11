/**
 * JoinForm — join a public COLLECTING group. The server enforces
 * capacity, deadline, offer version, and terms; the UI only reflects
 * those rules. Unknown/estimate offers never show a total as final:
 * the total is shown only for a FINAL offer with a unit price.
 *
 * Frictionless auth (B02 repair §6, focused slice; completed in B02
 * closure §8): guests ALSO get the quantity selector and a cost
 * preview before signing in — no auth wall before the visitor
 * understands the value. Since the reviewer patch (6020f9d) the
 * public DTO carries the offer's extra per-unit / per-participant
 * charges, so the preview is the EXACT total including announced
 * fees (itemized), not a subtotal — for guests exactly as for
 * signed-in users — computed here with the authoritative shared
 * calculator (src/shared/money.ts computeTotal), the same function
 * the server uses for the booking response and the stored
 * participation total. The server still revalidates capacity,
 * price, offer version, deadlines and authorization before
 * committing (a changed offer surfaces as STALE_OFFER; an over-cap
 * total is rejected with VALIDATION). Unknown/estimate offers still
 * never show a total as final.
 *
 * Intent preservation: when a guest taps "sign in to join", the
 * intended group, quantity and offer version are saved to
 * sessionStorage AND to a short-lived localStorage fallback (see
 * src/lib/join-intent.ts — the fallback is what survives when auth
 * completes in a NEW tab or popup, where sessionStorage is empty) and
 * the sign-in sheet (or its full-page fallback) carries redirect_url
 * back to this group page, so the user returns directly to the group
 * — never to a generic dashboard — with the quantity prefilled. The
 * intent is only a prefill: the reservation still needs explicit
 * confirmation, and the server revalidates capacity, price, offer
 * version, deadlines and authorization before committing (a changed
 * offer surfaces as STALE_OFFER). A stored intent that no longer
 * matches this group / offer version (or expired while the guest was
 * signing in) is surfaced as a visible notice — never silently reset
 * to quantity 1 — and is NOT cleared on mismatch (only on fulfilment
 * — a successful join or an explicit amend dismiss — or TTL expiry).
 * B02f round 2: the intent is PEEKED, never one-shot consumed, and
 * every quantity change is persisted immediately, so remounts after
 * real Clerk auth (in-modal sign-in → soft navigation → RSC
 * re-fetch) can no longer reset the quantity to 1 or swallow the
 * amend prompt. An intent naming another group is surfaced the same
 * way (never silently reset) but likewise left in place for that group.
 *
 * Existing reservation: when a signed-in user who already holds an
 * active reservation returns with a pending intent for a DIFFERENT
 * quantity, the form shows an explicit amend prompt ("لديك حجز بكمية
 * 1 — هل تريد تعديله إلى 2؟") linking to the amendment flow on the
 * reservation page, instead of letting the old qty-1 card stand as
 * the outcome. The reservation itself never changes from this prompt.
 *
 * Guest terms: the guest branch shows the same server-provided
 * delivery / cancellation terms the signed-in form confirms against
 * (deliveryTerms / cancellationTerms props, from the public DTO) —
 * before login, not only after. When the organizer set no terms, the
 * card says so instead of inventing any.
 *
 * After a successful join the page's server-rendered progress
 * (reserved units / participant count) is refreshed via
 * router.refresh(), so the new state shows without a manual reload.
 * The success card itself is local client state and stays visible.
 */
"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import { AmendPromptCard } from "./amend-prompt";
import AuthSheet from "./auth-sheet";
import { notifyGroupChanged } from "./freshness";
import { formatMoneyMinor } from "./format";
import { computeTotal, minorToString } from "@/shared/money";
import {
  clearExpiredJoinIntents,
  clearJoinIntentFromAll,
  normalizeJoinQuantity,
  peekJoinIntent,
  saveJoinIntentToAll,
} from "@/lib/join-intent";
import { recordFunnelEvent } from "@/lib/funnel";
import {
  clearCachedDraft,
  getCachedDraft,
  joinDraftScope,
  setCachedDraft,
} from "@/lib/draft-cache";
import { noteQtyMount, recordQtyEvent } from "@/lib/qty-snap-log";
import QtySnapPanel from "./qty-snap-panel";
import {
  readLiveQuantityValue,
  useLiveQuantityReconciler,
} from "./use-live-quantity-reconciler";
import type { z } from "zod";
import { joinResponseSchema } from "@/shared/contracts";

type JoinResponse = z.infer<typeof joinResponseSchema>;

/**
 * B02f round 6 — pre-paint restore: the intent restore must run as a
 * layout effect (synchronously after DOM mutations, BEFORE paint) so
 * a remount never paints the initial quantity "1" first and a click
 * in that window can never capture/persist it. `useEffect` on the
 * server is a no-op and React warns about `useLayoutEffect` during
 * SSR, so the browser gets the layout effect and the server the
 * passive one — the choice is module-static (window is defined or
 * not per environment), the hook call itself is unconditional.
 */
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * Quantity input (B02f round 2 — live-acceptance caveat: the amend
 * form's typed value reverted to 1, and the same latent pattern lived
 * here). The draft is a STRING: typing is allowed to pass through an
 * empty field (Backspace / select-all-then-type / mobile keyboards
 * that emit a deletion before the insert) without the old
 * `Number("") || 1` coercion snapping the value back to 1 mid-edit.
 * The numeric quantity is derived from the draft (clamped 1..1000,
 * empty/invalid → 1) and is only ever committed on blur or submit.
 */
function QuantityField({
  draft,
  onDraftChange,
  onDraftBlur,
  minUnits,
  maxUnits,
}: {
  draft: string;
  onDraftChange: (draft: string) => void;
  /** Blur commit (round 6: logged as "blur", not "typing", so the
   *  snap log can tell a deliberate blur-normalise from a snap). */
  onDraftBlur?: (draft: string) => void;
  minUnits: number;
  maxUnits: number | null;
}) {
  return (
    <div className="mt-4">
      <label className="label" htmlFor="join-quantity">
        الكمية (وحدة)
      </label>
      {/*
        B02f round 8 — digit entry only: `type="text"` +
        `inputMode="numeric"` (numeric keypad on mobile), NOT
        `type="number"`. The round-7 live S2 snap was a NATIVE
        decrement of the focused number input (ArrowDown keypress —
        pressed to scroll while the field had focus — or the spinner
        down-arrow): it fires a genuine `input` event with value
        "1", so onChange faithfully overwrote state + draft cache +
        intent to 1 and the join booked qty 1 (probe P3 reproduced
        the exact panel signature locally; the prescribed
        DOM/state/intent cross-checks cannot recover 2 once every
        source agrees on 1). A text input has no native stepping —
        ArrowUp/ArrowDown move nothing and there is no spinner — so
        the value can only change by explicit digit entry (or paste),
        which is exactly the deliberate edit the system trusts.
        Validation/clamping is unchanged: the draft is a string,
        blur normalises to 1..1000, the derived quantity clamps.
      */}
      <input
        id="join-quantity"
        className="input"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={draft}
        onChange={(e) => onDraftChange(e.target.value)}
        onBlur={(e) => {
          const n = Math.trunc(Number(e.target.value) || 1);
          (onDraftBlur ?? onDraftChange)(String(Math.min(1000, Math.max(1, n))));
        }}
        required
      />
      <p className="mt-1 text-sm text-muted">
        الحد الأدنى للمجموعة: {minUnits} وحدة
        {maxUnits !== null ? ` — الحد الأقصى: ${maxUnits} وحدة` : ""}
      </p>
    </div>
  );
}

/**
 * Read the quantity the user actually typed, straight from the DOM
 * (B02f round 3 — live-acceptance defect, 2026-12-08; reader shared
 * with the reconciler since round 5).
 *
 * The quantity input is a controlled input, so React state is
 * normally the truth — EXCEPT when the guest types while the JS
 * bundle is still loading (slow staging load): those keystrokes
 * change the DOM only, React never sees them, and state stays "1"
 * while the input shows "2". The first re-render (dialog open, a
 * consent click, anything) then snaps the input back to state "1",
 * and openAuth() saved intent qty 1 — so the post-sign-in restore,
 * the reservation and the amend prompt all faithfully used the
 * WRONG quantity. Any action that consumes the quantity must
 * reconcile the live DOM value first; the mount effect below does
 * the same once hydration has run. Returns null for a missing,
 * empty or unusable field (callers fall back to React state).
 */
function readLiveQuantity(): number | null {
  return readLiveQuantityValue("join-quantity");
}

function TotalPreview({
  pricingKind,
  unitPriceMinor,
  quantity,
  totalMinor,
  totalOverCap,
  extraPerUnitMinor,
  extraPerParticipantMinor,
}: {
  pricingKind: string;
  unitPriceMinor: string | null;
  quantity: number;
  totalMinor: string | null;
  /** The exact total exceeds the per-operation cap — the server will
   *  reject the booking, so no total (and no misleading subtotal) is shown. */
  totalOverCap: boolean;
  extraPerUnitMinor: string | null;
  extraPerParticipantMinor: string | null;
}) {
  if (totalOverCap) {
    return (
      <p className="mt-3 text-sm font-bold text-danger" role="alert">
        الإجمالي يتجاوز الحد المسموح به لهذه العملية — قلّل الكمية أو راجع العرض.
      </p>
    );
  }
  if (totalMinor !== null) {
    return (
      <div className="mt-3">
        <p className="text-sm text-muted">سعر الوحدة: {formatMoneyMinor(unitPriceMinor)}</p>
        <p className="text-sm text-muted">رسوم لكل وحدة: {formatMoneyMinor(extraPerUnitMinor)}</p>
        <p className="text-sm text-muted">رسوم لكل مشارك: {formatMoneyMinor(extraPerParticipantMinor)}</p>
        <p className="text-lg font-bold">
          الإجمالي: {formatMoneyMinor(totalMinor)}{" "}
          <span className="text-sm font-normal text-muted">(يشمل المصاريف الإضافية المعلنة)</span>
        </p>
      </div>
    );
  }
  if (pricingKind === "FINAL" && unitPriceMinor !== null) {
    // Defensive only: the public DTO guarantees the extras, so this
    // branch runs only when they are unexpectedly absent. Show the
    // honest units subtotal (unit price x quantity) and say the final
    // total is confirmed at booking — never present the subtotal as
    // the total.
    const subtotalMinor = (BigInt(unitPriceMinor) * BigInt(quantity)).toString();
    return (
      <>
        <p className="mt-3 text-lg font-bold">
          المجموع للوحدات: {formatMoneyMinor(subtotalMinor)}{" "}
          <span className="text-sm font-normal text-muted">(قبل المصاريف الإضافية المعلنة، إن وجدت)</span>
        </p>
        <p className="mt-1 text-sm text-muted">
          سعر الوحدة: {formatMoneyMinor(unitPriceMinor)} — الإجمالي النهائي يظهر بعد تأكيد الحجز.
        </p>
      </>
    );
  }
  return (
    <p className="mt-3 text-sm text-muted">
      {pricingKind === "ESTIMATE"
        ? "السعر تقديري — الإجمالي النهائي يُحسب عند تثبيت العرض النهائي."
        : "السعر غير معروف بعد — لن يُطلب منك أي مبلغ قبل إعلان سعر واضح."}
    </p>
  );
}

/** Delivery / cancellation terms, verbatim from the server-provided
 *  current offer — shown to guests BEFORE login and to signed-in users
 *  above the terms checkbox, so the confirmation always references
 *  visible text. Nothing is invented: when the organizer set no terms
 *  the card says so. */
function TermsSummary({
  deliveryTerms,
  cancellationTerms,
}: {
  deliveryTerms: string | null;
  cancellationTerms: string | null;
}) {
  if (!deliveryTerms && !cancellationTerms) {
    return (
      <p className="mt-3 text-sm text-muted">
        لم يحدد المنظم شروط تسليم أو إلغاء خاصة بهذا العرض.
      </p>
    );
  }
  return (
    <div className="mt-3 rounded-md bg-subtle px-3 py-2 text-sm" aria-label="شروط التسليم والإلغاء">
      {deliveryTerms ? (
        <p>
          <span className="font-bold">شروط التسليم: </span>
          {deliveryTerms}
        </p>
      ) : null}
      {cancellationTerms ? (
        <p className="mt-1">
          <span className="font-bold">شروط الإلغاء: </span>
          {cancellationTerms}
        </p>
      ) : null}
    </div>
  );
}

export default function JoinForm({
  groupId,
  slug,
  offerVersionId,
  pricingKind,
  unitPriceMinor,
  extraPerUnitMinor,
  extraPerParticipantMinor,
  minUnits,
  maxUnits,
  signedIn,
  deliveryTerms,
  cancellationTerms,
  existingReservation,
}: {
  groupId: string;
  /** Public slug, for the cross-tab invalidation signal (optional). */
  slug?: string;
  offerVersionId: string;
  pricingKind: string;
  unitPriceMinor: string | null;
  extraPerUnitMinor: string | null;
  extraPerParticipantMinor: string | null;
  minUnits: number;
  maxUnits: number | null;
  signedIn: boolean;
  /** Server-provided terms of the current offer (public DTO); shown to
   *  guests before login and to signed-in users above the checkbox. */
  deliveryTerms: string | null;
  cancellationTerms: string | null;
  /** The viewer's active reservation on this group, when the page
   *  knows one (public branch). When a restored intent names a
   *  different quantity, the form shows the amend prompt instead of
   *  the join form. */
  existingReservation?: { id: string; quantity: number } | null;
}) {
  // Quantity as a string draft (see QuantityField): the numeric
  // quantity is derived (clamped 1..1000, empty/invalid → 1).
  // B02f round 2 — durable quantity (live-acceptance defect,
  // 2026-12-08): the quantity is NO LONGER plain useState(1) that a
  // remount resets. Every user change is persisted to the intent
  // stores immediately (see changeQuantityDraft), and the restore
  // effect below PEEKS the stored intent on EVERY mount — so any
  // remount (dialog open, Clerk in-modal sign-in, soft navigation
  // to the same URL, RSC re-fetch with a changed tree) re-applies
  // the same quantity instead of 1. The intent is cleared only when
  // it is fulfilled (successful join), explicitly dismissed (amend
  // prompt), or overwritten by a newer choice.
  //
  // Deliberately NOT initialised from persistent storage: the
  // initial state must be "1" on both server and client, or the SSR
  // HTML and the hydrated value would mismatch (the very hydration
  // defect fixed on this page in round 1). The restore effect
  // applies the stored quantity immediately after mount instead.
  //
  // B02f round 6 — remount-proof draft, layer 1 (module draft
  // cache): the initial value DOES read the page-lifetime cache —
  // module state, not storage — so a REMOUNT initialises straight
  // from the user's last draft instead of "1". The cache is empty
  // on a full page load (and on the server), so SSR and the first
  // client render still both see "1": no hydration mismatch. The
  // cache is updated on every draft change and cleared when the
  // draft is fulfilled (successful join / amend-prompt dismiss).
  const draftScope = joinDraftScope(groupId, offerVersionId);
  const [quantityDraft, setQuantityDraft] = useState<string>(
    () => getCachedDraft(draftScope) ?? "1",
  );
  const quantity = Math.min(
    1000,
    Math.max(1, Math.trunc(Number(quantityDraft) || 1)),
  );
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [waitlistIfFull, setWaitlistIfFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<JoinResponse | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [staleIntent, setStaleIntent] = useState(false);
  const [amendPrompt, setAmendPrompt] = useState<{
    reservationId: string;
    currentQuantity: number;
    intendedQuantity: number;
  } | null>(null);
  const [amendDismissed, setAmendDismissed] = useState(false);
  const authCompletedFired = useRef(false);
  // B02f round 6 — mount logging (see the restore effect): the ref
  // distinguishes a true remount (fresh instance, ref reset) from a
  // dep-change re-run of the same mounted instance (e.g. the
  // signedIn flip after auth) — only the first effect run per
  // instance counts as a mount.
  const mountLoggedRef = useRef(false);
  const prevSignedInRef = useRef<boolean | null>(null);
  const router = useRouter();
  const pathname = usePathname();

  // Intent restore (frictionless auth): a guest who picked a quantity,
  // signed in, and was redirected back here gets that quantity back —
  // but only when the intent still names THIS group and THIS offer
  // version. The intent is read from sessionStorage first, then the
  // short-lived localStorage fallback — the fallback is what restores
  // the quantity when auth completed in a NEW tab or popup, where the
  // session store is empty.
  //
  // B02f round 2 — PEEK, never consume: the previous one-shot
  // `consumeJoinIntent` cleared the intent on the first post-auth
  // mount, and the very next remount (real Clerk sign-in remounts
  // this form: in-modal sign-in → soft navigation → RSC re-fetch
  // with the reservation card inserted above the form) found nothing
  // and reset the quantity to 1 — and the amend prompt never
  // appeared, because its intent was already gone. The fixture e2e
  // never caught it (fixture auth is one full page load = one mount).
  // `peekJoinIntent` re-derives the same quantity / prompt on EVERY
  // mount, so remounts are harmless. It runs for guests too, so the
  // form behind the sign-in dialog keeps the chosen quantity even if
  // opening the dialog remounts it. The auth-completed funnel event
  // still fires only once per mount for signed-in users.
  /**
   * Restore-path draft setter: set state + draft cache + snap log,
   * WITHOUT re-saving the intent — the intent's TTL must not be
   * refreshed by every remount. Used by the restore effect only.
   */
  function restoreDraft(qty: number, cause: string) {
    const prev = quantity;
    setQuantityDraft(String(qty));
    setCachedDraft(draftScope, String(qty));
    recordQtyEvent("draft", draftScope, prev, qty, cause);
  }

  useIsomorphicLayoutEffect(() => {
    // B02f round 6 — mount logging (layer 2 of the remount-proof
    // draft + the live observation channel): on the FIRST effect run
    // of this instance, record the mount (mount number > 1 means a
    // soft remount within this page lifetime) and the initial draft
    // the form renders with — the live evidence for whether the form
    // ever painted "1". A dep-change re-run of the same instance
    // (e.g. the signedIn flip after auth) is NOT a mount and is not
    // counted; a signedIn flip is logged as a session event instead.
    if (!mountLoggedRef.current) {
      mountLoggedRef.current = true;
      const mountNo = noteQtyMount(draftScope);
      recordQtyEvent(
        mountNo > 1 ? "remount" : "mount",
        draftScope,
        null,
        Math.trunc(Number(quantityDraft) || 1),
        "mount",
        `mount ${mountNo}`,
      );
    }
    const prevSignedIn = prevSignedInRef.current;
    if (prevSignedIn !== null && prevSignedIn !== signedIn) {
      recordQtyEvent(
        "session",
        draftScope,
        null,
        quantity,
        signedIn ? "signed-in" : "signed-out",
      );
    }
    prevSignedInRef.current = signedIn;
    // B02f round 3 — pre-hydration desync reconciliation: a guest
    // who typed while the JS bundle was still loading left a DOM
    // value React never saw (state "1", input "2"). Adopt the live
    // DOM value FIRST and persist it, so the peek below (and the
    // amend prompt it derives) reads the user's freshest choice,
    // not a stale stored one. On an ordinary mount the DOM already
    // equals React state, so this is a no-op; it never runs on a
    // quantity change (the effect deps exclude it on purpose).
    // B02f round 8 — peek BEFORE adopt (diagnosis §7 step 5a): the
    // old order adopted the live DOM value first and peeked after,
    // so a transient DOM "1" (remount window) could poison the
    // intent before the peek restored it. Peek first; a DOM value
    // equal to the default "1" is NEVER adopted while a valid intent
    // holds a larger quantity for this group/offer — in that case
    // the DOM is the suspect, not the intent. Any other fresh DOM
    // choice still wins and is persisted, exactly as before.
    const peekedBefore = peekJoinIntent(groupId, offerVersionId);
    const validIntentQty =
      peekedBefore.outcome === "restored"
        ? normalizeJoinQuantity(peekedBefore.intent.quantity)
        : null;
    const liveQty = readLiveQuantity();
    let adoptedDom = false;
    if (liveQty !== null && liveQty !== quantity) {
      const suspectDefault =
        liveQty === 1 && validIntentQty !== null && validIntentQty > 1;
      if (!suspectDefault) {
        restoreDraft(liveQty, "dom-adopt");
        saveJoinIntentToAll({ groupId, offerVersionId, quantity: liveQty, savedAt: Date.now() });
        adoptedDom = true;
      }
    }
    const result = peekJoinIntent(groupId, offerVersionId);
    if (result.outcome === "restored") {
      const restored = normalizeJoinQuantity(result.intent.quantity);
      if (restored !== null) {
        // After a dom-adopt the intent already equals the fresh DOM
        // choice — restoring from it again would only re-record a
        // no-op "restore-layout" event (and, with the pre-adopt
        // peek, could clobber the fresh choice with a stale one).
        if (!adoptedDom && restored !== quantity) {
          restoreDraft(restored, "restore-layout");
        }
        if (
          signedIn &&
          existingReservation &&
          restored !== existingReservation.quantity
        ) {
          setAmendPrompt({
            reservationId: existingReservation.id,
            currentQuantity: existingReservation.quantity,
            intendedQuantity: restored,
          });
        }
      }
      if (signedIn && !authCompletedFired.current) {
        authCompletedFired.current = true;
        recordFunnelEvent(groupId, "auth_completed");
      }
    } else if (
      result.outcome === "offer-changed" ||
      result.outcome === "expired" ||
      result.outcome === "other-group"
    ) {
      // A stored intent that did not restore for this group/offer —
      // changed offer, expired while signing in, or saved for another
      // group — is surfaced, never silently reset to 1. The intent
      // itself is NOT cleared (only a successful join fulfilment,
      // an explicit dismiss, or TTL expiry clears it) — except an
      // expired entry, which TTL cleanup removes now that its stale
      // notice has been shown once, so it does not nag on every
      // later visit.
      if (result.outcome === "expired") clearExpiredJoinIntents();
      setStaleIntent(true);
    }
    // "none": nothing stored at all.
    // Deps are primitives on purpose: the parent passes a fresh
    // `existingReservation` object on every RSC re-fetch, and an
    // object-identity dep would re-run this effect (and re-apply the
    // stored quantity over a newer user choice) on every refresh.
  }, [signedIn, groupId, offerVersionId, existingReservation?.id, existingReservation?.quantity]);

  // Exact fee-inclusive preview via the authoritative shared
  // calculator — the same function the server uses for the booking
  // response and the stored total. computeTotal throws only when the
  // total exceeds the per-operation cap (quantity is already bounded
  // 1..1000 by the input); that is surfaced as an over-cap notice,
  // never as a wrong total.
  let totalMinor: string | null = null;
  let totalOverCap = false;
  if (
    pricingKind === "FINAL" &&
    unitPriceMinor !== null &&
    extraPerUnitMinor !== null &&
    extraPerParticipantMinor !== null
  ) {
    try {
      const computed = computeTotal(quantity, {
        unitPriceMinor: BigInt(unitPriceMinor),
        extraPerUnitMinor: BigInt(extraPerUnitMinor),
        extraPerParticipantMinor: BigInt(extraPerParticipantMinor),
      });
      totalMinor = computed === null ? null : minorToString(computed);
    } catch {
      totalOverCap = true;
    }
  }

  /** Every quantity change (guest or signed-in) is persisted to the
   *  intent stores immediately, so a remount between the change and
   *  the submit — e.g. between checking the consent box and clicking
   *  "انضم الآن" — restores the same quantity instead of 1. The
   *  stored intent is only a prefill: the reservation still needs
   *  explicit confirmation and server revalidation. B02f round 6:
   *  every change also updates the page-lifetime draft cache (the
   *  remount-proof initial value) and the snap log with its cause —
   *  typing | blur | reconciler | capture-pointerdown |
   *  capture-checkbox | openAuth | submit — so a live snap can be
   *  traced to the exact trigger. */
  function changeQuantityDraft(draft: string, cause: string = "typing") {
    const prev = quantity;
    setQuantityDraft(draft);
    setCachedDraft(draftScope, draft);
    const n = Math.trunc(Number(draft) || 0);
    if (n >= 1 && n <= 1000) {
      saveJoinIntentToAll({ groupId, offerVersionId, quantity: n, savedAt: Date.now() });
    }
    recordQtyEvent("draft", draftScope, prev, n >= 1 ? n : null, cause);
  }

  // B02f round 4 — live-quantity reconciler (see the hook doc): a
  // DOM-only quantity (keystrokes that never reached React state) is
  // adopted into state within 500ms, so a freshness refresh can no
  // longer snap the field back to 1 before openAuth()/submit() reads
  // it. The adopt is exactly a quantity change, so the intent is
  // persisted the same way. Round 6: the reconciler also watches
  // the input's DOM node identity for this form's scope and logs a
  // remount when the node is replaced.
  useLiveQuantityReconciler("join-quantity", quantity, (liveQty) => {
    // B02f round 8 — same guard as the layout effect (step 5c):
    // never adopt the default "1" from a transient DOM while state
    // and the saved intent agree on a larger quantity. The guard
    // logs its firing (no-op draft event) so the ?debug=qty panel
    // shows when it held.
    if (liveQty === 1 && quantity > 1) {
      const peeked = peekJoinIntent(groupId, offerVersionId);
      const intentQty =
        peeked.outcome === "restored"
          ? normalizeJoinQuantity(peeked.intent.quantity)
          : null;
      if (intentQty !== null && intentQty === quantity) {
        recordQtyEvent("draft", draftScope, quantity, quantity, "reconciler-guard");
        return;
      }
    }
    changeQuantityDraft(String(liveQty), "reconciler");
  }, 500, draftScope);

  /**
   * B02f round 5 — click-time capture (proven live defect, 2026-12-09,
   * staging 9682c821): a DOM-only quantity with state still "1" is
   * snapped back to 1 by the FIRST re-render — and a consent-checkbox
   * click IS a re-render (its setState re-renders the controlled
   * input from state "1" before the submit reads it). The 500ms
   * reconciler cannot help inside that window, and neither can the
   * live-DOM read in openAuth()/submit() once the DOM has already
   * snapped. So every control whose click can re-render the form
   * captures the live DOM quantity on pointerdown — which fires
   * BEFORE blur and BEFORE the click's re-render — and adopts it
   * into state immediately; the consent checkbox captures it in its
   * onChange before setting its own state, so the re-render it
   * causes preserves the typed value instead of overwriting it.
   * A no-op whenever DOM and state already agree (the normal path).
   */
  function captureLiveQuantity(cause: string = "capture-pointerdown") {
    const liveQty = readLiveQuantity();
    if (liveQty !== null && liveQty !== quantity) {
      changeQuantityDraft(String(liveQty), cause);
    }
  }

  /**
   * B02f round 8 — DOM/state/intent cross-check (diagnosis §7 step
   * 5b): the quantity an action books is the live DOM value —
   * UNLESS the DOM reads exactly the default "1" while React state
   * and the saved intent agree on a larger quantity. In that shape
   * the DOM is the stale/transient one (remount window: the field
   * was replaced and the new node has not been committed with the
   * restored value yet) and state + intent are the truth. This guard
   * only covers the transient-DOM shape: a genuine decrement to 1
   * (digit entry) also rewrites state + intent to 1, so all three
   * sources agree and the guard correctly stays silent — the
   * native-stepping hazard itself is closed by the digit-entry-only
   * input (see QuantityField).
   */
  function effectiveJoinQuantity(): number {
    const domQty = readLiveQuantity();
    if (domQty === 1 && quantity > 1) {
      const peeked = peekJoinIntent(groupId, offerVersionId);
      const intentQty =
        peeked.outcome === "restored"
          ? normalizeJoinQuantity(peeked.intent.quantity)
          : null;
      if (intentQty !== null && intentQty === quantity) {
        recordQtyEvent("draft", draftScope, quantity, quantity, "cross-check-dom-1");
        return quantity;
      }
    }
    return domQty ?? quantity;
  }

  function openAuth() {
    // B02f round 3 — reconcile the live DOM value before trusting
    // React state (see readLiveQuantity): a desynced input would
    // otherwise save intent qty 1 here and the whole return journey
    // would faithfully restore the wrong quantity. Round 6: the
    // dialog open itself is logged with the quantities before/after
    // — the live evidence for whether the dialog open is the snap.
    // Round 8: effectiveJoinQuantity() cross-checks DOM/state/intent
    // first (a transient DOM "1" does not overwrite a state+intent
    // that agree on >1).
    const effective = effectiveJoinQuantity();
    if (effective !== quantity) changeQuantityDraft(String(effective), "openAuth");
    recordQtyEvent("dialog", draftScope, quantity, effective, "openAuth");
    saveJoinIntentToAll({ groupId, offerVersionId, quantity: effective, savedAt: Date.now() });
    recordFunnelEvent(groupId, "join_intent");
    recordFunnelEvent(groupId, "auth_started");
    setAuthOpen(true);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    // B02f round 3 — same live-read as openAuth: the quantity that
    // is booked must be the one the user sees in the input, even if
    // React state never captured their keystrokes. Round 6: the
    // submit is logged with the quantities before/after. Round 8:
    // effectiveJoinQuantity() cross-checks DOM/state/intent first.
    const effective = effectiveJoinQuantity();
    if (effective !== quantity) changeQuantityDraft(String(effective), "submit");
    recordQtyEvent("submit", draftScope, quantity, effective, "submit");
    setError(null);
    setBusy(true);
    try {
      const data = await apiFetch<JoinResponse>(`/api/v1/groups/${groupId}/join`, {
        method: "POST",
        body: {
          quantity: effective,
          offerVersionId,
          acceptedTerms: true,
          waitlistIfFull,
        },
      });
      setDone(data);
      // The intent is fulfilled: the reservation exists, so the
      // stored quantity must not prefill a later visit. The draft
      // cache is cleared with it (round 6), so a later visit starts
      // from "1" again instead of the fulfilled draft.
      clearJoinIntentFromAll();
      clearCachedDraft(draftScope);
      // Contextual install moment (PWA, B02 workstream C): a successful
      // join is a relevant place to offer installation. The prompt
      // component decides whether anything shows (Android prompt / iOS
      // guidance / silent) — nothing appears on page load.
      window.dispatchEvent(new CustomEvent("nattafiq:request-install"));
      // Refresh the server-rendered progress/participant count so the
      // page shows the new reservation without a manual reload. The
      // success card above is local state and stays visible. Then tell
      // other tabs (and same-tab listeners) to revalidate too.
      router.refresh();
      notifyGroupChanged(slug);
    } catch (err) {
      if (err instanceof ApiClientError) {
        // Server-authoritative failures in the user's language: a
        // changed offer and an exhausted capacity are the two cases a
        // returning guest can hit after auth — both must read clearly,
        // never as a raw server string, and neither creates a
        // reservation (the submit simply fails).
        setError(
          err.code === "STALE_OFFER"
            ? "تغيّر العرض — حدّث الصفحة وحاول مجددًا."
            : err.code === "CAPACITY_FULL"
              ? "اكتملت سعة المجموعة لهذه الكمية — قلّل الكمية أو فعّل خيار قائمة الانتظار."
              : err.message,
        );
      } else {
        setError("تعذّر إرسال طلب الانضمام. حاول مجددًا.");
      }
    } finally {
      setBusy(false);
    }
  }

  if (!signedIn) {
    return (
      <>
        <div className="card" aria-label="الانضمام إلى المجموعة">
          <h2 className="text-xl">انضم إلى المجموعة</h2>
          <QuantityField draft={quantityDraft} onDraftChange={changeQuantityDraft} onDraftBlur={(d) => changeQuantityDraft(d, "blur")} minUnits={minUnits} maxUnits={maxUnits} />
          <TotalPreview
            pricingKind={pricingKind}
            unitPriceMinor={unitPriceMinor}
            quantity={quantity}
            totalMinor={totalMinor}
            totalOverCap={totalOverCap}
            extraPerUnitMinor={extraPerUnitMinor}
            extraPerParticipantMinor={extraPerParticipantMinor}
          />
          <TermsSummary deliveryTerms={deliveryTerms} cancellationTerms={cancellationTerms} />
          {staleIntent ? (
            <p className="mt-3 rounded-md bg-warning-soft px-3 py-2 text-sm font-bold" role="status">
              تغيّر العرض أو انتهت صلاحية اختيارك السابق — راجع التفاصيل الحالية والكمية قبل الانضمام.
            </p>
          ) : null}
          <p className="mt-3 text-sm text-muted">
            تحتاج إلى حساب موثّق قبل تأكيد الحجز — ولن يُحفظ أي حجز قبل أن تراجع التفاصيل وتؤكدها بنفسك بعد
            تسجيل الدخول.
          </p>
          <button
            type="button"
            className="btn-primary mt-4 w-full"
            onPointerDown={() => captureLiveQuantity()}
            onClick={openAuth}
          >
            تسجيل الدخول للانضمام
          </button>
          {authOpen ? <AuthSheet returnUrl={pathname} onClose={() => setAuthOpen(false)} /> : null}
        </div>
        {/* B02f round 7 — observe only: renders nothing without
          ?debug=qty; no quantity logic touched. */}
        <QtySnapPanel scope={draftScope} stateQty={quantity} inputId="join-quantity" />
      </>
    );
  }

  if (done) {
    return (
      <div className="card border-s-4 border-success bg-success-soft" role="status">
        <p className="font-bold">
          {done.state === "WAITLISTED"
            ? "تم وضعك في قائمة الانتظار."
            : done.state === "INTERESTED"
              ? "تم تسجيل اهتمامك بالمجموعة."
              : "تم تسجيل انضمامك بنجاح."}
        </p>
        <p className="mt-2 text-sm">
          الكمية: {done.quantity} وحدة
          {done.totalMinor !== null ? ` — الإجمالي: ${formatMoneyMinor(done.totalMinor)}` : ""}
        </p>
        <p className="mt-1 text-sm text-muted">لا تدفع شيئًا الآن — الدفع عند الاستلام.</p>
        <Link href="/my-reservations" className="btn-secondary mt-4 w-full">
          عرض حجوزاتي
        </Link>
      </div>
    );
  }

  // Existing reservation + a restored intent for a different quantity:
  // ask explicitly whether to amend, linking to the amendment flow on
  // the reservation page — never let the old qty-1 card stand as the
  // silent outcome. Dismissing the prompt falls through to the join
  // form below (which the server treats as a re-join/amendment with
  // explicit consent); the reservation itself never changes here.
  if (amendPrompt && !amendDismissed) {
    return (
      <AmendPromptCard
        currentQuantity={amendPrompt.currentQuantity}
        intendedQuantity={amendPrompt.intendedQuantity}
        reservationId={amendPrompt.reservationId}
        onDismiss={() => {
          // Explicit choice to keep the old quantity: the intent is
          // fulfilled by the decision, so it must not prompt again.
          // The draft cache is cleared with it (round 6).
          clearJoinIntentFromAll();
          clearCachedDraft(draftScope);
          setAmendDismissed(true);
        }}
      />
    );
  }

  return (
    <>
      <form onSubmit={submit} className="card" aria-label="الانضمام إلى المجموعة">
        <h2 className="text-xl">انضم إلى المجموعة</h2>
        {staleIntent ? (
          <p className="mt-3 rounded-md bg-warning-soft px-3 py-2 text-sm font-bold" role="status">
            تغيّر العرض أو انتهت صلاحية اختيارك السابق — راجع التفاصيل الحالية والكمية قبل الانضمام.
          </p>
        ) : null}
        <QuantityField draft={quantityDraft} onDraftChange={changeQuantityDraft} onDraftBlur={(d) => changeQuantityDraft(d, "blur")} minUnits={minUnits} maxUnits={maxUnits} />
        <TotalPreview
          pricingKind={pricingKind}
          unitPriceMinor={unitPriceMinor}
          quantity={quantity}
          totalMinor={totalMinor}
          totalOverCap={totalOverCap}
          extraPerUnitMinor={extraPerUnitMinor}
          extraPerParticipantMinor={extraPerParticipantMinor}
        />
        <TermsSummary deliveryTerms={deliveryTerms} cancellationTerms={cancellationTerms} />
        <label className="mt-4 flex min-h-[44px] cursor-pointer items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1 h-5 w-5 shrink-0 accent-primary"
            checked={acceptedTerms}
            onChange={(e) => {
              // Round 5: adopt the live DOM quantity BEFORE the consent
              // setState re-renders — otherwise the re-render snaps a
              // DOM-only quantity back to state 1 before submit reads it.
              // Round 6: logged as "capture-checkbox" so the snap log
              // can tell a checkbox re-render snap from a pointerdown one.
              captureLiveQuantity("capture-checkbox");
              setAcceptedTerms(e.target.checked);
            }}
            required
          />
          <span>قرأت تفاصيل العرض وشروط التسليم والإلغاء وأوافق عليها.</span>
        </label>
        <label className="mt-2 flex min-h-[44px] cursor-pointer items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1 h-5 w-5 shrink-0 accent-primary"
            checked={waitlistIfFull}
            onChange={(e) => setWaitlistIfFull(e.target.checked)}
          />
          <span>إذا اكتملت السعة، ضعني في قائمة الانتظار بدلًا من رفض الطلب.</span>
        </label>
        {error ? (
          <p className="mt-3 text-sm font-bold text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          className="btn-primary mt-4 w-full"
          disabled={busy || !acceptedTerms}
          onPointerDown={() => captureLiveQuantity()}
        >
          {busy ? "جارٍ الإرسال…" : "انضم الآن"}
        </button>
        <p className="mt-2 text-sm text-muted">لا تدفع شيئًا الآن — الدفع عند الاستلام فقط.</p>
      </form>
      {/* B02f round 7 — observe only: renders nothing without
        ?debug=qty; no quantity logic touched. */}
      <QtySnapPanel scope={draftScope} stateQty={quantity} inputId="join-quantity" />
    </>
  );
}
