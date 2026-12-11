/**
 * ParticipationActions — participant-side actions on /my-reservations/[id]:
 * change quantity, accept the current offer, withdraw.
 *
 * Amendment rule (ADR-004, server-enforced, UI reflects it): changing
 * the quantity is one explicit step — the participant consents to the
 * amended quantity and the server-recalculated total on the CURRENT
 * offer version, and the acceptance is preserved at the new quantity.
 * A new offer version still requires an explicit new acceptance. The
 * UI therefore shows the acceptance state against the CURRENT offer
 * version id only — never a stale acceptance.
 *
 * After every successful mutation the page's server-rendered state
 * (summary, acceptance banner, status chip) is refreshed via
 * router.refresh(). That re-fetches the server components without
 * remounting this client component, so unsaved input (e.g. the
 * quantity field) is preserved. No full page reload, no manual reload.
 */
"use client";

import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import { notifyGroupChanged } from "./freshness";
import { formatDate, formatMoneyMinor } from "./format";
import {
  amendDraftScope,
  getCachedDraft,
  setCachedDraft,
} from "@/lib/draft-cache";
import { noteQtyMount, recordQtyEvent } from "@/lib/qty-snap-log";
import QtySnapPanel from "./qty-snap-panel";
import {
  readLiveQuantityValue,
  useLiveQuantityReconciler,
} from "./use-live-quantity-reconciler";
import type { z } from "zod";
import { participationDtoSchema } from "@/shared/contracts";

type Participation = z.infer<typeof participationDtoSchema>;

