/**
 * Create-group wizard — 3 steps (details -> offer -> review/preview),
 * then publish + share sheet. Creates the group as DRAFT, then publishes
 * it in one flow; each step is validated before advancing.
 *
 * MVP policy guardrails (server-enforced, reflected here):
 * - Public groups are COD-only.
 * - Private external transfer is organizer-reported only, with the
 *   explicit risk warning; no transfer instructions are shown (B02).
 * - DEPOSIT_COD / PROTECTED / MANAGED modes are disabled in B01 and are
 *   not offered at all.
 */
"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import OfferFields, { emptyOffer, type OfferFormValue } from "./offer-fields";
import ShareButtons from "./share-buttons";
import { ExternalTransferWarning } from "./ui";
import { formatDate, formatMoneyMinor, poundsToMinor } from "./format";
import { deadlineError, parseDeadlineInput, DEADLINE_FORMAT_HINT } from "@/lib/deadline-input";
import type { z } from "zod";
import { groupDetailDtoSchema } from "@/shared/contracts";

type GroupDetail = z.infer<typeof groupDetailDtoSchema>;

interface CreateResponse {
  group: GroupDetail;
  offer: { id: string };
}

const STEPS = ["التفاصيل", "العرض والمورد", "المراجعة والنشر"] as const;

