/**
 * OrganizerActions — client-side actions on the organizer dashboard:
 * approve / reject participations, promote from waitlist, publish a new
 * offer version, create invitations (token shown ONCE), cancel the group.
 * Every mutation sends an Idempotency-Key; errors are shown inline and
 * never silently swallowed. After a successful action the dashboard's
 * server-rendered state (roster, exception summary, progress, current
 * offer, lifecycle) is refreshed via router.refresh(), so it reflects
 * the new state without a manual reload — and without a full page
 * reload, so open form input elsewhere on the page is preserved.
 */
"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiClientError, apiFetch } from "./api";
import OfferFields, { emptyOffer, type OfferFormValue } from "./offer-fields";
import { poundsToMinor } from "./format";
import type { z } from "zod";
import {
  invitationCreatedDtoSchema,
  invitationListItemDtoSchema,
  rosterItemSchema,
} from "@/shared/contracts";

type InvitationListItem = z.infer<typeof invitationListItemDtoSchema>;

/** Status is derived client-side from revoked_at/expires_at — the list
 *  endpoint returns metadata only (no status field in the contract). */
function invitationStatus(inv: InvitationListItem): "ACTIVE" | "REVOKED" | "EXPIRED" {
  if (inv.revokedAt) return "REVOKED";
  if (new Date(inv.expiresAt).getTime() <= Date.now()) return "EXPIRED";
  return "ACTIVE";
}

type RosterItem = z.infer<typeof rosterItemSchema>;
type InvitationCreated = z.infer<typeof invitationCreatedDtoSchema>;

