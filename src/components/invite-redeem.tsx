/**
 * InviteRedeem — redeem a private invitation token. The page itself is
 * neutral (reveals nothing about the group before approval); redeeming
 * creates a PENDING_APPROVAL participation — no access before the
 * organizer approves.
 *
 * Error wording: the redeem API deliberately collapses invalid /
 * expired / revoked into one neutral NOT_FOUND (the server must not
 * leak whether a token ever existed), so the UI cannot — and must not
 * — distinguish those three cases. It CAN distinguish a malformed
 * token: a token that fails the redeem schema (anything but exactly
 * 43 base64url chars, e.g. a link copied incompletely) comes back as
 * VALIDATION, and gets its own message telling the user to copy the
 * full link.
 */
"use client";

import Link from "next/link";
import { useState } from "react";
import { ApiClientError, apiFetch } from "./api";

/** Arabic, user-facing message for a redeem failure — never surfaces
 *  the server's English message or any group data. */
function redeemErrorMessage(err: unknown): string {
  if (err instanceof ApiClientError) {
    switch (err.code) {
      case "NOT_FOUND":
        // Invalid, expired, or revoked — deliberately one message.
        return "الدعوة غير صالحة أو منتهية.";
      case "VALIDATION":
        return MALFORMED_TOKEN_MESSAGE;
      case "RATE_LIMITED":
        return "محاولات كثيرة في وقت قصير — انتظر قليلًا ثم حاول مجددًا.";
      default:
        return "تعذّر استخدام الدعوة. حاول مجددًا.";
    }
  }
  return "تعذّر استخدام الدعوة. حاول مجددًا.";
}

/** The server's redeem schema requires exactly 43 base64url chars
 *  (src/shared/contracts.ts). A token that fails that shape can be
 *  recognised without any server call — and without leaking whether
 *  any token ever existed — so a truncated/copied-incompletely link
 *  says so the moment the page loads (B02f round 3: live acceptance
 *  loaded /invite/abc123 without submitting and saw neither
 *  message, which read as a regression; the message only ever came
 *  from the submit error state). The submit path keeps returning
 *  the same message, so both checks agree. */
const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const MALFORMED_TOKEN_MESSAGE =
  "رابط الدعوة غير مكتمل أو غير صحيح. تأكد من نسخ الرابط كاملًا من رسالة الدعوة، ثم حاول مجددًا.";

export default function InviteRedeem({ token }: { token: string }) {
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const tokenMalformed = !INVITE_TOKEN_RE.test(token);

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
      setError(redeemErrorMessage(err));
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
      {tokenMalformed ? (
        <p className="mt-3 text-sm font-bold text-danger" role="alert">
          {MALFORMED_TOKEN_MESSAGE}
        </p>
      ) : error ? (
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
