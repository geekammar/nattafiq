/**
 * ReportForm — anonymous-or-signed-in abuse report for a group.
 * Suspended groups stay reportable via this neutral entry. The report
 * never exposes the reporter to the group owner (server-side rule).
 */
"use client";

import { useState } from "react";
import { ApiClientError, apiFetch } from "./api";

const REASONS = [
  { value: "UNALLOWED_PAYMENT_REQUEST", label: "طلب دفع مسبق غير مسموح" },
  { value: "FAKE_OFFER", label: "عرض غير حقيقي" },
  { value: "TERMS_CHANGED", label: "تغيّرت الشروط بعد الانضمام" },
  { value: "NOT_DELIVERED", label: "لم يتم التسليم" },
  { value: "PROHIBITED_CONTENT", label: "محتوى محظور" },
  { value: "SPAM", label: "إزعاج / سبام" },
  { value: "OTHER", label: "أخرى" },
] as const;

export default function ReportForm({ groupId }: { groupId: string }) {
  const [open, setOpen] = useState(false);
  const [reasonCode, setReasonCode] = useState<string>("FAKE_OFFER");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  // One idempotency key per form (not per call): a double-click or a
  // retry of the same submission replays the first report instead of
  // creating a second one. The server ALSO dedupes authenticated
  // repeats (same reporter + group + reason + details within 24h),
  // so a duplicate cannot slip through even with a fresh key.
  const [reportKey] = useState(() => crypto.randomUUID());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await apiFetch(`/api/v1/groups/${groupId}/reports`, {
        method: "POST",
        body: { reasonCode, details: details.trim() === "" ? undefined : details.trim() },
        idempotencyKey: reportKey,
      });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر إرسال البلاغ. حاول مجددًا.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <p className="card text-sm font-bold text-success" role="status">
        تم استلام بلاغك — تُراجَع البلاغات يدويًا.
      </p>
    );
  }

  if (!open) {
    return (
      <button type="button" className="btn-secondary w-full" onClick={() => setOpen(true)}>
        الإبلاغ عن هذه المجموعة
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="card" aria-label="الإبلاغ عن مجموعة">
      <h2 className="text-lg">الإبلاغ عن مجموعة</h2>
      <p className="mt-1 text-sm text-muted">بلاغك سري — لا يظهر اسمك للمنظم.</p>
      <div className="mt-4">
        <label className="label" htmlFor="report-reason">
          سبب البلاغ
        </label>
        <select
          id="report-reason"
          className="input"
          value={reasonCode}
          onChange={(e) => setReasonCode(e.target.value)}
        >
          {REASONS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-4">
        <label className="label" htmlFor="report-details">
          تفاصيل (اختياري)
        </label>
        <textarea
          id="report-details"
          className="input min-h-[88px]"
          maxLength={1000}
          value={details}
          onChange={(e) => setDetails(e.target.value)}
        />
      </div>
      {error ? (
        <p className="mt-3 text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex gap-2">
        <button type="submit" className="btn-primary flex-1" disabled={busy}>
          {busy ? "جارٍ الإرسال…" : "إرسال البلاغ"}
        </button>
        <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>
          إلغاء
        </button>
      </div>
    </form>
  );
}