function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  async function run(id: string, fn: () => Promise<void>) {
    setError(null);
    setBusy(id);
    try {
      await fn();
      // Re-fetch the server-rendered roster/summary from the server;
      // the server value always wins. No full reload, so any other
      // open form on the dashboard keeps its input.
      router.refresh();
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
  const router = useRouter();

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
      // The submitted offer is saved, so the form closes and resets;
      // the dashboard re-fetches from the server and shows the new
      // offer version (title + version number) without a reload.
      setOpen(false);
      setOffer(emptyOffer);
      router.refresh();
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

/**
 * Copy text to the clipboard. Prefers the async Clipboard API; falls
 * back to a temporary textarea + execCommand for contexts where the
 * API is unavailable (insecure context, denied permission, older
 * browser). Returns true only when the copy actually succeeded — the
 * caller must not claim success otherwise.
 */
async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy fallback below.
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function InvitationCreator({ groupId }: { groupId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<InvitationCreated | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revoked, setRevoked] = useState(false);

  async function create() {
    setError(null);
    setBusy(true);
    try {
      const data = await apiFetch<InvitationCreated>(`/api/v1/groups/${groupId}/invitations`, {
        method: "POST",
        body: {},
      });
      setCreated(data);
      setRevoked(false);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر إنشاء الدعوة.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!created) return;
    // The EXACT complete invitation URL — absolute, never the token
    // alone and never a truncated/relative link.
    const url = `${window.location.origin}/invite/${created.token}`;
    setCopyError(null);
    const ok = await copyTextToClipboard(url);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 3000);
    } else {
      setCopied(false);
      setCopyError("تعذّر النسخ التلقائي. انسخ الرابط يدويًا من النص أعلاه — حدّد الرابط كاملًا ثم انسخه.");
    }
  }

  async function revoke() {
    if (!created) return;
    setError(null);
    setRevoking(true);
    try {
      await apiFetch<void>(`/api/v1/invitations/${created.id}/revoke`, { method: "POST", body: {} });
      setRevoked(true);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر إلغاء الدعوة.");
    } finally {
      setRevoking(false);
    }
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
        <button type="button" className="btn-primary mt-3" onClick={copy} disabled={revoked}>
          {copied ? "تم نسخ رابط الدعوة" : "نسخ رابط الدعوة"}
        </button>
        {copyError ? (
          <p className="mt-2 text-sm font-bold text-danger" role="alert">
            {copyError}
          </p>
        ) : null}
        {revoked ? (
          <p className="mt-2 text-sm font-bold" role="status">
            تم إلغاء الدعوة — الرابط لم يعد صالحًا.
          </p>
        ) : (
          <button
            type="button"
            className="btn-secondary mt-2 w-full"
            onClick={revoke}
            disabled={revoking}
          >
            {revoking ? "جارٍ الإلغاء…" : "إلغاء هذه الدعوة"}
          </button>
        )}
        {error ? (
          <p className="mt-2 text-sm font-bold text-danger" role="alert">
            {error}
          </p>
        ) : null}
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

export function InvitationList({ groupId }: { groupId: string }) {
  const [items, setItems] = useState<InvitationListItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const router = useRouter();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/groups/${groupId}/invitations`, {
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data: InvitationListItem[] };
      setItems(json.data);
    } catch {
      setError("تعذّر تحميل الدعوات.");
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    load();
  }, [load]);

  async function revoke(id: string) {
    setError(null);
    setRevokingId(id);
    try {
      await apiFetch<void>(`/api/v1/invitations/${id}/revoke`, { method: "POST", body: {} });
      await load();
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر إلغاء الدعوة.");
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <section className="card mt-4" aria-label="الدعوات الحالية">
      <h3 className="text-lg">الدعوات الحالية</h3>
      <p className="mt-1 text-sm text-muted">
        الدعوات تظهر هنا ببياناتها فقط — الرابط يظهر مرة واحدة عند الإنشاء ولا يمكن استرجاعه.
      </p>
      {loading ? (
        <p className="mt-3 text-sm text-muted">جارٍ التحميل…</p>
      ) : error ? (
        <p className="mt-3 text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : items === null || items.length === 0 ? (
        <p className="mt-3 text-sm text-muted">لا توجد دعوات بعد.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {items.map((inv) => {
            const status = invitationStatus(inv);
            return (
            <li key={inv.id} data-testid="invitation-item" className="border-t pt-3 text-sm">
              <p>
                <span className="font-bold">الحالة: </span>
                {status === "ACTIVE" ? "نشطة" : status === "REVOKED" ? "ملغاة" : "منتهية"}
              </p>
              <p className="mt-1 text-muted">
                أُنشئت: {new Date(inv.createdAt).toLocaleString("ar-EG")} — تنتهي:{" "}
                {new Date(inv.expiresAt).toLocaleString("ar-EG")}
                {inv.revokedAt ? ` — أُلغيت: ${new Date(inv.revokedAt).toLocaleString("ar-EG")}` : ""}
              </p>
              {status === "ACTIVE" ? (
                <button
                  type="button"
                  className="btn-secondary mt-2 px-4 py-2 text-sm"
                  disabled={revokingId !== null}
                  onClick={() => revoke(inv.id)}
                >
                  {revokingId === inv.id ? "جارٍ الإلغاء…" : "إلغاء الدعوة"}
                </button>
              ) : null}
            </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function CancelGroupForm({ groupId, groupRevision }: { groupId: string; groupRevision: number }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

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
      // The server page stops rendering this form once the group is
      // cancelled; refresh so the lifecycle chip shows "ملغاة" and
      // the cancel action disappears without a reload.
      router.refresh();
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

/* ------------------------------------------------- B02 confirmation (workstream A) */

import {
  confirmationStatusDtoSchema,
  executionOrderDtoSchema,
} from "@/shared/contracts";
import { formatDate, formatMoneyMinor } from "./format";

type ConfirmationStatus = z.infer<typeof confirmationStatusDtoSchema>;
type ExecutionOrder = z.infer<typeof executionOrderDtoSchema>;

/** Local datetime-local value (YYYY-MM-DDTHH:mm) for a future default. */
function defaultDeadlineLocal(hoursAhead = 48): string {
  const d = new Date(Date.now() + hoursAhead * 60 * 60 * 1000);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

/**
 * ConfirmationSection — organizer confirmation controls on the
 * dashboard: open a round (COLLECTING), execute / reopen (CONFIRMING),
 * and the recorded order (ORDERED). Confirmed and reserved units are
 * always shown separately. Every mutation sends an Idempotency-Key
 * and refreshes via router.refresh() — no page reload.
 */
export function ConfirmationSection({
  groupId,
  groupRevision,
  lifecycle,
  currentOfferVersionId,
  canOpenRound,
  openBlockedReason,
  status,
  order,
}: {
  groupId: string;
  groupRevision: number;
  lifecycle: string;
  currentOfferVersionId: string | null;
  canOpenRound: boolean;
  openBlockedReason: string | null;
  status: ConfirmationStatus | null;
  order: ExecutionOrder | null;
}) {
  const router = useRouter();
  const [deadline, setDeadline] = useState(defaultDeadlineLocal());
  const [reference, setReference] = useState("");
  const [reopenDeadline, setReopenDeadline] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(id: string, fn: () => Promise<void>, okMessage: string) {
    setError(null);
    setNotice(null);
    setBusy(id);
    try {
      await fn();
      setNotice(okMessage);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "تعذّر تنفيذ الإجراء. حاول مجددًا.");
    } finally {
      setBusy(null);
    }
  }

  const round = status?.round ?? null;
  const confirmedUnits = status?.confirmedUnits ?? 0;
  const reservedUnits = status?.reservedUnits ?? 0;
  const minUnits = status?.minUnits ?? 0;
  const canExecute = lifecycle === "CONFIRMING" && round !== null && confirmedUnits >= minUnits && minUnits > 0;

  return (
    <section className="card" aria-labelledby="confirmation-heading" data-round-id={round?.id ?? undefined}>
      <h2 id="confirmation-heading" className="text-xl">التأكيد والتنفيذ</h2>

      {lifecycle === "COLLECTING" ? (
        <div className="mt-3">
          <p className="text-sm">
            محجوز: <strong>{reservedUnits} وحدة</strong> — الحد الأدنى: <strong>{minUnits} وحدة</strong>
          </p>
          <p className="mt-1 text-sm text-muted">
            فتح جولة التأكيد يثبّت العرض الحالي وشروطه كما هي، وينقل المجموعة إلى «بانتظار التأكيد».
            لا يمكن فتح الجولة قبل بلوغ الحد الأدنى وبعرض نهائي.
          </p>
          {canOpenRound && currentOfferVersionId ? (
            <form
              className="mt-3"
              aria-label="فتح جولة التأكيد"
              onSubmit={(e) => {
                e.preventDefault();
                if (!deadline) return setError("حدّد موعد انتهاء جولة التأكيد.");
                void run(
                  "open",
                  () =>
                    apiFetch(`/api/v1/groups/${groupId}/confirmation-rounds`, {
                      method: "POST",
                      body: {
                        expectedRevision: groupRevision,
                        offerVersionId: currentOfferVersionId,
                        deadline: new Date(deadline).toISOString(),
                      },
                    }),
                  "جولة التأكيد مفتوحة — أبلغ المشاركين بتأكيد كمياتهم قبل الموعد.",
                );
              }}
            >
              <label className="label" htmlFor="confirm-deadline">
                موعد انتهاء جولة التأكيد *
              </label>
              <input
                id="confirm-deadline"
                className="input"
                type="datetime-local"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                required
              />
              <button type="submit" className="btn-primary mt-3 w-full" disabled={busy !== null}>
                {busy === "open" ? "جارٍ…" : "فتح جولة التأكيد"}
              </button>
            </form>
          ) : (
            <p className="mt-3 text-sm font-bold text-warning" role="status">
              {openBlockedReason ?? "لا يمكن فتح جولة التأكيد الآن."}
            </p>
          )}
        </div>
      ) : null}

      {lifecycle === "CONFIRMING" && round ? (
        <div className="mt-3">
          <p className="text-sm font-bold" role="status">
            جولة التأكيد مفتوحة — تنتهي {formatDate(round.deadline)}
          </p>
          <p className="mt-2 text-sm">
            مؤكد: <strong>{confirmedUnits} وحدة</strong> ({status?.confirmedParticipants ?? 0} مشارك)
            {" — "}محجوز: <strong>{reservedUnits} وحدة</strong>
            {" — "}الحد الأدنى: <strong>{minUnits} وحدة</strong>
          </p>
          <p className="mt-1 text-sm text-muted">
            التنفيذ يسجّل طلبك الخارجي لدى المورد مرة واحدة فقط — المنصة لا تشتري تلقائيًا.
            المشاركون الذين لم يؤكدوا لا يُشملون في الطلب.
          </p>
          <form
            className="mt-3"
            aria-label="تسجيل الطلب الخارجي"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                "execute",
                () =>
                  apiFetch(`/api/v1/groups/${groupId}/execute`, {
                    method: "POST",
                    body: {
                      expectedRevision: groupRevision,
                      roundId: round.id,
                      offerVersionId: round.offerVersionId,
                      ...(reference.trim() !== "" ? { externalReference: reference.trim() } : {}),
                    },
                  }),
                "تم تسجيل الطلب — المجموعة الآن «تم الطلب».",
              );
            }}
          >
            <label className="label" htmlFor="execute-reference">
              مرجع خارجي لدى المورد (اختياري)
            </label>
            <input
              id="execute-reference"
              className="input"
              type="text"
              maxLength={200}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="مثال: رقم طلب المورد"
            />
            <button type="submit" className="btn-primary mt-3 w-full" disabled={busy !== null || !canExecute}>
              {busy === "execute" ? "جارٍ…" : "تسجيل الطلب"}
            </button>
            {!canExecute ? (
              <p className="mt-2 text-sm text-muted">
                لا يمكن التنفيذ قبل بلوغ الكمية المؤكدة الحد الأدنى ({minUnits} وحدة).
              </p>
            ) : null}
          </form>
          <form
            className="mt-4"
            aria-label="إعادة فتح التجميع"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                "reopen",
                () =>
                  apiFetch(`/api/v1/groups/${groupId}/reopen`, {
                    method: "POST",
                    body: {
                      expectedRevision: groupRevision,
                      ...(reopenDeadline !== ""
                        ? { collectionDeadline: new Date(reopenDeadline).toISOString() }
                        : {}),
                    },
                  }),
                "تمت إعادة فتح التجميع — عادت التأكيدات إلى حجوزات.",
              );
            }}
          >
            <label className="label" htmlFor="reopen-deadline">
              موعد جديد لانتهاء التجميع (اختياري)
            </label>
            <input
              id="reopen-deadline"
              className="input"
              type="datetime-local"
              value={reopenDeadline}
              onChange={(e) => setReopenDeadline(e.target.value)}
            />
            <button type="submit" className="btn-secondary mt-3 w-full" disabled={busy !== null}>
              {busy === "reopen" ? "جارٍ…" : "إعادة فتح التجميع"}
            </button>
          </form>
        </div>
      ) : null}

      {lifecycle === "ORDERED" && order ? (
        <div className="mt-3">
          <p className="text-sm font-bold" role="status">
            تم تسجيل الطلب الخارجي في {formatDate(order.executedAt)}
          </p>
          <dl className="mt-2 space-y-1 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted">الكمية المطلوبة</dt>
              <dd className="font-bold">{order.quantityTotal} وحدة</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">الإجمالي</dt>
              <dd className="font-bold">{formatMoneyMinor(order.totalMinor)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">المشاركون في الطلب</dt>
              <dd className="font-bold">{order.itemCount}</dd>
            </div>
            {order.externalReference ? (
              <div className="flex justify-between gap-4">
                <dt className="text-muted">المرجع الخارجي</dt>
                <dd className="font-bold">{order.externalReference}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}

      {lifecycle !== "COLLECTING" && lifecycle !== "CONFIRMING" && lifecycle !== "ORDERED" ? (
        <p className="mt-3 text-sm text-muted">لا توجد إجراءات تأكيد في هذه الحالة.</p>
      ) : null}

      {notice ? (
        <p className="mt-3 text-sm font-bold text-success" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="mt-3 text-sm font-bold text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
