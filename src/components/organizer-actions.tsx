/**
 * OrganizerActions — client-side actions on the organizer dashboard:
 * approve / reject participations, promote from waitlist, publish a new
 * offer version, create invitations (token shown ONCE), cancel the group.
 * Every mutation sends an Idempotency-Key; errors are shown inline and
 * never silently swallowed. After a successful action the page reloads
 * so the server-rendered roster reflects the new state.
 */
"use client";

import { useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import OfferFields, { emptyOffer, type OfferFormValue } from "./offer-fields";
import { poundsToMinor } from "./format";
import type { z } from "zod";
import { invitationCreatedDtoSchema, rosterItemSchema } from "@/shared/contracts";

type RosterItem = z.infer<typeof rosterItemSchema>;
type InvitationCreated = z.infer<typeof invitationCreatedDtoSchema>;

function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run(id: string, fn: () => Promise<void>) {
    setError(null);
    setBusy(id);
    try {
      await fn();
      window.location.reload();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر تنفيذ الإجراء. حاول مجددًا.");
    } finally {
      setBusy(null);
    }
  }
  return { busy, error, run, setError };
}

export function ParticipantRowActions({
  participation,
  groupRevision,
}: {
  participation: RosterItem;
  groupRevision: number;
}) {
  const { busy, error, run } = useAction();
  const id = participation.id;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {participation.state === "PENDING_APPROVAL" ? (
        <>
          <button
            type="button"
            className="btn-primary min-h-[44px] px-4 py-2 text-sm"
            disabled={busy !== null}
            onClick={() =>
              run(`approve-${id}`, () =>
                apiFetch(`/api/v1/participations/${id}/approve`, {
                  method: "POST",
                  body: { expectedRevision: groupRevision },
                }),
              )
            }
          >
            {busy === `approve-${id}` ? "جارٍ…" : "موافقة"}
          </button>
          <button
            type="button"
            className="btn-secondary min-h-[44px] px-4 py-2 text-sm"
            disabled={busy !== null}
            onClick={() =>
              run(`reject-${id}`, () =>
                apiFetch(`/api/v1/participations/${id}/reject`, {
                  method: "POST",
                  body: { reasonCode: "OTHER" },
                }),
              )
            }
          >
            {busy === `reject-${id}` ? "جارٍ…" : "رفض"}
          </button>
        </>
      ) : null}
      {participation.state === "WAITLISTED" ? (
        <button
          type="button"
          className="btn-primary min-h-[44px] px-4 py-2 text-sm"
          disabled={busy !== null}
          onClick={() =>
            run(`promote-${id}`, () =>
              apiFetch(`/api/v1/participations/${id}/promote`, {
                method: "POST",
                body: { expectedRevision: groupRevision },
              }),
            )
          }
        >
          {busy === `promote-${id}` ? "جارٍ…" : "ترقية من الانتظار"}
        </button>
      ) : null}
      {error ? (
        <p className="w-full text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function NewOfferForm({
  groupId,
  groupRevision,
  requireAcceptanceSource,
}: {
  groupId: string;
  groupRevision: number;
  requireAcceptanceSource: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [offer, setOffer] = useState<OfferFormValue>(emptyOffer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (offer.title.trim() === "") return setError("اسم المنتج / العرض مطلوب.");
    if (offer.pricingKind === "FINAL" && poundsToMinor(offer.unitPricePounds) === null)
      return setError("أدخل سعر الوحدة الجماعي.");
    if (requireAcceptanceSource && offer.supplierAcceptanceSource.trim() === "")
      return setError("المجموعات العامة تحتاج مصدر موافقة المورد.");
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
    if (offer.supplierReferenceUrl.trim() !== "") payload.supplierReferenceUrl = offer.supplierReferenceUrl.trim();
    if (offer.supplierAcceptanceSource.trim() !== "") payload.supplierAcceptanceSource = offer.supplierAcceptanceSource.trim();
    if (offer.deliveryTerms.trim() !== "") payload.deliveryTerms = offer.deliveryTerms.trim();
    if (offer.cancellationTerms.trim() !== "") payload.cancellationTerms = offer.cancellationTerms.trim();
    setBusy(true);
    try {
      await apiFetch(`/api/v1/groups/${groupId}/offers`, {
        method: "POST",
        body: { expectedRevision: groupRevision, offer: payload },
      });
      window.location.reload();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر نشر العرض الجديد.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="btn-secondary w-full" onClick={() => setOpen(true)}>
        نشر عرض جديد
      </button>
    );
  }
  return (
    <form onSubmit={submit} className="card" aria-label="نشر عرض جديد">
      <h3 className="text-lg">عرض جديد</h3>
      <p className="mt-1 text-sm text-muted">
        نشر عرض جديد يُبطل قبولات العرض السابق — على المشاركين قبول العرض الجديد صراحةً.
      </p>
      <div className="mt-4">
        <OfferFields value={offer} onChange={setOffer} idPrefix="new-offer" />
      </div>
      {error ? (
        <p className="mt-3 text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex gap-2">
        <button type="submit" className="btn-primary flex-1" disabled={busy}>
          {busy ? "جارٍ النشر…" : "نشر العرض الجديد"}
        </button>
        <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>
          إلغاء
        </button>
      </div>
    </form>
  );
}

export function InvitationCreator({ groupId }: { groupId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<InvitationCreated | null>(null);
  const [copied, setCopied] = useState(false);

  async function create() {
    setError(null);
    setBusy(true);
    try {
      const data = await apiFetch<InvitationCreated>(`/api/v1/groups/${groupId}/invitations`, {
        method: "POST",
        body: {},
      });
      setCreated(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر إنشاء الدعوة.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!created) return;
    const url = `${window.location.origin}/invite/${created.token}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      /* clipboard unavailable — the token stays visible below */
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 3000);
  }

  if (created) {
    const url = typeof window === "undefined" ? `/invite/${created.token}` : `${window.location.origin}/invite/${created.token}`;
    return (
      <div className="card border-s-4 border-warning bg-warning-soft" role="status">
        <p className="font-bold">تم إنشاء الدعوة — الرابط يظهر مرة واحدة فقط.</p>
        <p className="mt-1 text-sm">
          انسخ الرابط الآن وأرسله للمدعو. لن تتمكن من رؤية الرمز مرة أخرى بعد مغادرة هذه الصفحة.
        </p>
        <p className="mt-2 text-sm break-all" dir="ltr">
          {url}
        </p>
        <button type="button" className="btn-primary mt-3" onClick={copy}>
          {copied ? "تم النسخ ✓" : "نسخ رابط الدعوة"}
        </button>
        <button
          type="button"
          className="btn-secondary mt-2 w-full"
          onClick={() => setCreated(null)}
        >
          إنشاء دعوة أخرى
        </button>
      </div>
    );
  }

  return (
    <div>
      <button type="button" className="btn-secondary w-full" onClick={create} disabled={busy}>
        {busy ? "جارٍ الإنشاء…" : "إنشاء دعوة جديدة"}
      </button>
      {error ? (
        <p className="mt-2 text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function CancelGroupForm({ groupId, groupRevision }: { groupId: string; groupRevision: number }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (reason.trim().length < 1) return setError("اكتب سبب الإلغاء.");
    setBusy(true);
    try {
      await apiFetch(`/api/v1/groups/${groupId}/cancel`, {
        method: "POST",
        body: { expectedRevision: groupRevision, reason: reason.trim() },
      });
      window.location.reload();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر إلغاء المجموعة.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="min-h-[48px] w-full rounded-md border border-danger bg-white px-5 font-bold text-danger"
        onClick={() => setOpen(true)}
      >
        إلغاء المجموعة
      </button>
    );
  }
  return (
    <form onSubmit={submit} className="card" aria-label="إلغاء المجموعة">
      <h3 className="text-lg">إلغاء المجموعة</h3>
      <p className="mt-1 text-sm text-muted">الإلغاء يغلق الجولة ويلغي الحجوزات. لا يمكن التراجع عنه.</p>
      <div className="mt-3">
        <label className="label" htmlFor="cancel-reason">
          سبب الإلغاء *
        </label>
        <textarea
          id="cancel-reason"
          className="input min-h-[72px]"
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required
        />
      </div>
      {error ? (
        <p className="mt-3 text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex gap-2">
        <button
          type="submit"
          className="min-h-[48px] flex-1 rounded-md bg-danger px-5 font-bold text-white"
          disabled={busy}
        >
          {busy ? "جارٍ…" : "تأكيد الإلغاء"}
        </button>
        <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>
          تراجع
        </button>
      </div>
    </form>
  );
}
