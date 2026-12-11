/**
 * PaymentActions — B02 workstream B client components.
 *
 * Organizer: set the private external payment instructions (before
 * confirmation only; a change requires a new offer version).
 * Participant: view the decrypted instructions after execution (with
 * the explicit disclosure), report an external payment, dispute their
 * own report. Organizer: acknowledge / resolve reports.
 *
 * The copy repeats the rule everywhere it matters: a report is NOT
 * bank verification, and an acknowledgment is NEVER supplier/bank
 * verification. After every successful mutation the page refreshes
 * via router.refresh() — no full page reload.
 */
"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import { notifyGroupChanged } from "./freshness";
import {
  formatDate,
  formatMoneyMinor,
  paymentMethodLabel,
  paymentReportKindLabel,
  paymentReportStateLabel,
} from "./format";
import type { z } from "zod";
import {
  paymentInstructionsDtoSchema,
  paymentInstructionsMetaDtoSchema,
  paymentReportDtoSchema,
} from "@/modules/payment/dtos";

type PaymentInstructions = z.infer<typeof paymentInstructionsDtoSchema>;
type PaymentInstructionsMeta = z.infer<typeof paymentInstructionsMetaDtoSchema>;
type PaymentReport = z.infer<typeof paymentReportDtoSchema>;

function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const router = useRouter();
  async function run(id: string, fn: () => Promise<void>, doneMessage?: string) {
    setError(null);
    setDone(null);
    setBusy(id);
    try {
      await fn();
      if (doneMessage) setDone(doneMessage);
      router.refresh();
      notifyGroupChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر تنفيذ الإجراء. حاول مجددًا.");
    } finally {
      setBusy(null);
    }
  }
  return { busy, error, done, run };
}

export function PaymentInstructionsForm({
  groupId,
  groupRevision,
  existing,
}: {
  groupId: string;
  groupRevision: number;
  existing: PaymentInstructionsMeta | null;
}) {
  const { busy, error, done, run } = useAction();
  const [method, setMethod] = useState("BANK_TRANSFER");
  const [recipient, setRecipient] = useState("");
  const [instructions, setInstructions] = useState("");

  if (existing) {
    return (
      <div className="card mt-4" data-testid="payment-instructions-set">
        <h2 className="text-xl">بيانات الدفع الخارجي</h2>
        <p className="mt-2 text-sm">
          تم حفظ بيانات الدفع لهذا العرض ({paymentMethodLabel(existing.method)}) — مشفّرة
          ومربوطة بإصدار العرض الحالي.
        </p>
        <p className="mt-1 text-sm text-muted">
          البصمة: <code dir="ltr">{existing.fingerprint.slice(0, 16)}…</code> — حُفظت{" "}
          {formatDate(existing.createdAt)}
        </p>
        <p className="mt-2 text-sm font-bold">
          لتغيير بيانات الدفع يجب نشر إصدار عرض جديد أولًا.
        </p>
      </div>
    );
  }

  return (
    <section className="card mt-4" aria-labelledby="pay-instructions-heading">
      <h2 id="pay-instructions-heading" className="text-xl">بيانات الدفع الخارجي</h2>
      <p className="mt-2 text-sm text-muted">
        تُحفظ هذه البيانات مشفّرة، وتظهر للأعضاء المختارين فقط بعد تسجيل الطلب.
        أي تغيير فيها يتطلب نشر إصدار عرض جديد.
      </p>
      <form
        data-testid="payment-instructions-form"
        className="mt-4 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            "save-instructions",
            () =>
              apiFetch(`/api/v1/groups/${groupId}/payment-instructions`, {
                method: "PUT",
                body: {
                  expectedRevision: groupRevision,
                  method,
                  recipient: recipient.trim(),
                  instructions: instructions.trim(),
                },
              }),
            "تم حفظ بيانات الدفع مشفّرة.",
          );
        }}
      >
        <div>
          <label htmlFor="pay-method" className="text-sm font-bold">طريقة الدفع</label>
          <select
            id="pay-method"
            className="input mt-1 w-full"
            value={method}
            onChange={(e) => setMethod(e.target.value)}
            disabled={busy !== null}
          >
            <option value="BANK_TRANSFER">تحويل بنكي</option>
            <option value="WALLET_TRANSFER">تحويل محفظة إلكترونية</option>
            <option value="CASH_HANDOVER">تسليم نقدي يدًا بيد</option>
          </select>
        </div>
        <div>
          <label htmlFor="pay-recipient" className="text-sm font-bold">المستلم (حتى 200 حرف)</label>
          <input
            id="pay-recipient"
            className="input mt-1 w-full"
            value={recipient}
            maxLength={200}
            onChange={(e) => setRecipient(e.target.value)}
            disabled={busy !== null}
            placeholder="مثال: اسم صاحب الحساب البنكي"
          />
        </div>
        <div>
          <label htmlFor="pay-instructions" className="text-sm font-bold">تعليمات التحويل (حتى 1000 حرف)</label>
          <textarea
            id="pay-instructions"
            className="input mt-1 w-full"
            rows={4}
            value={instructions}
            maxLength={1000}
            onChange={(e) => setInstructions(e.target.value)}
            disabled={busy !== null}
            placeholder="مثال: رقم الحساب / المحفظة، واكتب اسمك في ملاحظة التحويل"
          />
        </div>
        <button
          type="submit"
          className="btn-primary min-h-[44px] w-full"
          disabled={busy !== null || recipient.trim().length === 0 || instructions.trim().length === 0}
        >
          {busy === "save-instructions" ? "جارٍ الحفظ…" : "حفظ بيانات الدفع مشفّرة"}
        </button>
        {error ? <p className="text-sm font-bold text-danger" role="alert">{error}</p> : null}
        {done ? <p className="text-sm font-bold text-success" role="status">{done}</p> : null}
      </form>
    </section>
  );
}