/** B02f round 6 — same pre-paint mount logging as JoinForm (see its
 *  isomorphic-layout-effect comment): the browser gets the layout
 *  effect, the server the passive one. */
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export default function ParticipationActions({
  participation,
  currentOfferVersionId,
  currentPricingKind,
  currentUnitPriceMinor,
  currentExtraPerUnitMinor,
  currentExtraPerParticipantMinor,
  currentUnitLabel = null,
  groupSlug,
  groupLifecycle = null,
  confirmationRound = null,
  isExternalTransfer = false,
}: {
  participation: Participation;
  currentOfferVersionId: string | null;
  currentPricingKind: string | null;
  currentUnitPriceMinor: string | null;
  currentExtraPerUnitMinor: string;
  currentExtraPerParticipantMinor: string;
  currentUnitLabel?: string | null;
  groupSlug: string;
  /** B02: the group's lifecycle + open confirmation round (if any). */
  groupLifecycle?: string | null;
  confirmationRound?: { id: string; offerVersionId: string; deadline: string } | null;
  isExternalTransfer?: boolean;
}) {
  // Quantity draft as a STRING (B02f round 2 — live-acceptance caveat:
  // typing "2" reverted to 1). The old numeric state coerced every
  // empty intermediate value (`Number("") || 1` → 1), so any edit path
  // that empties the field first (Backspace, select-all-then-type,
  // mobile keyboards) snapped the value back to 1 mid-edit. The draft
  // may be "" while typing; the numeric quantity is derived (clamped
  // 1..1000, empty/invalid → 1) and committed on blur/submit.
  //
  // B02f round 6 — remount-proof draft, same as the join form: the
  // initial value reads the page-lifetime draft cache (module state,
  // empty on a full page load and on the server — no hydration
  // mismatch), falling back to the current reservation quantity.
  // A remount (soft navigation away and back, RSC re-fetch) therefore
  // initialises straight from the user's last draft instead of the
  // reservation quantity — the live round-5 signature where an amend
  // typed to 3 transiently snapped to 2 (the current quantity).
  const amendScope = amendDraftScope(participation.id);
  const [quantityDraft, setQuantityDraft] = useState(
    () => getCachedDraft(amendScope) ?? String(participation.quantity),
  );
  const quantity = Math.min(1000, Math.max(1, Math.trunc(Number(quantityDraft) || 1)));
  // Server-confirmed quantity after a successful amendment: shown in
  // "الكمية الحالية" immediately, instead of depending solely on the
  // fire-and-forget router.refresh() (live caveat: the summary needed
  // a manual reload when that refresh silently failed).
  const [confirmedQuantity, setConfirmedQuantity] = useState<number | null>(null);
  const displayedQuantity = confirmedQuantity ?? participation.quantity;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [acknowledgeRisk, setAcknowledgeRisk] = useState(false);
  const [amendmentConsent, setAmendmentConsent] = useState(false);
  const router = useRouter();

  const acceptedCurrent =
    participation.acceptedOfferVersionId !== null &&
    currentOfferVersionId !== null &&
    participation.acceptedOfferVersionId === currentOfferVersionId;

  // B02: the confirmation step is open only while the group is
  // CONFIRMING with a round on the current offer, for a RESERVED
  // participation. The quantity is frozen during confirmation — it
  // must equal the reserved quantity.
  const canConfirm =
    groupLifecycle === "CONFIRMING" &&
    confirmationRound !== null &&
    currentOfferVersionId !== null &&
    confirmationRound.offerVersionId === currentOfferVersionId &&
    participation.state === "RESERVED" &&
    acceptedCurrent;

  const newTotal =
    currentPricingKind === "FINAL" && currentUnitPriceMinor !== null
      ? (
          BigInt(currentUnitPriceMinor) * BigInt(quantity) +
          BigInt(currentExtraPerUnitMinor) * BigInt(quantity) +
          BigInt(currentExtraPerParticipantMinor)
        ).toString()
      : null;

  async function run<T>(id: string, fn: () => Promise<T>): Promise<T | undefined> {
    setError(null);
    setBusy(id);
    try {
      const result = await fn();
      // Re-fetch the server components (summary, acceptance banner,
      // status chip) from the server. The server value always wins;
      // this component is not remounted, so the quantity input keeps
      // its value. Then tell other tabs to revalidate too. The
      // returned value lets callers apply the server-confirmed
      // result immediately instead of depending solely on this
      // fire-and-forget refresh (B02f round 2).
      router.refresh();
      notifyGroupChanged(groupSlug);
      return result;
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر تنفيذ الإجراء. حاول مجددًا.");
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  // During CONFIRMING the quantity and the offer acceptance are
  // frozen — only confirmation (or withdrawal) is possible.
  const isConfirming = groupLifecycle === "CONFIRMING";
  const canChange =
    !isConfirming && ["INTERESTED", "RESERVED", "WAITLISTED"].includes(participation.state);
  const canAccept =
    !isConfirming &&
    currentOfferVersionId !== null &&
    currentPricingKind === "FINAL" &&
    ["INTERESTED", "RESERVED"].includes(participation.state) &&
    !acceptedCurrent;
  const canWithdraw = !["WITHDRAWN", "REJECTED", "CANCELLED", "EXPIRED"].includes(participation.state);

  const mountLoggedRef = useRef(false);

  /**
   * Every amend draft change: set state + draft cache + snap log.
   * Typing / blur / reconciler adopts void the consent (it was given
   * for the previous quantity/total); captures and the server-confirmed
   * update do not (the consent is given/set for the adopted quantity
   * in the same handler, or the amendment is already saved).
   */
  function changeAmendDraft(draft: string, cause: string, voidConsent = true) {
    const prev = quantity;
    setQuantityDraft(draft);
    setCachedDraft(amendScope, draft);
    if (voidConsent) setAmendmentConsent(false);
    const n = Math.trunc(Number(draft) || 0);
    recordQtyEvent("draft", amendScope, prev, n >= 1 ? n : null, cause);
  }

  // B02f round 6 — mount logging (pre-paint, like the join form):
  // record the mount (mount number > 1 = soft remount within this
  // page lifetime) and the initial draft the form renders with — the
  // live evidence for whether the form ever painted the reservation
  // quantity first. Runs once per instance.
  useIsomorphicLayoutEffect(() => {
    if (mountLoggedRef.current) return;
    mountLoggedRef.current = true;
    const mountNo = noteQtyMount(amendScope);
    recordQtyEvent(
      mountNo > 1 ? "remount" : "mount",
      amendScope,
      null,
      Math.trunc(Number(quantityDraft) || 1),
      "mount",
      `mount ${mountNo}`,
    );
  }, []);

  // B02f round 4 — live-quantity reconciler (see the hook doc): the
  // amend form has the same latent pattern as the join form — a
  // DOM-only quantity (keystrokes that never reached React state) is
  // overwritten by the next re-render (the reservation page also
  // polls freshness every 15s), and this submit reads React state,
  // so it would amend to the OLD quantity. Adopt a DOM-only value
  // into state within 500ms, exactly like a typed change (which also
  // voids the consent given for the previous quantity/total).
  // Round 6: the reconciler also watches the input's DOM node
  // identity for this form's scope and logs a remount when the node
  // is replaced.
  useLiveQuantityReconciler("res-quantity", quantity, (liveQty) => {
    // B02f round 8 — same guard as the join form's reconciler
    // (diagnosis §7 step 5c), with the draft cache as the durable
    // source (the amend form has no join intent): never adopt the
    // default "1" from a transient DOM while state and the cached
    // draft agree on a larger quantity.
    if (liveQty === 1 && quantity > 1) {
      const cachedQty = Math.trunc(Number(getCachedDraft(amendScope)) || 0);
      if (cachedQty === quantity) {
        recordQtyEvent("draft", amendScope, quantity, quantity, "reconciler-guard");
        return;
      }
    }
    changeAmendDraft(String(liveQty), "reconciler");
  }, 500, amendScope);

  /**
   * B02f round 5 — click-time capture (proven live defect, 2026-12-09,
   * staging 9682c821): a DOM-only quantity with state still "1" is
   * snapped back to 1 by the FIRST re-render — and the amendment
   * consent checkbox click IS a re-render (its setState re-renders
   * the controlled input from state "1" before the save reads it;
   * the submit itself reads React state, so it would amend to the
   * OLD quantity). The 500ms reconciler cannot help inside that
   * window. The consent checkbox therefore captures the live DOM
   * quantity in its onChange before setting its own state, the save
   * button captures it on pointerdown (before blur / the click's
   * re-render), and the submit reads the live DOM value as well —
   * so a typed quantity survives the click itself. The consent given
   * here is for the adopted quantity (it is set right after the
   * capture in the same handler), so the capture deliberately does
   * NOT void it the way the reconciler's adopt does.
   */
  function captureLiveQuantity(cause: string = "capture-pointerdown") {
    const liveQty = readLiveQuantityValue("res-quantity");
    if (liveQty !== null && liveQty !== quantity) {
      // No consent void here: the consent is set for the adopted
      // quantity in the same handler (see the checkbox onChange).
      changeAmendDraft(String(liveQty), cause, false);
    }
  }

  return (
    <div className="space-y-4">
      {participation.state === "CONFIRMED" ? (
        <p className="card border-s-4 border-success bg-success-soft text-sm font-bold" role="status">
          أكّدتَ مشاركتك في جولة التأكيد — كميتك {participation.quantity} وحدة
          {participation.totalMinor ? `، والإجمالي ${formatMoneyMinor(participation.totalMinor)}` : ""}.
        </p>
      ) : acceptedCurrent ? (
        <p className="card border-s-4 border-success bg-success-soft text-sm font-bold" role="status">
          قبلتَ العرض الحالي.
          {participation.acceptedAt ? ` (قُبل في ${formatDate(participation.acceptedAt)})` : ""}
        </p>
      ) : currentOfferVersionId !== null &&
        currentPricingKind === "FINAL" &&
        ["INTERESTED", "RESERVED"].includes(participation.state) ? (
        <p className="card border-s-4 border-warning bg-warning-soft text-sm font-bold" role="status">
          لم تقبل العرض الحالي بعد — بما فيه عرض جديد نُشر بعد قبول سابق. اقبله صراحةً
          أدناه.
        </p>
      ) : null}

      {canConfirm && confirmationRound ? (
        <form
          className="card border-s-4 border-primary"
          aria-label="تأكيد المشاركة"
          onSubmit={(e) => {
            e.preventDefault();
            if (currentOfferVersionId === null) return;
            void run("confirm", () =>
              apiFetch(`/api/v1/participations/${participation.id}/confirm`, {
                method: "POST",
                body: {
                  roundId: confirmationRound.id,
                  offerVersionId: currentOfferVersionId,
                  quantity: participation.quantity,
                  acceptedTerms: true,
                  ...(isExternalTransfer ? { acknowledgeExternalRisk: true } : {}),
                },
              }),
            );
          }}
        >
          <h2 className="text-lg">تأكيد المشاركة</h2>
          <p className="mt-1 text-sm text-muted">
            جولة التأكيد مفتوحة حتى {formatDate(confirmationRound.deadline)} (بتوقيت القاهرة).
            بتأكيدك، تثبّت كميتك ({participation.quantity} وحدة) على العرض الحالي بشروطه وسعره النهائي،
            وتُشمل في الطلب الخارجي عند التنفيذ.
          </p>
          {newTotal !== null ? (
            <p className="mt-2 text-base font-bold">الإجمالي المؤكد: {formatMoneyMinor(newTotal)}</p>
          ) : null}
          <label className="mt-3 flex min-h-[44px] cursor-pointer items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1 h-5 w-5 shrink-0 accent-primary"
              checked={acceptedTerms}
              onChange={(e) => setAcceptedTerms(e.target.checked)}
              required
            />
            <span>قرأت العرض الحالي وأوافق على شروطه، وأؤكد الكمية أعلاه.</span>
          </label>
          {isExternalTransfer ? (
            <label className="mt-2 flex min-h-[44px] cursor-pointer items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1 h-5 w-5 shrink-0 accent-primary"
                checked={acknowledgeRisk}
                onChange={(e) => setAcknowledgeRisk(e.target.checked)}
                required
              />
              <span>أدرك أن التحويل الخارجي للمنظم غير محمي ولا تتحقق منه نتفق.</span>
            </label>
          ) : null}
          <button
            type="submit"
            className="btn-primary mt-3 w-full"
            disabled={busy !== null || !acceptedTerms || (isExternalTransfer && !acknowledgeRisk)}
          >
            {busy === "confirm" ? "جارٍ…" : "أكّد مشاركتي"}
          </button>
        </form>
      ) : null}

      {canChange ? (
        <form
          className="card"
          aria-label="تغيير الكمية"
          onSubmit={(e) => {
            e.preventDefault();
            if (currentOfferVersionId === null) {
              setError("لا يوجد عرض حالي لتغيير الكمية عليه.");
              return;
            }
            if (!amendmentConsent) {
              setError("وافق على الكمية المعدَّلة والإجمالي الجديد أولًا.");
              return;
            }
            // Round 5: book the quantity the user sees in the field,
            // even if React state never captured their keystrokes
            // (same live-DOM read the join submit already does).
            // Round 6: the submit is logged with the quantities
            // before/after. Round 8: same cross-check as the join
            // submit — a transient DOM "1" does not overwrite a
            // state + cached draft that agree on >1.
            const domQty = readLiveQuantityValue("res-quantity");
            const cachedQty = Math.trunc(Number(getCachedDraft(amendScope)) || 0);
            const effectiveQuantity =
              domQty === 1 && quantity > 1 && cachedQty === quantity ? quantity : (domQty ?? quantity);
            if (domQty === 1 && quantity > 1 && cachedQty === quantity) {
              recordQtyEvent("draft", amendScope, quantity, quantity, "cross-check-dom-1");
            }
            recordQtyEvent("submit", amendScope, quantity, effectiveQuantity, "submit");
            void run("quantity", () =>
              apiFetch<Participation>(`/api/v1/participations/${participation.id}/quantity`, {
                method: "PATCH",
                body: {
                  quantity: effectiveQuantity,
                  offerVersionId: currentOfferVersionId,
                  amendmentConsent: true,
                },
              }),
            ).then((updated) => {
              setAmendmentConsent(false);
              // Server-confirmed result: show it immediately (and
              // keep the input on the confirmed value) instead of
              // waiting on the refresh. The cache is updated with
              // it (round 6), so a remount after the save keeps the
              // confirmed quantity instead of the old draft.
              if (updated) {
                setConfirmedQuantity(updated.quantity);
                changeAmendDraft(String(updated.quantity), "confirmed", false);
              }
            });
          }}
        >
          <h2 className="text-lg">تغيير الكمية</h2>
          <p className="mt-1 text-sm text-muted">
            تعديل الكمية خطوة واحدة صريحة على العرض الحالي: يبقى قبولك للعرض ساريًا بالكمية
            والإجمالي الجديدين.
          </p>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted">الكمية الحالية</dt>
              <dd className="font-bold">{displayedQuantity} وحدة</dd>
            </div>
            {currentPricingKind === "FINAL" && currentUnitPriceMinor !== null ? (
              <div className="flex justify-between gap-4">
                <dt className="text-muted">سعر الوحدة</dt>
                <dd className="font-bold">
                  {formatMoneyMinor(currentUnitPriceMinor)}
                  {currentUnitLabel ? ` / ${currentUnitLabel}` : ""}
                </dd>
              </div>
            ) : null}
          </dl>
          <div className="mt-3">
            <label className="label" htmlFor="res-quantity">
              الكمية الجديدة (وحدة)
            </label>
            {/*
              B02f round 8 — digit entry only, same as the join form
              (see its QuantityField comment): `type="text"` +
              `inputMode="numeric"`, NOT `type="number"` — the amend
              form has the identical native-stepping hazard (ArrowDown
              / spinner decrements the focused number input through
              the ordinary onChange path). No native stepping, no
              spinner: the value can only change by explicit digit
              entry. Validation/clamping unchanged (blur normalises
              to 1..1000).
            */}
            <input
              id="res-quantity"
              className="input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={quantityDraft}
              onChange={(e) => {
                // The consent was for the previous quantity/total —
                // a new quantity needs a fresh explicit consent.
                changeAmendDraft(e.target.value, "typing");
              }}
              onBlur={(e) => {
                const n = Math.trunc(Number(e.target.value) || 1);
                changeAmendDraft(String(Math.min(1000, Math.max(1, n))), "blur");
              }}
              required
            />
          </div>
          {newTotal !== null ? (
            <p className="mt-2 text-base font-bold">الإجمالي الجديد: {formatMoneyMinor(newTotal)}</p>
          ) : null}
          <label className="mt-3 flex min-h-[44px] cursor-pointer items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1 h-5 w-5 shrink-0 accent-primary"
              checked={amendmentConsent}
              onChange={(e) => {
                // Round 5: adopt the live DOM quantity BEFORE the
                // consent setState re-renders — otherwise the
                // re-render snaps a DOM-only quantity back to
                // state 1 before the save reads it. Round 6: logged
                // as "capture-checkbox".
                captureLiveQuantity("capture-checkbox");
                setAmendmentConsent(e.target.checked);
              }}
              required
            />
            <span>
              أوافق على الكمية المعدَّلة ({quantity} وحدة)
              {newTotal !== null ? ` والإجمالي الجديد (${formatMoneyMinor(newTotal)})` : ""} على
              العرض الحالي.
            </span>
          </label>
          <button
            type="submit"
            className="btn-primary mt-3 w-full"
            disabled={busy !== null || !amendmentConsent}
            onPointerDown={() => captureLiveQuantity()}
          >
            {busy === "quantity" ? "جارٍ الحفظ…" : "حفظ الكمية"}
          </button>
        </form>
      ) : null}

      {/* B02f round 7 — observe only (control for S3): renders
        nothing without ?debug=qty; no quantity logic touched. */}
      {canChange ? (
        <QtySnapPanel scope={amendScope} stateQty={quantity} inputId="res-quantity" />
      ) : null}

      {canAccept ? (
        <form
          className="card"
          aria-label="قبول العرض"
          onSubmit={(e) => {
            e.preventDefault();
            void run("accept", () =>
              apiFetch(`/api/v1/participations/${participation.id}/accept-offer`, {
                method: "POST",
                body: { offerVersionId: currentOfferVersionId, acceptedTerms: true },
              }),
            );
          }}
        >
          <h2 className="text-lg">قبول العرض الحالي</h2>
          <p className="mt-1 text-sm text-muted">
            بقبولك، تؤكد أنك قرأت العرض الحالي بشروطه وسعره النهائي.
          </p>
          <label className="mt-3 flex min-h-[44px] cursor-pointer items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1 h-5 w-5 shrink-0 accent-primary"
              checked={acceptedTerms}
              onChange={(e) => setAcceptedTerms(e.target.checked)}
              required
            />
            <span>قرأت العرض الحالي وأوافق على شروطه.</span>
          </label>
          <button type="submit" className="btn-primary mt-3 w-full" disabled={busy !== null || !acceptedTerms}>
            {busy === "accept" ? "جارٍ…" : "أقبل العرض الحالي"}
          </button>
        </form>
      ) : null}

      {canWithdraw ? (
        <form
          className="card"
          aria-label="الانسحاب من المجموعة"
          onSubmit={(e) => {
            e.preventDefault();
            void run("withdraw", () =>
              apiFetch(`/api/v1/participations/${participation.id}/withdraw`, { method: "POST", body: {} }),
            );
          }}
        >
          <h2 className="text-lg">الانسحاب</h2>
          <p className="mt-1 text-sm text-muted">الانسحاب يلغي حجزك قبل التنفيذ. يمكنك الانضمام مجددًا إن ظلت المجموعة تجمع.</p>
          <button
            type="submit"
            className="min-h-[48px] w-full rounded-md border border-danger bg-white px-5 font-bold text-danger"
            disabled={busy !== null}
          >
            {busy === "withdraw" ? "جارٍ…" : "انسحب من المجموعة"}
          </button>
        </form>
      ) : null}

      {error ? (
        <p className="text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}

      <a href={`/g/${groupSlug}`} className="btn-secondary w-full">
        عرض صفحة المجموعة
      </a>
    </div>
  );
}
