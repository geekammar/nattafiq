/**
 * InviteRedeem — redeem a private invitation token. The page itself is
 * neutral (reveals nothing about the group before approval); redeeming
 * creates a PENDING_APPROVAL participation — no access before the
 * organizer approves.
 */
"use client";

import Link from "next/link";
import { useState } from "react";
import { ApiClientError, apiFetch } from "./api";

export default function InviteRedeem({ token }: { token: string }) {
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/api/v1/invitations/redeem", {
        method: "POST",
        body: { token, quantity },
      });
      setDone(true);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.code === "NOT_FOUND"
            ? "الدعوة غير صالحة أو منتهية."
            : err.message
          : "تعذّر استخدام الدعوة. حاول مجددًا.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="card border-s-4 border-warning bg-warning-soft" role="status">
        <p className="font-bold">طلبك قيد المراجعة.</p>
        <p className="mt-2 text-sm">
          أُرسل طلب انضمامك إلى منظم المجموعة. لن ترى تفاصيل المجموعة أو العرض قبل موافقته. يمكنك
          متابعة حالة طلبك من صفحة حجوزاتي.
        </p>
        <Link href="/my-reservations" className="btn-secondary mt-4 w-full">
          عرض حجوزاتي
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="card" aria-label="استخدام دعوة خاصة">
      <h1 className="text-2xl">دعوة خاصة</h1>
      <p className="mt-2 text-sm text-muted">
        هذه دعوة لمجموعة خاصة. لن تظهر أي تفاصيل عن المجموعة قبل موافقة المنظم على طلبك.
      </p>
      <div className="mt-4">
        <label className="label" htmlFor="invite-quantity">
          الكمية المطلوبة (وحدة)
        </label>
        <input
          id="invite-quantity"
          className="input"
          type="number"
          min={1}
          max={1000}
          value={quantity}
          onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
          required
        />
      </div>
      {error ? (
        <p className="mt-3 text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" className="btn-primary mt-4 w-full" disabled={busy}>
        {busy ? "جارٍ الإرسال…" : "إرسال طلب الانضمام"}
      </button>
    </form>
  );
}
