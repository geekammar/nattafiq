/**
 * OfferFields — controlled inputs for an offer payload, shared by the
 * create wizard and the organizer's "publish a new offer" form.
 * Money is typed in EGP pounds and converted to minor units by the
 * caller (poundsToMinor). A FINAL offer requires a unit price.
 */
"use client";

export interface OfferFormValue {
  title: string;
  description: string;
  unitLabel: string;
  pricingKind: "FINAL" | "ESTIMATE" | "UNKNOWN";
  unitPricePounds: string;
  referencePricePounds: string;
  extraPerUnitPounds: string;
  extraPerParticipantPounds: string;
  supplierName: string;
  supplierReferenceUrl: string;
  supplierAcceptanceSource: string;
  deliveryTerms: string;
  cancellationTerms: string;
}

export const emptyOffer: OfferFormValue = {
  title: "",
  description: "",
  unitLabel: "قطعة",
  pricingKind: "FINAL",
  unitPricePounds: "",
  referencePricePounds: "",
  extraPerUnitPounds: "0",
  extraPerParticipantPounds: "0",
  supplierName: "",
  supplierReferenceUrl: "",
  supplierAcceptanceSource: "",
  deliveryTerms: "",
  cancellationTerms: "",
};

export default function OfferFields({
  value,
  onChange,
  idPrefix,
}: {
  value: OfferFormValue;
  onChange: (next: OfferFormValue) => void;
  idPrefix: string;
}) {
  const set = <K extends keyof OfferFormValue>(key: K, v: OfferFormValue[K]) =>
    onChange({ ...value, [key]: v });
  const id = (name: string) => `${idPrefix}-${name}`;

  return (
    <div className="space-y-4">
      <div>
        <label className="label" htmlFor={id("title")}>
          اسم المنتج / العرض *
        </label>
        <input
          id={id("title")}
          className="input"
          maxLength={120}
          value={value.title}
          onChange={(e) => set("title", e.target.value)}
          required
        />
      </div>
      <div>
        <label className="label" htmlFor={id("description")}>
          وصف العرض
        </label>
        <textarea
          id={id("description")}
          className="input min-h-[88px]"
          maxLength={2000}
          value={value.description}
          onChange={(e) => set("description", e.target.value)}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={id("unitLabel")}>
            وحدة القياس *
          </label>
          <input
            id={id("unitLabel")}
            className="input"
            maxLength={40}
            value={value.unitLabel}
            onChange={(e) => set("unitLabel", e.target.value)}
            required
          />
        </div>
        <div>
          <label className="label" htmlFor={id("pricingKind")}>
            نوع السعر *
          </label>
          <select
            id={id("pricingKind")}
            className="input"
            value={value.pricingKind}
            onChange={(e) => set("pricingKind", e.target.value as OfferFormValue["pricingKind"])}
          >
            <option value="FINAL">سعر نهائي</option>
            <option value="ESTIMATE">سعر تقديري</option>
            <option value="UNKNOWN">غير معروف بعد</option>
          </select>
        </div>
      </div>
      {value.pricingKind === "FINAL" ? (
        <div>
          <label className="label" htmlFor={id("unitPrice")}>
            سعر الوحدة الجماعي (جنيه مصري) *
          </label>
          <input
            id={id("unitPrice")}
            className="input"
            type="text"
            inputMode="decimal"
            placeholder="مثال: 150"
            value={value.unitPricePounds}
            onChange={(e) => set("unitPricePounds", e.target.value)}
            required
          />
        </div>
      ) : (
        <p className="text-sm text-muted">
          {value.pricingKind === "ESTIMATE"
            ? "السعر التقديري يُعرض كتقدير فقط — ولن يُعرض أبدًا كأنه سعر مؤكد."
            : "بدون سعر بعد — سيُطلب من المشاركين تأكيد العرض النهائي عند إعلانه."}
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={id("refPrice")}>
            السعر المرجعي للوحدة (ج.م) — اختياري
          </label>
          <input
            id={id("refPrice")}
            className="input"
            type="text"
            inputMode="decimal"
            value={value.referencePricePounds}
            onChange={(e) => set("referencePricePounds", e.target.value)}
          />
          <p className="mt-1 text-sm text-muted">سعر الشراء الفردي للمقارنة فقط، إن وُجد.</p>
        </div>
        <div>
          <label className="label" htmlFor={id("extraUnit")}>
            مصاريف إضافية لكل وحدة (ج.م)
          </label>
          <input
            id={id("extraUnit")}
            className="input"
            type="text"
            inputMode="decimal"
            value={value.extraPerUnitPounds}
            onChange={(e) => set("extraPerUnitPounds", e.target.value)}
          />
        </div>
      </div>
      <div>
        <label className="label" htmlFor={id("extraParticipant")}>
          مصاريف إضافية لكل مشارك (ج.م)
        </label>
        <input
          id={id("extraParticipant")}
          className="input"
          type="text"
          inputMode="decimal"
          value={value.extraPerParticipantPounds}
          onChange={(e) => set("extraPerParticipantPounds", e.target.value)}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={id("supplierName")}>
            اسم المورد
          </label>
          <input
            id={id("supplierName")}
            className="input"
            maxLength={200}
            value={value.supplierName}
            onChange={(e) => set("supplierName", e.target.value)}
          />
        </div>
        <div>
          <label className="label" htmlFor={id("supplierUrl")}>
            رابط مرجعي للمورد
          </label>
          <input
            id={id("supplierUrl")}
            className="input"
            type="url"
            dir="ltr"
            placeholder="https://…"
            value={value.supplierReferenceUrl}
            onChange={(e) => set("supplierReferenceUrl", e.target.value)}
          />
        </div>
      </div>
      <div>
        <label className="label" htmlFor={id("acceptance")}>
          مصدر موافقة المورد
        </label>
        <input
          id={id("acceptance")}
          className="input"
          maxLength={500}
          placeholder="مثال: رسالة واتساب من المورد بتاريخ…"
          value={value.supplierAcceptanceSource}
          onChange={(e) => set("supplierAcceptanceSource", e.target.value)}
        />
        <p className="mt-1 text-sm text-muted">
          موافقة المورد يبلّغ عنها المنظم — وليست تحققًا مستقلًا من المنصة.
        </p>
      </div>
      <div>
        <label className="label" htmlFor={id("delivery")}>
          شروط التسليم
        </label>
        <textarea
          id={id("delivery")}
          className="input min-h-[72px]"
          maxLength={1000}
          value={value.deliveryTerms}
          onChange={(e) => set("deliveryTerms", e.target.value)}
        />
      </div>
      <div>
        <label className="label" htmlFor={id("cancellation")}>
          شروط الإلغاء
        </label>
        <textarea
          id={id("cancellation")}
          className="input min-h-[72px]"
          maxLength={1000}
          value={value.cancellationTerms}
          onChange={(e) => set("cancellationTerms", e.target.value)}
        />
      </div>
    </div>
  );
}
