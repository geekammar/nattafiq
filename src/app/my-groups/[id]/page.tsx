/**
 * /my-groups/[id] — organizer dashboard, exception-first:
 * pending approvals, waitlisted members, and expiring-soon surface at
 * the top. The owner sees the roster (minimal fields), can approve /
 * reject / promote, publish a new offer, create invitations (token
 * shown ONCE), and cancel the group. A pending applicant sees only
 * their own status — never the roster or offer.
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { ApiError } from "@/shared/errors";
import { getPageActor } from "@/components/actor";
import { getGroupDetail } from "@/modules/groups/service";
import { listParticipants } from "@/modules/participation/service";
import ShareButtons from "@/components/share-buttons";
import { CancelGroupForm, InvitationCreator, NewOfferForm, ParticipantRowActions } from "@/components/organizer-actions";
import { EmptyState, ErrorBox, ExternalTransferWarning, LifecycleChip, ParticipationChip, ProgressBar } from "@/components/ui";
import { formatDate, formatMoneyMinor, paymentPolicyLabel, pricingKindLabel, visibilityLabel } from "@/components/format";
import { computeTotalMinor } from "@/components/format";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function OrganizerDashboardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await getPageActor();
  if (actor === null) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">لوحة المنظم</h1>
        <div className="mt-6">
          <ErrorBox title="تسجيل الدخول غير متاح حاليًا." message="مزود المصادقة غير مضبوط على هذه البيئة. حاول لاحقًا." />
        </div>
      </div>
    );
  }
  if (!actor.userId) redirect("/sign-in");

  let detail;
  try {
    detail = await getGroupDetail(actor, id);
  } catch (err) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">لوحة المنظم</h1>
        <div className="mt-6">
          <ErrorBox
            title={err instanceof ApiError && err.code === "NOT_FOUND" ? "المجموعة غير موجودة أو لا يمكنك الوصول إليها." : "تعذّر تحميل المجموعة."}
            message={err instanceof ApiError ? err.message : undefined}
          />
        </div>
      </div>
    );
  }

  // Pending applicants see only their own status — no roster, no offer.
  if (!("currentOffer" in detail)) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">طلبك قيد المراجعة</h1>
        <div className="card mt-6">
          <p className="text-sm font-bold">
            حالتك: <ParticipationChip state={detail.myParticipationState ?? "PENDING_APPROVAL"} />
          </p>
          <p className="mt-2 text-sm text-muted">
            لن ترى تفاصيل المجموعة أو العرض قبل موافقة المنظم.
          </p>
          <Link href="/my-reservations" className="btn-secondary mt-4 w-full">
            عرض حجوزاتي
          </Link>
        </div>
      </div>
    );
  }

  const group = detail;
  let roster: Awaited<ReturnType<typeof listParticipants>> | null = null;
  let rosterError: string | null = null;
  try {
    roster = await listParticipants(actor, group.id, { limit: 50, cursor: null });
  } catch (err) {
    rosterError = err instanceof ApiError ? err.message : "تعذّر تحميل قائمة المشاركين.";
  }

  const pending = roster?.data.filter((r) => r.state === "PENDING_APPROVAL") ?? [];
  const waitlisted = roster?.data.filter((r) => r.state === "WAITLISTED") ?? [];
  const active = roster?.data.filter((r) => !["PENDING_APPROVAL", "WAITLISTED"].includes(r.state)) ?? [];
  const expiringSoon =
    group.lifecycle === "COLLECTING" &&
    new Date(group.collectionDeadline).getTime() - Date.now() < 48 * 60 * 60 * 1000;
  const offer = group.currentOffer;

  // Roster totals: the server totalMinor is currently always null
  // (workstream-A totalFor defect — see computeTotalMinor in
  // components/format.ts). Fall back to the same formula from the
  // current offer only when the row is priced by the current offer.
  const rowTotal = (r: { totalMinor: string | null; acceptedOfferVersionId: string | null; quantity: number }) =>
    r.totalMinor ??
    (offer && offer.pricingKind === "FINAL" &&
    (r.acceptedOfferVersionId === null || r.acceptedOfferVersionId === offer.id)
      ? computeTotalMinor(r.quantity, offer.unitPriceMinor, offer.extraPerUnitMinor, offer.extraPerParticipantMinor)
      : null);

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-3xl">لوحة المنظم</h1>
        <LifecycleChip lifecycle={group.lifecycle} moderation={group.moderation} />
      </div>
      <p className="mt-2 text-sm text-muted">{visibilityLabel(group.visibility)} — {paymentPolicyLabel(group.paymentPolicy)}</p>

      {/* Exception-first summary */}
      {(pending.length > 0 || waitlisted.length > 0 || expiringSoon) && (
        <div className="card mt-4 border-s-4 border-warning bg-warning-soft" role="status" aria-label="يحتاج إجراءً">
          <p className="font-bold">يحتاج إجراءً الآن:</p>
          <ul className="mt-2 list-disc space-y-1 pe-4 text-sm">
            {pending.length > 0 ? <li>بانتظار موافقتك: {pending.length} طلب انضمام</li> : null}
            {waitlisted.length > 0 ? <li>في قائمة الانتظار: {waitlisted.length} مشارك</li> : null}
            {expiringSoon ? <li>ينتهي التجميع قريبًا: {formatDate(group.collectionDeadline)}</li> : null}
          </ul>
        </div>
      )}

      {/* Current offer */}
      <section className="card mt-4" aria-labelledby="offer-heading">
        <h2 id="offer-heading" className="text-xl">العرض الحالي</h2>
        {offer ? (
          <div className="mt-2">
            <p className="text-lg font-bold">{offer.title}</p>
            <p className="text-sm text-muted">
              {pricingKindLabel(offer.pricingKind)}
              {offer.pricingKind === "FINAL" && offer.unitPriceMinor !== null
                ? ` — ${formatMoneyMinor(offer.unitPriceMinor)} / ${offer.unitLabel}`
                : ""}
              {` — الإصدار ${offer.versionNo}`}
            </p>
            {offer.description ? <p className="mt-2 text-sm">{offer.description}</p> : null}
            {offer.supplierName ? <p className="mt-2 text-sm text-muted">المورد: {offer.supplierName}</p> : null}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted">لا يوجد عرض حالي.</p>
        )}
        <div className="mt-4">
          <ProgressBar reserved={group.reservedUnits} min={group.minUnits} max={group.maxUnits} />
          <p className="mt-1 text-sm text-muted">
            {group.participantCount} مشارك حاجز — ينتهي {formatDate(group.collectionDeadline)}
          </p>
        </div>
        <div className="mt-4">
          <ShareButtons groupId={group.id} slug={group.slug} title={offer?.title ?? "مجموعة نتفق"} />
        </div>
        <p className="mt-3">
          <a href={`/g/${group.slug}`} className="btn-secondary w-full">
            عرض الصفحة العامة
          </a>
        </p>
      </section>

      {group.visibility === "PRIVATE" && group.paymentPolicy === "EXTERNAL_ORGANIZER" ? (
        <div className="mt-4">
          <ExternalTransferWarning />
        </div>
      ) : null}

      {/* Roster */}
      <section className="mt-6" aria-labelledby="roster-heading">
        <h2 id="roster-heading" className="text-2xl">المشاركون</h2>
        {rosterError ? (
          <div className="mt-4">
            <ErrorBox title="تعذّر تحميل قائمة المشاركين." message={rosterError} />
          </div>
        ) : roster && roster.data.length === 0 ? (
          <div className="mt-4">
            <EmptyState title="لا يوجد مشاركون بعد" description="شارك رابط المجموعة ليبدأ الانضمام." />
          </div>
        ) : (
          <ul className="mt-4 space-y-3">
            {pending.map((r) => (
              <li key={r.id} className="card border-s-4 border-warning">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold">{r.displayName}</p>
                  <ParticipationChip state={r.state} />
                </div>
                <p className="mt-1 text-sm text-muted">الكمية: {r.quantity} وحدة — انضم {formatDate(r.createdAt)}</p>
                <ParticipantRowActions participation={r} groupRevision={group.revision} />
              </li>
            ))}
            {waitlisted.map((r) => (
              <li key={r.id} className="card border-s-4 border-warning">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold">{r.displayName}</p>
                  <ParticipationChip state={r.state} />
                </div>
                <p className="mt-1 text-sm text-muted">
                  الكمية: {r.quantity} وحدة
                  {rowTotal(r) !== null ? ` — الإجمالي: ${formatMoneyMinor(rowTotal(r))}` : ""}
                </p>
                <ParticipantRowActions participation={r} groupRevision={group.revision} />
              </li>
            ))}
            {active.map((r) => (
              <li key={r.id} className="card">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold">{r.displayName}</p>
                  <ParticipationChip state={r.state} />
                </div>
                <p className="mt-1 text-sm text-muted">
                  الكمية: {r.quantity} وحدة
                  {rowTotal(r) !== null ? ` — الإجمالي: ${formatMoneyMinor(rowTotal(r))}` : ""}
                  {r.contactPrivate ? " — لديه بيانات تواصل مسجلة" : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Organizer actions */}
      <section className="mt-6 space-y-4" aria-labelledby="actions-heading">
        <h2 id="actions-heading" className="text-2xl">إجراءات المنظم</h2>
        <NewOfferForm groupId={group.id} groupRevision={group.revision} requireAcceptanceSource={group.visibility === "PUBLIC_LINK"} />
        {group.visibility === "PRIVATE" ? <InvitationCreator groupId={group.id} /> : null}
        {group.lifecycle === "DRAFT" || group.lifecycle === "COLLECTING" ? (
          <CancelGroupForm groupId={group.id} groupRevision={group.revision} />
        ) : null}
      </section>
    </div>
  );
}