export function PaymentInstructionsView({
  instructions,
}: {
  instructions: PaymentInstructions;
}) {
  return (
    <section className="card mt-4" aria-labelledby="pay-view-heading" data-testid="payment-instructions-view">
      <h2 id="pay-view-heading" className="text-xl">بيانات الدفع للمنظم</h2>
      <div className="mt-2 rounded border-s-4 border-warning bg-warning-soft p-3" role="note">
        <p className="text-sm font-bold">{instructions.disclosure}</p>
      </div>
      <dl className="mt-3 space-y-2 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted">الطريقة</dt>
          <dd className="font-bold">{paymentMethodLabel(instructions.method)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">المستلم</dt>
          <dd className="font-bold" dir="auto">{instructions.recipient}</dd>
        </div>
      </dl>
      <p className="mt-3 whitespace-pre-wrap text-sm" dir="auto">{instructions.instructions}</p>
    </section>
  );
}

export function PaymentReportForm({
  participationId,
  totalMinor,
}: {
  participationId: string;
  totalMinor: string | null;
}) {
  const { busy, error, done, run } = useAction();
  const [pounds, setPounds] = useState("");
  const [kind, setKind] = useState("PAYMENT_REPORTED");
  const [referenceNote, setReferenceNote] = useState("");

  return (
    <section className="card mt-4" aria-labelledby="pay-report-heading">
      <h2 id="pay-report-heading" className="text-xl">الإبلاغ عن دفع خارجي</h2>
      <p className="mt-2 text-sm text-muted">
        أبلغ عن المبلغ الذي حوّلته فعلًا. هذا البلاغ ليس تحققًا بنكيًا، ولن
        يتحقق منه نتفق لدى البنك أو المورد.
        {totalMinor !== null ? ` إجمالي حجزك: ${formatMoneyMinor(totalMinor)}.` : ""}
      </p>
      <form
        data-testid="payment-report-form"
        className="mt-4 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const minor = poundsToMinorLocal(pounds);
          if (minor === null) return;
          void run(
            "report-payment",
            () =>
              apiFetch(`/api/v1/participations/${participationId}/payment-reports`, {
                method: "POST",
                body: {
                  amountMinor: minor,
                  kind,
                  referenceNote: referenceNote.trim() === "" ? undefined : referenceNote.trim(),
                },
              }),
            "تم تسجيل بلاغ الدفع. بانتظار إقرار المنظم.",
          );
        }}
      >
        <div>
          <label htmlFor="pay-amount" className="text-sm font-bold">المبلغ المحوَّل (جنيه)</label>
          <input
            id="pay-amount"
            className="input mt-1 w-full"
            inputMode="decimal"
            value={pounds}
            onChange={(e) => setPounds(e.target.value)}
            disabled={busy !== null}
            placeholder="مثال: 150.00"
          />
        </div>
        <div>
          <label htmlFor="pay-kind" className="text-sm font-bold">نوع البلاغ</label>
          <select
            id="pay-kind"
            className="input mt-1 w-full"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            disabled={busy !== null}
          >
            <option value="PAYMENT_REPORTED">بلاغ دفع</option>
            <option value="REFUND_REPORTED">بلاغ استرداد</option>
          </select>
        </div>
        <div>
          <label htmlFor="pay-ref" className="text-sm font-bold">مرجع اختياري (حتى 200 حرف)</label>
          <input
            id="pay-ref"
            className="input mt-1 w-full"
            value={referenceNote}
            maxLength={200}
            onChange={(e) => setReferenceNote(e.target.value)}
            disabled={busy !== null}
            placeholder="مثال: رقم العملية أو ملاحظة"
          />
        </div>
        <button
          type="submit"
          className="btn-primary min-h-[44px] w-full"
          disabled={busy !== null || poundsToMinorLocal(pounds) === null}
        >
          {busy === "report-payment" ? "جارٍ الإرسال…" : "إرسال بلاغ الدفع"}
        </button>
        {error ? <p className="text-sm font-bold text-danger" role="alert">{error}</p> : null}
        {done ? <p className="text-sm font-bold text-success" role="status">{done}</p> : null}
      </form>
    </section>
  );
}

