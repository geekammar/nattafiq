/**
 * Review form for one abuse report (client component).
 * Posts to POST /api/v1/admin/reports/:id/review with a fresh
 * Idempotency-Key per submission; the server re-checks admin access
 * (MFA + step-up) on every call — this form is UI only.
 */
"use client";

import { useState } from "react";

export default function ReviewReportForm({ reportId }: { reportId: string }) {
  const [resolution, setResolution] = useState("RESOLVED");
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch(`/api/v1/admin/reports/${reportId}/review`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({ resolution, reason }),
      });
      if (res.ok) {
        setStatus("تمت مراجعة البلاغ.");
      } else {
        const payload = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setStatus(payload?.error?.message ?? "تعذّرت المراجعة. حاول مجددًا.");
      }
    } catch {
      setStatus("تعذّرت المراجعة. تحقق من الاتصال وحاول مجددًا.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3 border-t border-border pt-3">
      <div>
        <label htmlFor={`resolution-${reportId}`} className="mb-1 block font-bold">
          القرار
        </label>
        <select
          id={`resolution-${reportId}`}
          value={resolution}
          onChange={(e) => setResolution(e.target.value)}
          className="min-h-[44px] w-full rounded-md border border-border bg-white px-3 text-sm"
        >
          <option value="RESOLVED">تمت المعالجة</option>
          <option value="DISMISSED">مرفوض</option>
        </select>
      </div>
      <div>
        <label htmlFor={`reason-${reportId}`} className="mb-1 block font-bold">
          السبب
        </label>
        <input
          id={`reason-${reportId}`}
          type="text"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required
          maxLength={500}
          placeholder="سبب القرار"
          className="min-h-[44px] w-full rounded-md border border-border bg-white px-3 text-sm"
        />
      </div>
      <button type="submit" disabled={busy} className="btn-primary w-full sm:w-auto">
        {busy ? "جارٍ الحفظ…" : "حفظ المراجعة"}
      </button>
      {status ? (
        <p role="status" className="text-sm font-bold">
          {status}
        </p>
      ) : null}
    </form>
  );
}
