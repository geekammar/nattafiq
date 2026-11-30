/**
 * JoinForm — join a public COLLECTING group. The server enforces
 * capacity, deadline, offer version, and terms; the UI only reflects
 * those rules. Unknown/estimate offers never show a total as final:
 * the total is shown only for a FINAL offer with a unit price.
 *
 * After a successful join the page's server-rendered progress
 * (reserved units / participant count) is refreshed via
 * router.refresh(), so the new state shows without a manual reload.
 * The success card itself is local client state and stays visible.
 */
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import { formatMoneyMinor } from "./format";
import type { z } from "zod";
import { joinResponseSchema } from "@/shared/contracts";

type JoinResponse = z.infer<typeof joinResponseSchema>;

export default function JoinForm({
  groupId,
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
  const router = useRouter();

  const totalMinor =
    pricingKind === "FINAL" && unitPriceMinor !== null && extraPerUnitMinor !== null && extraPerParticipantMinor !== null
      ? (
          BigInt(unitPriceMinor) * BigInt(quantity) +
          BigInt(extraPerUnitMinor) * BigInt(quantity) +
          BigInt(extraPerParticipantMinor)
        ).toString()
      : null;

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
      // success card above is local state and stays visible.
      router.refresh();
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
      <div className="card">
        <p className="text-sm font-bold">سجّل دخولك للانضمام.</p>
        <p className="mt-1 text-sm text-muted">تحتاج إلى حساب موثّق قبل حجز وحدات في هذه المجموعة.</p>
        <Link href="/sign-in" className="btn-primary mt-4 w-full">
          تسجيل الدخول
        </Link>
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
          onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
          required
        />
        <p className="mt-1 text-sm text-muted">
          الحد الأدنى للمجموعة: {minUnits} وحدة
          {maxUnits !== null ? ` — الحد الأقصى: ${maxUnits} وحدة` : ""}
        </p>
      </div>
      {totalMinor !== null ? (
        <p className="mt-3 text-lg font-bold">
          الإجمالي: {formatMoneyMinor(totalMinor)}{" "}
          <span className="text-sm font-normal text-muted">(يشمل المصاريف الإضافية المعلنة)</span>
        </p>
      ) : pricingKind === "FINAL" && unitPriceMinor !== null ? (
        <p className="mt-3 text-sm text-muted">
          سعر الوحدة: {formatMoneyMinor(unitPriceMinor)} — الإجمالي النهائي يظهر بعد تأكيد الحجز.
        </p>
      ) : (
        <p className="mt-3 text-sm text-muted">
          {pricingKind === "ESTIMATE"
            ? "السعر تقديري — الإجمالي النهائي يُحسب عند تثبيت العرض النهائي."
            : "السعر غير معروف بعد — لن يُطلب منك أي مبلغ قبل إعلان سعر واضح."}
        </p>
      )}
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
