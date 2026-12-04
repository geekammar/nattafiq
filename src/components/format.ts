/** Shared formatting + Arabic labels for B01 pages (no I/O, no secrets). */

const egp = new Intl.NumberFormat("ar-EG", {
  style: "currency",
  currency: "EGP",
  maximumFractionDigits: 2,
});

/** Minor units (decimal string) -> formatted EGP, e.g. "60000" -> "٦٠٠ ج.م.". */
export function formatMoneyMinor(minor: string | null | undefined): string {
  if (minor === null || minor === undefined) return "—";
  const pounds = Number(BigInt(minor)) / 100;
  return egp.format(pounds);
}

/** EGP pounds typed by the user -> minor-unit decimal string. */
export function poundsToMinor(pounds: string): string | null {
  const trimmed = pounds.trim();
  if (trimmed === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  return String(BigInt(whole) * 100n + BigInt((frac + "00").slice(0, 2) || "0"));
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("ar-EG", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Cairo",
  }).format(d);
}

export function lifecycleLabel(lifecycle: string): string {
  switch (lifecycle) {
    case "DRAFT":
      return "مسودة";
    case "COLLECTING":
      return "تجمع مشاركين";
    case "CONFIRMING":
      return "بانتظار التأكيد";
    case "ORDERED":
      return "تم الطلب";
    case "FULFILLING":
      return "قيد التوصيل";
    case "COMPLETED":
      return "مكتملة";
    case "CLOSED_WITH_ISSUES":
      return "أُغلقت بمشاكل";
    case "CANCELLED":
      return "ملغاة";
    case "EXPIRED":
      return "منتهية";
    default:
      return lifecycle;
  }
}

export function participationLabel(state: string): string {
  switch (state) {
    case "PENDING_APPROVAL":
      return "بانتظار موافقة المنظم";
    case "INTERESTED":
      return "مهتم — لم يُحجز بعد";
    case "RESERVED":
      return "محجوز";
    case "WAITLISTED":
      return "في قائمة الانتظار";
    case "CONFIRMED":
      return "مؤكد";
    case "WITHDRAWN":
      return "منسحب";
    case "REJECTED":
      return "مرفوض";
    case "EXPIRED":
      return "منتهي";
    case "ORDERED":
      return "تم الطلب";
    case "NOT_SELECTED":
      return "غير مختار";
    case "CANCELLED":
      return "ملغى";
    default:
      return state;
  }
}

export function paymentPolicyLabel(policy: string): string {
  switch (policy) {
    case "COD":
      return "الدفع عند الاستلام";
    case "EXTERNAL_ORGANIZER":
      return "تحويل خارجي للمنظم (خاصة فقط)";
    case "DEPOSIT_COD":
      return "عربون + الدفع عند الاستلام";
    case "PROTECTED":
      return "شراء محمي";
    default:
      return policy;
  }
}

export function pricingKindLabel(kind: string): string {
  switch (kind) {
    case "FINAL":
      return "سعر نهائي";
    case "ESTIMATE":
      return "سعر تقديري";
    case "UNKNOWN":
      return "السعر غير معروف بعد";
    default:
      return kind;
  }
}

export function visibilityLabel(visibility: string): string {
  return visibility === "PRIVATE" ? "خاصة — بدعوة فقط" : "عامة — عبر الرابط";
}

/** B02 workstream B labels — payment + fulfillment. */
export function paymentMethodLabel(method: string): string {
  switch (method) {
    case "BANK_TRANSFER":
      return "تحويل بنكي";
    case "WALLET_TRANSFER":
      return "تحويل محفظة إلكترونية";
    case "CASH_HANDOVER":
      return "تسليم نقدي يدًا بيد";
    default:
      return method;
  }
}

export function paymentReportKindLabel(kind: string): string {
  return kind === "REFUND_REPORTED" ? "بلاغ استرداد" : "بلاغ دفع";
}

export function paymentReportStateLabel(state: string): string {
  switch (state) {
    case "REPORTED":
      return "مُبلَّغ عنه — بانتظار إقرار المنظم";
    case "ACKNOWLEDGED":
      return "أقرّ به المنظم (ليس تحققًا بنكيًا)";
    case "DISPUTED":
      return "متنازَع عليه";
    case "VOIDED":
      return "ملغى";
    default:
      return state;
  }
}

export function fulfillmentItemStateLabel(state: string): string {
  switch (state) {
    case "PENDING":
      return "بانتظار التسليم";
    case "REPORTED_DELIVERED":
      return "أبلغ المنظم بالتسليم — بانتظار تأكيدك";
    case "RECEIVED":
      return "تم الاستلام";
    case "ISSUE_OPEN":
      return "مشكلة مفتوحة";
    case "FAILED":
      return "فشل التسليم";
    default:
      return state;
  }
}

/** Savings are shown ONLY when a reference price is above the group price. */
export function savingsMinor(
  referenceMinor: string | null | undefined,
  unitMinor: string | null | undefined,
): string | null {
  if (!referenceMinor || !unitMinor) return null;
  const diff = BigInt(referenceMinor) - BigInt(unitMinor);
  if (diff <= 0n) return null;
  return diff.toString();
}

/**
 * Client-side total for a FINAL offer, using the server's own formula
 * (quantity * (unit + extraPerUnit) + extraPerParticipant).
 *
 * WORKAROUND for a workstream-A defect: the participation service's
 * `totalFor` passes pg BIGINT columns (returned as strings by node-pg)
 * straight into BigInt arithmetic inside a try/catch, so every
 * server-computed totalMinor is null (verified live: FINAL offer,
 * quantity 3, totalMinor null). Until A fixes totalFor to convert with
 * BigInt(...), the UI computes the total from the offer DTO — ONLY when
 * the pricing offer is the current one (accepted version is null, which
 * the service treats as "price by the current offer", or equals the
 * current version). Never compute across a different accepted version.
 */
export function computeTotalMinor(
  quantity: number,
  unitPriceMinor: string | null | undefined,
  extraPerUnitMinor: string | null | undefined,
  extraPerParticipantMinor: string | null | undefined,
): string | null {
  if (unitPriceMinor === null || unitPriceMinor === undefined) return null;
  try {
    const total =
      BigInt(quantity) * (BigInt(unitPriceMinor) + BigInt(extraPerUnitMinor ?? "0")) +
      BigInt(extraPerParticipantMinor ?? "0");
    return total.toString();
  } catch {
    return null;
  }
}
