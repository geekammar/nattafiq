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
import { notifyGroupChanged } from "./freshness";
import {
  FRESHNESS_CHANNEL,
  FRESHNESS_EVENT,
  matchesSignal,
  type InvalidationSignal,
} from "@/shared/freshness";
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
      // open form on the dashboard keeps its input. Then tell other
      // tabs to revalidate too.
      router.refresh();
      notifyGroupChanged();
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
      notifyGroupChanged();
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

/**
 * InvitationCreator — onChanged is called after a successful create
 * and after a successful revoke of the just-created invitation, so
 * the sibling InvitationList can re-fetch (Defect 3: the list used
 * to stay stale — "لا توجد دعوات بعد" — until a manual reload,
 * because create() only called setCreated()). The parent wires this
 * to the list via InvitationSection below.
 */
export function InvitationCreator({
  groupId,
  slug,
  onChanged,
}: {
  groupId: string;
  /** Public slug, so the cross-tab invalidation signal stays group-scoped. */
  slug?: string;
  onChanged?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<InvitationCreated | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  // Shown INSTEAD of the creation card after the just-created
  // invitation is revoked: the one-time URL is gone with the card,
  // so a revoked link can never be copied or re-read from this
  // screen (a revoked URL is dead — keeping its text on screen
  // invites sharing a link that no longer works).
  const [revokedNotice, setRevokedNotice] = useState(false);

  async function create() {
    setError(null);
    setRevokedNotice(false);
    setBusy(true);
    try {
      const data = await apiFetch<InvitationCreated>(`/api/v1/groups/${groupId}/invitations`, {
        method: "POST",
        body: {},
      });
      setCreated(data);
      // The list is a sibling with no shared state — tell the parent
      // to refresh it now, so the new invitation appears immediately
      // (no manual reload). The one-time URL above is untouched.
      onChanged?.();
      // Cross-tab: another organizer tab showing this group's
      // invitation list must refresh too (integrator wiring, WS2+WS3).
      notifyGroupChanged(slug);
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
      // The one-time URL dies with the card: clear `created` so the
      // revoked link text is no longer on screen at all, and show
      // only the revocation notice (with a way to create another).
      setCreated(null);
      setRevokedNotice(true);
      // The list row for this invitation must flip to REVOKED now —
      // same refresh as after creation.
      onChanged?.();
      // Cross-tab: other tabs showing this group's invitation list
      // must refresh too (integrator wiring, WS2+WS3).
      notifyGroupChanged(slug);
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
        {/* The URL is a REAL link (B02f round 2 — live-acceptance
            defect): the invitation URL used to be plain text, so in a
            browser where paste is blocked the copied link could not
            be transferred to the participant's context at all and
            Journey B was unverifiable. Clicking the link (or the
            explicit "open in new tab" action below) opens
            /invite/[token] with no paste and no visual token reading.
            The copy button stays the primary path — it copies the
            exact URL. The link shows the same one-time URL the
            organizer already sees; nothing new is exposed (organizer
            only, token shown once by design, never logged). */}
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 block break-all text-sm text-primary underline select-all"
          dir="ltr"
        >
          {url}
        </a>
        <a href={url} target="_blank" rel="noopener noreferrer" className="btn-secondary mt-3 w-full">
          فتح رابط الدعوة في تبويب جديد
        </a>
        <button type="button" className="btn-primary mt-3" onClick={copy}>
          {copied ? "تم نسخ رابط الدعوة" : "نسخ رابط الدعوة"}
        </button>
        <p className="mt-2 text-sm text-muted">
          استخدم زر النسخ وأرسل الرابط كما هو — كتابة الرابط يدويًا أو نسخه جزئيًا قد تُسقط حرفًا
          فيُرفض عند الاستخدام.
        </p>
        {copyError ? (
          <p className="mt-2 text-sm font-bold text-danger" role="alert">
            {copyError}
          </p>
        ) : null}
        <button
          type="button"
          className="btn-secondary mt-2 w-full"
          onClick={revoke}
          disabled={revoking}
        >
          {revoking ? "جارٍ الإلغاء…" : "إلغاء هذه الدعوة"}
        </button>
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

  // The just-created invitation was revoked: its URL is gone (the
  // card above unmounted with it) — only this notice remains, so the
  // dead link cannot be copied or shared from here.
  if (revokedNotice) {
    return (
      <div className="card border-s-4 border-warning bg-warning-soft" role="status">
        <p className="text-sm font-bold">تم إلغاء الدعوة — الرابط لم يعد صالحًا.</p>
        {error ? (
          <p className="mt-2 text-sm font-bold text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <button
          type="button"
          className="btn-secondary mt-3 w-full"
          onClick={() => setRevokedNotice(false)}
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

/**
 * InvitationList — metadata only, never raw tokens (the list endpoint
 * returns no token; the full URL is shown once by InvitationCreator).
 *
 * Pagination (B02 closure §6): the server already pages this list
 * (default 20, cursor `page.nextCursor` — see
 * src/shared/pagination.ts), but this component used to render only
 * the first page with no way to reach the rest. It now keeps the
 * cursor and offers an explicit "عرض المزيد" load-more: each page is
 * appended, never replacing what is already shown. A refresh (after
 * a create/revoke, a parent bump, or a cross-tab signal) always
 * restarts from the first page — new invitations sort newest-first,
 * so restarting is the only way a refresh can surface them — and
 * drops any appended pages.
 *
 * Refresh model (Defect 3 fix):
 *  - `load()` is the initial mount fetch: it drives the loading state.
 *  - `refresh()` is the background re-fetch used after creation,
 *    revocation, and whenever `refreshKey` changes: it never flashes
 *    the loading state and never clears the last good list — on
 *    failure it keeps the stale list visible and shows an error
 *    banner with a retry instead of pretending the list is empty.
 *  - Cross-tab freshness (integrator wiring, WS2+WS3): this list is
 *    client-fetched, so router.refresh() alone cannot update it.
 *    The effect below subscribes to the "nattafiq:invalidate"
 *    window event (same tab) AND the "nattafiq-invalidate"
 *    BroadcastChannel (other tabs) and calls `refresh()` when the
 *    signal matches this group's slug (or is group-unspecific).
 *    InvitationCreator emits that signal after every create/revoke.
 */
export function InvitationList({
  groupId,
  refreshKey,
  slug,
}: {
  groupId: string;
  refreshKey?: number;
  /** Public slug, so cross-tab invalidation stays group-scoped. */
  slug?: string;
}) {
  const [items, setItems] = useState<InvitationListItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  // Cursor pagination: null means "no further page" (or not loaded
  // yet — `items === null` distinguishes the two). Kept in state so
  // the load-more button and the refresh logic share one source.
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const router = useRouter();

  const fetchPage = useCallback(
    async (cursor: string | null): Promise<{ data: InvitationListItem[]; nextCursor: string | null }> => {
      const url =
        cursor === null
          ? `/api/v1/groups/${groupId}/invitations`
          : `/api/v1/groups/${groupId}/invitations?cursor=${encodeURIComponent(cursor)}`;
      const res = await fetch(url, {
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as {
        data: InvitationListItem[];
        page: { nextCursor: string | null };
      };
      return { data: json.data, nextCursor: json.page.nextCursor };
    },
    [groupId],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await fetchPage(null);
      setItems(page.data);
      setNextCursor(page.nextCursor);
    } catch {
      setError("تعذّر تحميل الدعوات.");
    } finally {
      setLoading(false);
    }
  }, [fetchPage]);

  const refresh = useCallback(async () => {
    try {
      const page = await fetchPage(null);
      setItems(page.data);
      setNextCursor(page.nextCursor);
      setError(null);
    } catch {
      // Keep the last good list on screen; the error says the data
      // may be stale instead of silently showing an empty list.
      setError("تعذّر تحديث قائمة الدعوات — البيانات المعروضة قد تكون قديمة.");
    }
  }, [fetchPage]);

  /** Append the next page, if any. Never replaces loaded items. */
  const loadMore = useCallback(async () => {
    if (nextCursor === null || loadingMore) return;
    setError(null);
    setLoadingMore(true);
    try {
      const page = await fetchPage(nextCursor);
      // Dedupe by id: a concurrent refresh could have re-fetched
      // page 1 while this page was in flight.
      setItems((prev) => {
        if (prev === null) return page.data;
        const seen = new Set(prev.map((inv) => inv.id));
        return [...prev, ...page.data.filter((inv) => !seen.has(inv.id))];
      });
      setNextCursor(page.nextCursor);
    } catch {
      setError("تعذّر تحميل المزيد من الدعوات — حاول مجددًا.");
    } finally {
      setLoadingMore(false);
    }
  }, [fetchPage, nextCursor, loadingMore]);

  useEffect(() => {
    load();
  }, [load]);

  // Parent-driven refresh: InvitationSection bumps refreshKey after
  // InvitationCreator creates or revokes an invitation. 0 is the
  // initial value, already covered by the mount load() above.
  useEffect(() => {
    if (refreshKey === undefined || refreshKey === 0) return;
    refresh();
  }, [refreshKey, refresh]);

  // Cross-tab / same-tab invalidation (integrator wiring, WS2+WS3):
  // another tab creating or revoking an invitation for this group
  // emits an invalidation signal; this list re-fetches on it.
  // refresh() never flashes loading and never clears the last good
  // list, so a stray signal is cheap and safe.
  useEffect(() => {
    const onSignal = (signal: unknown) => {
      if (matchesSignal(signal, slug ?? null)) void refresh();
    };
    const onWindowEvent = (event: Event) =>
      onSignal((event as CustomEvent<InvalidationSignal>).detail);
    const onBroadcast = (event: MessageEvent) => onSignal(event.data);
    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel(FRESHNESS_CHANNEL);
        channel.onmessage = onBroadcast;
      }
    } catch {
      channel = null;
    }
    window.addEventListener(FRESHNESS_EVENT, onWindowEvent);
    return () => {
      window.removeEventListener(FRESHNESS_EVENT, onWindowEvent);
      try {
        channel?.close();
      } catch {
        // Close failure on unmount is harmless.
      }
    };
  }, [slug, refresh]);

  async function revoke(id: string) {
    setError(null);
    setRevokingId(id);
    try {
      await apiFetch<void>(`/api/v1/invitations/${id}/revoke`, { method: "POST", body: {} });
      await refresh();
      router.refresh();
      notifyGroupChanged(slug);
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
      ) : items === null ? (
        // Initial load failed: we know nothing about the list, so no
        // empty-state text — only the error and a retry.
        <>
          <p className="mt-3 text-sm font-bold text-danger" role="alert">
            {error ?? "تعذّر تحميل الدعوات."}
          </p>
          <button type="button" className="btn-secondary mt-3 px-4 py-2 text-sm" onClick={() => load()}>
            إعادة المحاولة
          </button>
        </>
      ) : (
        <>
          {error ? (
            <>
              <p className="mt-3 text-sm font-bold text-danger" role="alert">
                {error}
              </p>
              <button
                type="button"
                className="btn-secondary mt-3 px-4 py-2 text-sm"
                onClick={() => refresh()}
              >
                إعادة المحاولة
              </button>
            </>
          ) : null}
          {items.length === 0 ? (
            <p className="mt-3 text-sm text-muted">لا توجد دعوات بعد.</p>
          ) : (
            <>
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
                    أُنشئت: {formatDate(inv.createdAt)} — تنتهي: {formatDate(inv.expiresAt)}
                    {inv.revokedAt ? ` — أُلغيت: ${formatDate(inv.revokedAt)}` : ""}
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
              {nextCursor !== null ? (
                <button
                  type="button"
                  data-testid="invitation-load-more"
                  className="btn-secondary mt-3 w-full px-4 py-2 text-sm"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? "جارٍ التحميل…" : "عرض المزيد"}
                </button>
              ) : null}
            </>
          )}
        </>
      )}
    </section>
  );
}

/**
 * InvitationSection — the parent that synchronizes InvitationCreator
 * and InvitationList (Defect 3). The creator and the list are
 * siblings with no shared state, so this wrapper owns a refresh
 * counter: every successful create / revoke in the creator bumps it,
 * and the list re-fetches on the bump. The dashboard page renders
 * this one component instead of the two siblings directly.
 */
export function InvitationSection({ groupId, slug }: { groupId: string; slug?: string }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const bump = useCallback(() => setRefreshKey((k) => k + 1), []);
  return (
    <>
      <InvitationCreator groupId={groupId} slug={slug} onChanged={bump} />
      <InvitationList groupId={groupId} refreshKey={refreshKey} slug={slug} />
    </>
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
      // the cancel action disappears without a reload. Then tell
      // other tabs to revalidate too.
      router.refresh();
      notifyGroupChanged();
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
import { parseDatetimeLocalCairo, toDatetimeLocalCairo } from "@/lib/cairo-time";

type ConfirmationStatus = z.infer<typeof confirmationStatusDtoSchema>;
type ExecutionOrder = z.infer<typeof executionOrderDtoSchema>;

/** Default `datetime-local` value (YYYY-MM-DDTHH:mm) for a future
 *  deadline, in Cairo wall time (policy: src/lib/cairo-time.ts). */
function defaultDeadlineLocal(hoursAhead = 48): string {
  return toDatetimeLocalCairo(new Date(Date.now() + hoursAhead * 60 * 60 * 1000));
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
      notifyGroupChanged();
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
                // datetime-local carries no timezone: the picked wall
                // time is Cairo wall time (policy: lib/cairo-time.ts),
                // never `new Date(deadline)` (device-local).
                const parsed = parseDatetimeLocalCairo(deadline);
                if (!parsed) return setError("صيغة موعد انتهاء جولة التأكيد غير صحيحة.");
                void run(
                  "open",
                  () =>
                    apiFetch(`/api/v1/groups/${groupId}/confirmation-rounds`, {
                      method: "POST",
                      body: {
                        expectedRevision: groupRevision,
                        offerVersionId: currentOfferVersionId,
                        deadline: parsed.toISOString(),
                      },
                    }),
                  "جولة التأكيد مفتوحة — أبلغ المشاركين بتأكيد كمياتهم قبل الموعد.",
                );
              }}
            >
              <label className="label" htmlFor="confirm-deadline">
                موعد انتهاء جولة التأكيد (بتوقيت القاهرة) *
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
            جولة التأكيد مفتوحة — تنتهي {formatDate(round.deadline)} (بتوقيت القاهرة)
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
              // The picked wall time is Cairo wall time (policy:
              // lib/cairo-time.ts), never `new Date(...)` (device-local).
              const parsed =
                reopenDeadline === "" ? null : parseDatetimeLocalCairo(reopenDeadline);
              if (reopenDeadline !== "" && !parsed) {
                return setError("صيغة موعد انتهاء التجميع غير صحيحة.");
              }
              void run(
                "reopen",
                () =>
                  apiFetch(`/api/v1/groups/${groupId}/reopen`, {
                    method: "POST",
                    body: {
                      expectedRevision: groupRevision,
                      ...(parsed ? { collectionDeadline: parsed.toISOString() } : {}),
                    },
                  }),
                "تمت إعادة فتح التجميع — عادت التأكيدات إلى حجوزات.",
              );
            }}
          >
            <label className="label" htmlFor="reopen-deadline">
              موعد جديد لانتهاء التجميع (اختياري — بتوقيت القاهرة)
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
