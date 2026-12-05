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
 * sessionStorage (see src/lib/join-intent.ts) and the sign-in sheet
 * (or its full-page fallback) carries redirect_url back to this
 * group page, so the user returns directly to the group — never to
 * a generic dashboard — with the quantity prefilled. The intent is
 * only a prefill: the reservation still needs explicit confirmation,
 * and the server revalidates capacity, price, offer version,
 * deadlines and authorization before committing (a changed offer
 * surfaces as STALE_OFFER). A stored intent that no longer matches
 * this group / offer version (or expired while the guest was signing
 * in) is discarded AND surfaced as a visible notice — never silently
 * reset to quantity 1.
 *
 * After a successful join the page's server-rendered progress
 * (reserved units / participant count) is refreshed via
 * router.refresh(), so the new state shows without a manual reload.
 * The success card itself is local client state and stays visible.
 */
"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import AuthSheet from "./auth-sheet";
import { notifyGroupChanged } from "./freshness";
import { formatMoneyMinor } from "./format";
import { computeTotal, minorToString } from "@/shared/money";
import {
  clearJoinIntentFromSession,
  hasStoredJoinIntentFromSession,
  loadJoinIntentFromSession,
  normalizeJoinQuantity,
  saveJoinIntentToSession,
} from "@/lib/join-intent";
import { recordFunnelEvent } from "@/lib/funnel";
import type { z } from "zod";
import { joinResponseSchema } from "@/shared/contracts";

type JoinResponse = z.infer<typeof joinResponseSchema>;

