/**
 * /my-reservations/[id] — own participation snapshot only. Shows the
 * current offer vs. the accepted offer version, quantity change,
 * explicit re-acceptance, and withdrawal. A pending applicant sees only
 * their own status — no offer details until approval.
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { ApiError } from "@/shared/errors";
import { getPageActor } from "@/components/actor";
import { getGroupDetail } from "@/modules/groups/service";
import { getMyParticipation } from "@/modules/participation/service";
import { getConfirmationStatus } from "@/modules/commitment/service";
import {
  getPaymentInstructionsForParticipation,
  listPaymentReportsForParticipation,
} from "@/modules/payment/service";
import { getFulfillmentItemForParticipation } from "@/modules/fulfillment/service";
import ParticipationActions from "@/components/participation-actions";
import FreshnessSync from "@/components/freshness";
import {
  PaymentInstructionsView,
  PaymentReportForm,
  PaymentReportList,
} from "@/components/payment-actions";
import { ParticipantFulfillmentSection } from "@/components/fulfillment-actions";
import { ErrorBox, ExternalTransferWarning, ParticipationChip } from "@/components/ui";
import { computeTotalMinor, formatDate, formatMoneyMinor, paymentPolicyLabel, pricingKindLabel } from "@/components/format";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ReservationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await getPageActor();
  if (actor === null) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">تفاصيل الحجز</h1>
        <div className="mt-6">
          <ErrorBox title="تسجيل الدخول غير متاح حاليًا." message="مزود المصادقة غير مضبوط على هذه البيئة. حاول لاحقًا." />
        </div>
      </div>
    );
  }
  if (!actor.userId) redirect("/sign-in");

  let participation;
  try {
    participation = await getMyParticipation(actor, id);
  } catch (err) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">تفاصيل الحجز</h1>
        <div className="mt-6">
          <ErrorBox
            title={err instanceof ApiError && err.code === "NOT_FOUND" ? "الحجز غير موجود." : "تعذّر تحميل الحجز."}
            message={err instanceof ApiError ? err.message : undefined}
          />
        </div>
      </div>
    );
  }

  // Pending applicants see only their own status — no offer details.
  if (participation.state === "PENDING_APPROVAL") {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">{participation.groupTitle}</h1>
        <div className="card mt-6">
          <p>
            <ParticipationChip state={participation.state} />
          </p>
          <p className="mt-2 text-sm text-muted">
            طلبك بانتظار موافقة المنظم. لن ترى تفاصيل العرض قبل الموافقة.
          </p>
          <p className="mt-2 text-sm">الكمية المطلوبة: {participation.quantity} وحدة</p>
        </div>
        <Link href="/my-reservations" className="btn-secondary mt-4 w-full">
          عودة إلى حجوزاتي
        </Link>
      </div>
    );
  }

  // Authorized detail for the current offer (owner/approved member view).
  let detail: Awaited<ReturnType<typeof getGroupDetail>> | null = null;
  try {
    detail = await getGroupDetail(actor, participation.groupId);
  } catch {
    detail = null;
  }
  const offer = detail && "currentOffer" in detail ? detail.currentOffer : null;
  const group = detail && "currentOffer" in detail ? detail : null;
  // B02: the open confirmation round (if any) drives the participant's
  // confirm form. Best-effort: the reservation stays usable if the
  // read fails.
  let confirmationStatus: Awaited<ReturnType<typeof getConfirmationStatus>> | null = null;
  if (group) {
    try {
      confirmationStatus = await getConfirmationStatus(actor, participation.groupId);
    } catch {
      confirmationStatus = null;
    }
  }
  // The server totalMinor is authoritative (computed with the shared
  // calculator). Fall back to the same calculator from the current
  // offer only when the pricing offer is the current one and the
  // server total is absent (e.g. a legacy row).
  const displayTotal =
    participation.totalMinor ??
    (offer && offer.pricingKind === "FINAL" &&
    (participation.acceptedOfferVersionId === null ||
      participation.acceptedOfferVersionId === offer.id)
      ? computeTotalMinor(
          participation.quantity,
          offer.unitPriceMinor,
          offer.extraPerUnitMinor,
          offer.extraPerParticipantMinor,
        )
      : null);

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      {/* B02f round 2 — self-healing revalidation (live caveat: the
          summary needed a manual reload after an amendment when the
          fire-and-forget router.refresh() silently failed). This page
          had no FreshnessSync, so a failed refresh never recovered;
          polling + focus revalidation now cover it, same as /g/[slug]. */}
      <FreshnessSync slug={participation.groupSlug} lifecycle={group?.lifecycle ?? null} />
      <h1 className="text-3xl">{participation.groupTitle}</h1>
      <p className="mt-2">
        <ParticipationChip state={participation.state} />
      </p>

      <section className="card mt-4" aria-labelledby="res-summary">
        <h2 id="res-summary" className="text-xl">ملخص الحجز</h2>
        <dl className="mt-3 space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted">الكمية</dt>
            <dd className="font-bold">{participation.quantity} وحدة</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">الإجمالي المحسوب</dt>
            <dd className="font-bold">
              {displayTotal !== null ? formatMoneyMinor(displayTotal) : "غير معروف بعد — السعر غير نهائي"}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">آخر تحديث</dt>
            <dd>{formatDate(participation.updatedAt)}</dd>
          </div>
        </dl>
      </section>

      {offer ? (
        <section className="card mt-4" aria-labelledby="res-offer">
          <h2 id="res-offer" className="text-xl">العرض الحالي</h2>
          <p className="mt-2 text-lg font-bold">{offer.title}</p>
          <p className="text-sm text-muted">
            {pricingKindLabel(offer.pricingKind)}
            {offer.pricingKind === "FINAL" && offer.unitPriceMinor !== null
              ? ` — ${formatMoneyMinor(offer.unitPriceMinor)} / ${offer.unitLabel}`
              : ""}
            {` — الإصدار ${offer.versionNo}`}
          </p>
          {offer.description ? <p className="mt-2 text-sm">{offer.description}</p> : null}
          {/*
            Full terms before acceptance (B02 closure §6): the accept
            and confirm forms below say "قرأت العرض الحالي وأوافق على
            شروطه" — so everything the participant is accepting must
            actually be visible on THIS page, above those forms, not
            only on the group page. That includes the itemized fees
            (they change the total the participant confirms), the
            reference price, the supplier and the organizer-reported
            acceptance source — the price alone is not the terms.
          */}
          <dl className="mt-3 space-y-2 text-sm">
            {offer.referencePriceMinor !== null && offer.unitPriceMinor !== null ? (
              <div className="flex justify-between gap-4">
                <dt className="text-muted">السعر المرجعي</dt>
                <dd className="font-bold">
                  <s>{formatMoneyMinor(offer.referencePriceMinor)}</s>
                </dd>
              </div>
            ) : null}
            {BigInt(offer.extraPerUnitMinor) !== 0n || BigInt(offer.extraPerParticipantMinor) !== 0n ? (
              <>
                {BigInt(offer.extraPerUnitMinor) !== 0n ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted">رسوم إضافية / وحدة</dt>
                    <dd className="font-bold">{formatMoneyMinor(offer.extraPerUnitMinor)}</dd>
                  </div>
                ) : null}
                {BigInt(offer.extraPerParticipantMinor) !== 0n ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted">رسوم إضافية / مشارك</dt>
                    <dd className="font-bold">{formatMoneyMinor(offer.extraPerParticipantMinor)}</dd>
                  </div>
                ) : null}
              </>
            ) : null}
            {offer.supplierName ? (
              <div className="flex justify-between gap-4">
                <dt className="text-muted">المورد</dt>
                <dd className="font-bold">{offer.supplierName}</dd>
              </div>
            ) : null}
            {offer.supplierAcceptanceSource ? (
              <div className="flex justify-between gap-4">
                <dt className="text-muted">موافقة المورد</dt>
                <dd>{offer.supplierAcceptanceSource}</dd>
              </div>
            ) : null}
          </dl>
          {offer.supplierAcceptanceSource ? (
            <p className="mt-2 text-sm text-muted">
              موافقة المورد يبلّغ عنها المنظم — وليست تحققًا مستقلًا من المنصة.
            </p>
          ) : null}
          {offer.deliveryTerms ? <p className="mt-2 text-sm text-muted">التسليم: {offer.deliveryTerms}</p> : null}
          {offer.cancellationTerms ? <p className="mt-2 text-sm text-muted">الإلغاء: {offer.cancellationTerms}</p> : null}
        </section>
      ) : (
        <div className="card mt-4">
          <p className="text-sm text-muted">تعذّر تحميل تفاصيل العرض الحالي.</p>
        </div>
      )}

      {group && group.paymentPolicy === "EXTERNAL_ORGANIZER" ? (
        <div className="mt-4">
          <ExternalTransferWarning />
        </div>
      ) : null}
      {group ? (
        <p className="mt-4 text-sm text-muted">
          الدفع: {paymentPolicyLabel(group.paymentPolicy)} — لا تدفع شيئًا قبل تأكيد العرض والطلب.
        </p>
      ) : null}

      <div className="mt-6">
        <ParticipationActions
          participation={participation}
          currentOfferVersionId={offer?.id ?? null}
          currentPricingKind={offer?.pricingKind ?? null}
          currentUnitPriceMinor={offer?.unitPriceMinor ?? null}
          currentExtraPerUnitMinor={offer?.extraPerUnitMinor ?? "0"}
          currentExtraPerParticipantMinor={offer?.extraPerParticipantMinor ?? "0"}
          currentUnitLabel={offer?.unitLabel ?? null}
          groupSlug={participation.groupSlug}
          groupLifecycle={group?.lifecycle ?? null}
          confirmationRound={confirmationStatus?.round ?? null}
          isExternalTransfer={group?.paymentPolicy === "EXTERNAL_ORGANIZER"}
        />
      </div>

      {participation.state === "ORDERED" ? (
        <OrderedParticipationSections
          actor={actor}
          participationId={participation.id}
          totalMinor={displayTotal}
        />
      ) : null}
    </div>
  );
}

