/**
 * ParticipationActions — participant-side actions on /my-reservations/[id]:
 * change quantity, accept the current offer, withdraw.
 *
 * Re-acceptance rule (server-enforced, UI reflects it): changing the
 * quantity clears the acceptance, and a new offer version requires an
 * explicit new acceptance. The UI therefore shows the acceptance state
 * against the CURRENT offer version id only — never a stale acceptance.
 *
 * After every successful mutation the page's server-rendered state
 * (summary, acceptance banner, status chip) is refreshed via
 * router.refresh(). That re-fetches the server components without
 * remounting this client component, so unsaved input (e.g. the
 * quantity field) is preserved. No full page reload, no manual reload.
 */
"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import { formatMoneyMinor } from "./format";
import type { z } from "zod";
import { participationDtoSchema } from "@/shared/contracts";

type Participation = z.infer<typeof participationDtoSchema>;

export default function ParticipationActions({
  participation,
  currentOfferVersionId,
  currentPricingKind,
  currentUnitPriceMinor,
  currentExtraPerUnitMinor,
  currentExtraPerParticipantMinor,
  groupSlug,
}: {
  participation: Participation;
  currentOfferVersionId: string | null;
  currentPricingKind: string | null;
  currentUnitPriceMinor: string | null;
  currentExtraPerUnitMinor: string;
  currentExtraPerParticipantMinor: string;
  groupSlug: string;
}) {
  const [quantity, setQuantity] = useState(participation.quantity);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const router = useRouter();

  const acceptedCurrent =
    participation.acceptedOfferVersionId !== null &&
    currentOfferVersionId !== null &&
    participation.acceptedOfferVersionId === currentOfferVersionId;

  const newTotal =
    currentPricingKind === "FINAL" && currentUnitPriceMinor !== null
      ? (
          BigInt(currentUnitPriceMinor) * BigInt(quantity) +
          BigInt(currentExtraPerUnitMinor) * BigInt(quantity) +
          BigInt(currentExtraPerParticipantMinor)
        ).toString()
      : null;

  async function run(id: string, fn: () => Promise<void>) {
    setError(null);
    setBusy(id);
    try {
      await fn();
      // Re-fetch the server components (summary, acceptance banner,
      // status chip) from the server. The server value always wins;
      // this component is not remounted, so the quantity input keeps
      // its value.
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر تنفيذ الإجراء. حاول مجددًا.");
    } finally {
      setBusy(null);
    }
  }

  const canChange = ["INTERESTED", "RESERVED", "WAITLISTED"].includes(participation.state);
  const canAccept =
    currentOfferVersionId !== null &&
    currentPricingKind === "FINAL" &&
    ["INTERESTED", "RESERVED"].includes(participation.state) &&
    !acceptedCurrent;
  const canWithdraw = !["WITHDRAWN", "REJECTED", "CANCELLED", "EXPIRED"].includes(participation.state);

  return (
    <div className="space-y-4">
      {acceptedCurrent ? (
        <p className="card border-s-4 border-success bg-success-soft text-sm font-bold" role="status">
          قبلتَ العرض الحالي.
          {participation.acceptedAt ? ` (قُبل في ${new Date(participation.acceptedAt).toLocaleString("ar-EG")})` : ""}
        </p>
      ) : currentOfferVersionId !== null &&
        currentPricingKind === "FINAL" &&
        ["INTERESTED", "RESERVED"].includes(participation.state) ? (
        <p className="card border-s-4 border-warning bg-warning-soft text-sm font-bold" role="status">
          لم تقبل العرض الحالي بعد — بما فيه عرض جديد نُشر بعد قبول سابق أو بعد تغيير الكمية. اقبله صراحةً
          أدناه.
        </p>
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
            void run("quantity", () =>
              apiFetch(`/api/v1/participations/${participation.id}/quantity`, {
                method: "PATCH",
                body: { quantity, offerVersionId: currentOfferVersionId },
              }),
            );
          }}
        >
          <h2 className="text-lg">تغيير الكمية</h2>
          <p className="mt-1 text-sm text-muted">
            تغيير الكمية يُلغي قبولك السابق للعرض — ستحتاج إلى قبوله مجددًا.
          </p>
          <div className="mt-3">
            <label className="label" htmlFor="res-quantity">
              الكمية (وحدة)
            </label>
            <input
              id="res-quantity"
              className="input"
              type="number"
              min={1}
              max={1000}
              value={quantity}
              onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
              required
            />
          </div>
          {newTotal !== null ? (
            <p className="mt-2 text-base font-bold">الإجمالي الجديد: {formatMoneyMinor(newTotal)}</p>
          ) : null}
          <button type="submit" className="btn-primary mt-3 w-full" disabled={busy !== null}>
            {busy === "quantity" ? "جارٍ الحفظ…" : "حفظ الكمية"}
          </button>
        </form>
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