function QuantityField({
  quantity,
  setQuantity,
  minUnits,
  maxUnits,
}: {
  quantity: number;
  setQuantity: (qty: number) => void;
  minUnits: number;
  maxUnits: number | null;
}) {
  return (
    <div className="mt-4">
      <label className="label" htmlFor="join-quantity">
        الكمية (وحدة)
      </label>
      <input
        id="join-quantity"
        className="input"
        type="number"
        min={1}
        max={1000}
        value={quantity}
        onChange={(e) => setQuantity(Math.min(1000, Math.max(1, Math.trunc(Number(e.target.value) || 1))))}
        required
      />
      <p className="mt-1 text-sm text-muted">
        الحد الأدنى للمجموعة: {minUnits} وحدة
        {maxUnits !== null ? ` — الحد الأقصى: ${maxUnits} وحدة` : ""}
      </p>
    </div>
  );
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
}) {
  const [quantity, setQuantity] = useState(1);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [waitlistIfFull, setWaitlistIfFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<JoinResponse | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [staleIntent, setStaleIntent] = useState(false);
  const authCompletedFired = useRef(false);
  const router = useRouter();
  const pathname = usePathname();

  // Intent restore (frictionless auth): a guest who picked a quantity,
  // signed in, and was redirected back here gets that quantity back —
  // but only when the intent still names THIS group and THIS offer
  // version. A changed offer discards the intent (the server also
  // revalidates at submit, so a stale intent can never silently book
  // against changed terms) — and the discard is SURFACED as a notice,
  // not silent. A consumed intent also completes the auth funnel
  // (auth_completed). One-shot: the intent is cleared after use.
  useEffect(() => {
    if (!signedIn) return;
    const intent = loadJoinIntentFromSession();
    if (intent && intent.groupId === groupId && intent.offerVersionId === offerVersionId) {
      const restored = normalizeJoinQuantity(intent.quantity);
      if (restored !== null) setQuantity(restored);
      if (!authCompletedFired.current) {
        authCompletedFired.current = true;
        recordFunnelEvent(groupId, "auth_completed");
      }
    } else if (hasStoredJoinIntentFromSession()) {
      setStaleIntent(true);
    }
    clearJoinIntentFromSession();
  }, [signedIn, groupId, offerVersionId]);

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

  /** Guest entry to auth: save the intent, record the funnel's join
   * intent + auth-start steps, then open the lightweight auth sheet
   * (bottom sheet / dialog) instead of navigating away immediately.
   * The sheet always carries the same reliable redirect fallback —
   * the full /sign-in page with redirect_url back to THIS group —
   * so a guest who prefers (or needs) the full page loses nothing.
   * The intent save runs synchronously before the sheet opens. */
  function saveIntent() {
    saveJoinIntentToSession({ groupId, offerVersionId, quantity, savedAt: Date.now() });
  }

  function openAuth() {
    saveIntent();
    recordFunnelEvent(groupId, "join_intent");
    recordFunnelEvent(groupId, "auth_started");
    setAuthOpen(true);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const data = await apiFetch<JoinResponse>(`/api/v1/groups/${groupId}/join`, {
        method: "POST",
        body: {
          quantity,
          offerVersionId,
          acceptedTerms: true,
          waitlistIfFull,
        },
      });
      setDone(data);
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
        setError(err.code === "STALE_OFFER" ? "تغيّر العرض — حدّث الصفحة وحاول مجددًا." : err.message);
      } else {
        setError("تعذّر إرسال طلب الانضمام. حاول مجددًا.");
      }
    } finally {
      setBusy(false);
    }
  }

  if (!signedIn) {
    return (
      <div className="card" aria-label="الانضمام إلى المجموعة">
        <h2 className="text-xl">انضم إلى المجموعة</h2>
        <QuantityField quantity={quantity} setQuantity={setQuantity} minUnits={minUnits} maxUnits={maxUnits} />
        <TotalPreview
          pricingKind={pricingKind}
          unitPriceMinor={unitPriceMinor}
          quantity={quantity}
          totalMinor={totalMinor}
          totalOverCap={totalOverCap}
          extraPerUnitMinor={extraPerUnitMinor}
          extraPerParticipantMinor={extraPerParticipantMinor}
        />
        <p className="mt-3 text-sm text-muted">
          تحتاج إلى حساب موثّق قبل تأكيد الحجز — ولن يُحفظ أي حجز قبل أن تراجع التفاصيل وتؤكدها بنفسك بعد
          تسجيل الدخول.
        </p>
        <button type="button" className="btn-primary mt-4 w-full" onClick={openAuth}>
          تسجيل الدخول للانضمام
        </button>
        {authOpen ? <AuthSheet returnUrl={pathname} onClose={() => setAuthOpen(false)} /> : null}
      </div>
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

  return (
    <form onSubmit={submit} className="card" aria-label="الانضمام إلى المجموعة">
      <h2 className="text-xl">انضم إلى المجموعة</h2>
      {staleIntent ? (
        <p className="mt-3 rounded-md bg-warning-soft px-3 py-2 text-sm font-bold" role="status">
          تغيّر العرض أو انتهت صلاحية اختيارك السابق — راجع التفاصيل الحالية والكمية قبل الانضمام.
        </p>
      ) : null}
      <QuantityField quantity={quantity} setQuantity={setQuantity} minUnits={minUnits} maxUnits={maxUnits} />
      <TotalPreview
        pricingKind={pricingKind}
        unitPriceMinor={unitPriceMinor}
        quantity={quantity}
        totalMinor={totalMinor}
        totalOverCap={totalOverCap}
        extraPerUnitMinor={extraPerUnitMinor}
        extraPerParticipantMinor={extraPerParticipantMinor}
      />
      <label className="mt-4 flex min-h-[44px] cursor-pointer items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1 h-5 w-5 shrink-0 accent-primary"
          checked={acceptedTerms}
          onChange={(e) => setAcceptedTerms(e.target.checked)}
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
      <button type="submit" className="btn-primary mt-4 w-full" disabled={busy || !acceptedTerms}>
        {busy ? "جارٍ الإرسال…" : "انضم الآن"}
      </button>
      <p className="mt-2 text-sm text-muted">لا تدفع شيئًا الآن — الدفع عند الاستلام فقط.</p>
    </form>
  );
}