async function OrderedParticipationSections({
  actor,
  participationId,
  totalMinor,
}: {
  actor: NonNullable<Awaited<ReturnType<typeof getPageActor>>>;
  participationId: string;
  totalMinor: string | null;
}) {
  let instructions: Awaited<ReturnType<typeof getPaymentInstructionsForParticipation>> | null = null;
  try {
    instructions = await getPaymentInstructionsForParticipation(actor, participationId);
  } catch {
    instructions = null;
  }
  let reports: Awaited<ReturnType<typeof listPaymentReportsForParticipation>> = [];
  try {
    reports = await listPaymentReportsForParticipation(actor, participationId);
  } catch {
    reports = [];
  }
  let item: Awaited<ReturnType<typeof getFulfillmentItemForParticipation>> = null;
  try {
    item = await getFulfillmentItemForParticipation(actor, participationId);
  } catch {
    item = null;
  }
  return (
    <>
      {instructions ? <PaymentInstructionsView instructions={instructions} /> : null}
      <PaymentReportForm participationId={participationId} totalMinor={totalMinor} />
      <section className="card mt-4" aria-labelledby="my-pay-reports-heading">
        <h2 id="my-pay-reports-heading" className="text-xl">بلاغات الدفع الخاصة بي</h2>
        <PaymentReportList reports={reports} isOrganizer={false} />
      </section>
      {item ? <ParticipantFulfillmentSection item={item} /> : null}
    </>
  );
}