/** Pounds typed by the user (up to 2 decimals) -> minor-unit string. */
function poundsToMinorLocal(pounds: string): string | null {
  const trimmed = pounds.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  try {
    const minor = BigInt(whole) * 100n + BigInt((frac + "00").slice(0, 2) || "0");
    return minor > 0n ? minor.toString() : null;
  } catch {
    return null;
  }
}

export function PaymentReportList({
  reports,
  isOrganizer,
}: {
  reports: PaymentReport[];
  isOrganizer: boolean;
}) {
  if (reports.length === 0) {
    return (
      <p className="mt-2 text-sm text-muted">لا توجد بلاغات دفع بعد.</p>
    );
  }
  return (
    <ul className="mt-4 space-y-3">
      {reports.map((r) => (
        <li key={r.id} className="card" data-testid={`payment-report-${r.id}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-bold">
              {paymentReportKindLabel(r.kind)} — {formatMoneyMinor(r.amountMinor)}
            </p>
            <span className="chip bg-primary-soft text-primary">{paymentReportStateLabel(r.state)}</span>
          </div>
          {r.referenceNote ? (
            <p className="mt-1 text-sm text-muted" dir="auto">المرجع: {r.referenceNote}</p>
          ) : null}
          <p className="mt-1 text-sm text-muted">أُبلغ {formatDate(r.reportedAt)}</p>
          <p className="mt-1 text-sm font-bold">{r.notVerificationNote}</p>
          {isOrganizer && r.state === "REPORTED" ? (
            <PaymentReportOrganizerActions report={r} />
          ) : null}
          {!isOrganizer && r.state === "REPORTED" ? (
            <PaymentReportDisputeForm report={r} />
          ) : null}
          {isOrganizer && r.state === "DISPUTED" ? (
            <PaymentReportResolveForm report={r} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function PaymentReportOrganizerActions({ report }: { report: PaymentReport }) {
  const { busy, error, run } = useAction();
  return (
    <div className="mt-3">
      <button
        type="button"
        className="btn-primary min-h-[44px] px-4 py-2 text-sm"
        data-testid={`acknowledge-report-${report.id}`}
        disabled={busy !== null}
        onClick={() =>
          run(`ack-${report.id}`, () =>
            apiFetch(`/api/v1/payment-reports/${report.id}/acknowledge`, {
              method: "POST",
              body: {},
            }),
          )
        }
      >
        {busy === `ack-${report.id}` ? "جارٍ…" : "إقرار برؤية البلاغ"}
      </button>
      <p className="mt-2 text-sm text-muted">
        الإقرار يعني فقط أنك رأيت البلاغ — وليس تأكيدًا أن المال وصل أو تحققًا من البنك.
      </p>
      {error ? <p className="mt-1 text-sm font-bold text-danger" role="alert">{error}</p> : null}
    </div>
  );
}

function PaymentReportDisputeForm({ report }: { report: PaymentReport }) {
  const { busy, error, run } = useAction();
  const [reasonCode, setReasonCode] = useState("");
  return (
    <form
      className="mt-3 space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void run(`dispute-${report.id}`, () =>
          apiFetch(`/api/v1/payment-reports/${report.id}/dispute`, {
            method: "POST",
            body: { reasonCode: reasonCode.trim() },
          }),
        );
      }}
    >
      <label htmlFor={`dispute-${report.id}`} className="text-sm font-bold">الاعتراض على هذا البلاغ</label>
      <input
        id={`dispute-${report.id}`}
        className="input w-full"
        value={reasonCode}
        maxLength={200}
        onChange={(e) => setReasonCode(e.target.value)}
        disabled={busy !== null}
        placeholder="مثال: لم يصل المبلغ إلى المنظم"
      />
      <button
        type="submit"
        className="btn-secondary min-h-[44px] px-4 py-2 text-sm"
        data-testid={`dispute-report-${report.id}`}
        disabled={busy !== null || reasonCode.trim().length === 0}
      >
        {busy === `dispute-${report.id}` ? "جارٍ…" : "إرسال الاعتراض"}
      </button>
      {error ? <p className="text-sm font-bold text-danger" role="alert">{error}</p> : null}
    </form>
  );
}

function PaymentReportResolveForm({ report }: { report: PaymentReport }) {
  const { busy, error, run } = useAction();
  const [outcome, setOutcome] = useState("ACKNOWLEDGED");
  const [reason, setReason] = useState("");
  return (
    <form
      className="mt-3 space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void run(`resolve-${report.id}`, () =>
          apiFetch(`/api/v1/payment-reports/${report.id}/resolve`, {
            method: "POST",
            body: { outcome, reason: reason.trim() },
          }),
        );
      }}
    >
      <p className="text-sm font-bold">حل النزاع — لا يحرّك هذا أي أموال.</p>
      <label htmlFor={`resolve-outcome-${report.id}`} className="text-sm font-bold">القرار</label>
      <select
        id={`resolve-outcome-${report.id}`}
        className="input w-full"
        value={outcome}
        onChange={(e) => setOutcome(e.target.value)}
        disabled={busy !== null}
      >
        <option value="ACKNOWLEDGED">إقرار بالبلاغ</option>
        <option value="VOIDED">إلغاء البلاغ</option>
      </select>
      <label htmlFor={`resolve-reason-${report.id}`} className="text-sm font-bold">السبب</label>
      <input
        id={`resolve-reason-${report.id}`}
        className="input w-full"
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
        disabled={busy !== null}
        placeholder="اكتب سبب القرار"
      />
      <button
        type="submit"
        className="btn-primary min-h-[44px] px-4 py-2 text-sm"
        data-testid={`resolve-report-${report.id}`}
        disabled={busy !== null || reason.trim().length === 0}
      >
        {busy === `resolve-${report.id}` ? "جارٍ…" : "تأكيد القرار"}
      </button>
      {error ? <p className="text-sm font-bold text-danger" role="alert">{error}</p> : null}
    </form>
  );
}