export default function CreateWizard() {
  const [step, setStep] = useState(0);
  const [intent, setIntent] = useState<"KNOWN_OFFER" | "SEEK_OFFER">("KNOWN_OFFER");
  const [visibility, setVisibility] = useState<"PUBLIC_LINK" | "PRIVATE">("PUBLIC_LINK");
  const [paymentPolicy, setPaymentPolicy] = useState<"COD" | "EXTERNAL_ORGANIZER">("COD");
  const [fulfillmentPolicy, setFulfillmentPolicy] = useState<"ORGANIZER" | "SUPPLIER">("SUPPLIER");
  const [productKind, setProductKind] = useState<"PHYSICAL" | "PERMITTED_DIGITAL" | "OTHER">("PHYSICAL");
  const [minUnits, setMinUnits] = useState(5);
  const [maxUnits, setMaxUnits] = useState("");
  const [deadline, setDeadline] = useState("");
  const [offer, setOffer] = useState<OfferFormValue>(emptyOffer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [published, setPublished] = useState<GroupDetail | null>(null);

  // Live parse of the typed deadline, so the wizard can show what will
  // actually be saved (and the exact format error) before "التالي".
  const parsedDeadline = useMemo(
    () => (deadline.trim() === "" ? null : parseDeadlineInput(deadline)),
    [deadline],
  );

  function step1Valid(): string | null {
    if (!Number.isInteger(minUnits) || minUnits < 1) return "الحد الأدنى للوحدات يجب أن يكون 1 على الأقل.";
    const max = maxUnits.trim() === "" ? null : Number(maxUnits);
    if (max !== null && (!Number.isInteger(max) || max < minUnits)) return "الحد الأقصى يجب أن يكون أكبر من أو يساوي الحد الأدنى.";
    const deadlineProblem = deadlineError(deadline);
    if (deadlineProblem) return deadlineProblem;
    if (visibility === "PUBLIC_LINK" && paymentPolicy !== "COD") return "المجموعات العامة: الدفع عند الاستلام فقط.";
    if (visibility === "PUBLIC_LINK" && fulfillmentPolicy !== "SUPPLIER")
      return "المجموعات العامة: التنفيذ عن طريق المورد.";
    return null;
  }

  function step2Valid(): string | null {
    if (offer.title.trim().length < 1) return "اسم المنتج / العرض مطلوب.";
    if (offer.unitLabel.trim().length < 1) return "وحدة القياس مطلوبة.";
    if (offer.pricingKind === "FINAL") {
      if (poundsToMinor(offer.unitPricePounds) === null) return "أدخل سعر الوحدة الجماعي (رقم صحيح بالجنيه).";
    }
    if (offer.referencePricePounds.trim() !== "" && poundsToMinor(offer.referencePricePounds) === null)
      return "السعر المرجعي يجب أن يكون رقمًا صحيحًا.";
    if (poundsToMinor(offer.extraPerUnitPounds) === null) return "المصاريف الإضافية لكل وحدة يجب أن تكون رقمًا.";
    if (poundsToMinor(offer.extraPerParticipantPounds) === null) return "المصاريف الإضافية لكل مشارك يجب أن تكون رقمًا.";
    if (offer.supplierReferenceUrl.trim() !== "" && !/^https?:\/\/.+/.test(offer.supplierReferenceUrl.trim()))
      return "رابط المورد يجب أن يبدأ بـ https://.";
    if (visibility === "PUBLIC_LINK" && offer.supplierAcceptanceSource.trim() === "")
      return "المجموعات العامة تحتاج مصدر موافقة المورد (مثال: رسالة واتساب من المورد).";
    return null;
  }

  function next() {
    setError(null);
    const problem = step === 0 ? step1Valid() : step2Valid();
    if (problem) {
      setError(problem);
      return;
    }
    setStep((s) => Math.min(2, s + 1));
  }

  function buildOfferPayload() {
    const payload: Record<string, unknown> = {
      title: offer.title.trim(),
      unitLabel: offer.unitLabel.trim(),
      pricingKind: offer.pricingKind,
      currency: "EGP",
      extraPerUnitMinor: poundsToMinor(offer.extraPerUnitPounds) ?? "0",
      extraPerParticipantMinor: poundsToMinor(offer.extraPerParticipantPounds) ?? "0",
    };
    if (offer.description.trim() !== "") payload.description = offer.description.trim();
    if (offer.pricingKind === "FINAL") payload.unitPriceMinor = poundsToMinor(offer.unitPricePounds);
    const ref = poundsToMinor(offer.referencePricePounds);
    if (ref !== null) payload.referencePriceMinor = ref;
    if (offer.supplierName.trim() !== "") payload.supplierName = offer.supplierName.trim();
    if (offer.supplierReferenceUrl.trim() !== "")
      payload.supplierReferenceUrl = offer.supplierReferenceUrl.trim();
    if (offer.supplierAcceptanceSource.trim() !== "")
      payload.supplierAcceptanceSource = offer.supplierAcceptanceSource.trim();
    if (offer.deliveryTerms.trim() !== "") payload.deliveryTerms = offer.deliveryTerms.trim();
    if (offer.cancellationTerms.trim() !== "") payload.cancellationTerms = offer.cancellationTerms.trim();
    return payload;
  }

  async function publish() {
    setError(null);
    // Defensive re-parse: publish is only reachable after step1Valid
    // passed, but never send an unparsed deadline to the server.
    const parsed = parseDeadlineInput(deadline);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    try {
      const iso = parsed.iso;
      const max = maxUnits.trim() === "" ? undefined : Number(maxUnits);
      const body: Record<string, unknown> = {
        intent,
        visibility,
        paymentPolicy,
        fulfillmentPolicy,
        productKind,
        minUnits,
        collectionDeadline: iso,
        offer: buildOfferPayload(),
      };
      if (max !== undefined) body.maxUnits = max;
      if (offer.supplierName.trim() !== "") {
        body.supplierReference = {
          name: offer.supplierName.trim(),
          ...(offer.supplierReferenceUrl.trim() !== ""
            ? { publicReferenceUrl: offer.supplierReferenceUrl.trim() }
            : {}),
        };
      }
      const created = await apiFetch<CreateResponse>("/api/v1/groups", { method: "POST", body });
      const group = await apiFetch<GroupDetail>(`/api/v1/groups/${created.group.id}/publish`, {
        method: "POST",
        body: { expectedRevision: created.group.revision },
      });
      setPublished(group);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.fieldErrors ? Object.values(err.fieldErrors).flat().join(" ") : err.message);
      } else {
        setError("تعذّر إنشاء المجموعة. حاول مجددًا.");
      }
    } finally {
      setBusy(false);
    }
  }

  if (published) {
    return (
      <div className="card" role="status">
        <p className="chip bg-success-soft font-bold text-success">تم النشر بنجاح</p>
        <h2 className="mt-3 text-2xl">مجموعتك جاهزة للمشاركة</h2>
        <p className="mt-2 text-sm text-muted">
          المجموعة الآن عامة عبر الرابط (أو خاصة بالدعوة). شارك الرابط ليبدأ الانضمام.
        </p>
        <div className="mt-5">
          <ShareButtons groupId={published.id} slug={published.slug} title={published.currentOffer?.title ?? "مجموعة نتفق"} />
        </div>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row">
          <a href={`/g/${published.slug}`} className="btn-secondary flex-1">
            عرض صفحة المجموعة
          </a>
          <a href={`/my-groups/${published.id}`} className="btn-secondary flex-1">
            لوحة المنظم
          </a>
          <Link href="/my-groups" className="btn-secondary flex-1">
            مجموعاتي
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div>
      <ol className="flex gap-2" aria-label="خطوات إنشاء المجموعة">
        {STEPS.map((label, i) => (
          <li
            key={label}
            aria-current={i === step ? "step" : undefined}
            className={`flex-1 rounded-md px-2 py-2 text-center text-sm font-bold ${
              i === step ? "bg-primary text-white" : i < step ? "bg-primary-soft text-primary" : "bg-subtle text-muted"
            }`}
          >
            {i + 1}. {label}
          </li>
        ))}
      </ol>

      {error ? (
        <p className="mt-4 text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}

      {step === 0 ? (
        <div className="card mt-4 space-y-4">
          <div>
            <label className="label" htmlFor="w-intent">
              نوع المجموعة
            </label>
            <select id="w-intent" className="input" value={intent} onChange={(e) => setIntent(e.target.value as typeof intent)}>
              <option value="KNOWN_OFFER">عرض معروف — السعر والمورد محددان</option>
              <option value="SEEK_OFFER">نبحث عن عرض — نجمع مهتمين أولًا</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="w-visibility">
              ظهور المجموعة
            </label>
            <select
              id="w-visibility"
              className="input"
              value={visibility}
              onChange={(e) => {
                const v = e.target.value as typeof visibility;
                setVisibility(v);
                if (v === "PUBLIC_LINK") {
                  setPaymentPolicy("COD");
                  setFulfillmentPolicy("SUPPLIER");
                }
              }}
            >
              <option value="PUBLIC_LINK">عامة — أي شخص لديه الرابط ينضم</option>
              <option value="PRIVATE">خاصة — بدعوة وموافقة المنظم فقط</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="w-payment">
              طريقة الدفع
            </label>
            <select
              id="w-payment"
              className="input"
              value={paymentPolicy}
              onChange={(e) => setPaymentPolicy(e.target.value as typeof paymentPolicy)}
            >
              <option value="COD">الدفع عند الاستلام</option>
              {visibility === "PRIVATE" ? <option value="EXTERNAL_ORGANIZER">تحويل خارجي للمنظم (خاصة فقط)</option> : null}
            </select>
            {visibility === "PUBLIC_LINK" ? (
              <p className="mt-1 text-sm text-muted">المجموعات العامة: الدفع عند الاستلام فقط — لا دفع مسبق.</p>
            ) : null}
          </div>
          {visibility === "PRIVATE" && paymentPolicy === "EXTERNAL_ORGANIZER" ? (
            <ExternalTransferWarning />
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="w-fulfillment">
                التنفيذ
              </label>
              <select
                id="w-fulfillment"
                className="input"
                value={fulfillmentPolicy}
                onChange={(e) => setFulfillmentPolicy(e.target.value as typeof fulfillmentPolicy)}
              >
                {visibility === "PRIVATE" ? <option value="ORGANIZER">المنظم ينفّذ</option> : null}
                <option value="SUPPLIER">المورد ينفّذ</option>
              </select>
              {visibility === "PUBLIC_LINK" ? (
                <p className="mt-1 text-sm text-muted">المجموعات العامة: التنفيذ عن طريق المورد.</p>
              ) : null}
            </div>
            <div>
              <label className="label" htmlFor="w-kind">
                نوع المنتج
              </label>
              <select id="w-kind" className="input" value={productKind} onChange={(e) => setProductKind(e.target.value as typeof productKind)}>
                <option value="PHYSICAL">منتج مادي</option>
                <option value="PERMITTED_DIGITAL">رقمي مسموح</option>
                <option value="OTHER">أخرى</option>
              </select>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="w-min">
                الحد الأدنى للوحدات *
              </label>
              <input
                id="w-min"
                className="input"
                type="number"
                min={1}
                max={10000}
                value={minUnits}
                onChange={(e) => setMinUnits(Number(e.target.value))}
                required
              />
            </div>
            <div>
              <label className="label" htmlFor="w-max">
                الحد الأقصى للوحدات (اختياري)
              </label>
              <input
                id="w-max"
                className="input"
                type="number"
                min={1}
                max={10000}
                value={maxUnits}
                onChange={(e) => setMaxUnits(e.target.value)}
              />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="w-deadline">
              موعد انتهاء التجميع *
            </label>
            {/* Plain text input, not datetime-local: the live B01
                acceptance found datetime-local does not accept directly
                typed values on mobile (segment-by-segment pickers only).
                Any of the formats in the hint is accepted; the parsed
                value is shown below as it is typed. */}
            <input
              id="w-deadline"
              data-testid="w-deadline"
              className="input"
              type="text"
              inputMode="text"
              autoComplete="off"
              dir="ltr"
              placeholder={DEADLINE_FORMAT_HINT}
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
              required
            />
            <p className="mt-1 text-sm text-muted">
              اكتب التاريخ والوقت بتوقيت القاهرة — {DEADLINE_FORMAT_HINT} — أو اليوم فقط (مثال: 2026-12-05) فيُحفظ نهاية اليوم 23:59.
            </p>
            {parsedDeadline?.ok ? (
              <p className="mt-1 text-sm font-bold text-success" role="status">
                سيُحفظ كـ: {formatDate(parsedDeadline.iso)} (بتوقيت القاهرة)
              </p>
            ) : deadline.trim() !== "" ? (
              <p className="mt-1 text-sm font-bold text-danger">
                {parsedDeadline?.error ?? ""}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {step === 1 ? (
        <div className="card mt-4">
          <OfferFields value={offer} onChange={setOffer} idPrefix="w-offer" />
        </div>
      ) : null}

      {step === 2 ? (
        <div className="card mt-4" aria-label="مراجعة قبل النشر">
          <h2 className="text-xl">راجع قبل النشر</h2>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted">المنتج</dt>
              <dd className="font-bold">{offer.title}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">السعر</dt>
              <dd className="font-bold">
                {offer.pricingKind === "FINAL"
                  ? `${formatMoneyMinor(poundsToMinor(offer.unitPricePounds))} / ${offer.unitLabel}`
                  : offer.pricingKind === "ESTIMATE"
                    ? "سعر تقديري — يُعرض كتقدير فقط"
                    : "غير معروف بعد"}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">الظهور</dt>
              <dd>{visibility === "PRIVATE" ? "خاصة — بدعوة فقط" : "عامة — عبر الرابط"}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">الدفع</dt>
              <dd>{paymentPolicy === "COD" ? "الدفع عند الاستلام" : "تحويل خارجي للمنظم (خاصة فقط)"}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">الحد الأدنى</dt>
              <dd>
                {minUnits} وحدة{maxUnits.trim() !== "" ? ` — الأقصى ${maxUnits}` : ""}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">ينتهي التجميع</dt>
              <dd>{parsedDeadline?.ok ? `${formatDate(parsedDeadline.iso)} (بتوقيت القاهرة)` : deadline}</dd>
            </div>
            {offer.supplierName.trim() !== "" ? (
              <div className="flex justify-between gap-4">
                <dt className="text-muted">المورد</dt>
                <dd>{offer.supplierName}</dd>
              </div>
            ) : null}
          </dl>
          {offer.description.trim() !== "" ? <p className="mt-3 text-sm">{offer.description}</p> : null}
          {visibility === "PRIVATE" && paymentPolicy === "EXTERNAL_ORGANIZER" ? (
            <div className="mt-4">
              <ExternalTransferWarning />
            </div>
          ) : null}
          <p className="mt-4 text-sm text-muted">
            بالنشر، تصبح المجموعة مرئية عبر رابطها، وموافقة المورد المعروضة هي إبلاغ منك كمنظم وليست
            تحققًا من المنصة.
          </p>
        </div>
      ) : null}

      <div className="mt-4 flex gap-2">
        {step > 0 ? (
          <button type="button" className="btn-secondary" onClick={() => { setError(null); setStep((s) => s - 1); }}>
            السابق
          </button>
        ) : null}
        {step < 2 ? (
          <button type="button" className="btn-primary flex-1" onClick={next}>
            التالي
          </button>
        ) : (
          <button type="button" className="btn-primary flex-1" onClick={publish} disabled={busy}>
            {busy ? "جارٍ النشر…" : "نشر المجموعة"}
          </button>
        )}
      </div>
    </div>
  );
}
