/**
 * /g/[slug] — membership-aware group detail (B02 repair, workstream 4).
 *
 * The view is resolved by the shared access module
 * (src/modules/groups/access.ts) — the same rules GET /api/v1/groups/:id
 * uses — so the page and the API can never disagree about who sees what:
 *  - public view: published PUBLIC_LINK groups (ACTIVE) across
 *    COLLECTING, CONFIRMING, ORDERED, FULFILLING and terminal states.
 *    Expired/cancelled groups display their status instead of becoming
 *    misleading dead links. Joining is offered only while COLLECTING.
 *  - owner / member view: the owner and approved members see the full
 *    detail (any lifecycle, incl. DRAFT for the owner) plus their own
 *    reservation card — rendered on every load, including a fresh one —
 *    and role-appropriate links (organizer dashboard / reservation
 *    detail / confirmation + fulfillment via the reservation page).
 *  - pending view: a pending applicant sees ONLY their own status.
 *  - not-found: one neutral state for unknown slugs, private groups for
 *    strangers, drafts for non-owners, suspended public groups, and
 *    revoked/rejected applicants — no existence leak.
 *
 * OG metadata is built from the PUBLIC projection only (what an
 * anonymous crawler sees). Every other view gets neutral metadata —
 * private groups never leak title or offer details into previews.
 *
 * Freshness (revalidation / cross-tab invalidation) is owned by
 * workstream 2 and wired in by the integrator: <FreshnessSync>
 * mounts in every rendered branch below (public, owner/member,
 * pending), so a group page open in another tab revalidates when a
 * mutation lands, on focus/visibility/online, and by adaptive
 * polling for other devices. It renders nothing.
 */
import type { Metadata } from "next";
import Link from "next/link";
import {
  getGroupViewBySlug,
  getPublicGroupProjection,
  type AuthorizedGroupDetailDto,
  type GroupView,
  type ParticipationDto,
  type PublicGroupViewDto,
} from "@/modules/groups/access";
import { getMyParticipationForGroup } from "@/modules/participation/service";
import { getPageActor } from "@/components/actor";
import AmendPrompt from "@/components/amend-prompt";
import JoinForm from "@/components/join-form";
import FunnelBeacon from "@/components/funnel-beacon";
import FreshnessSync from "@/components/freshness";
import ReportForm from "@/components/report-form";
import ShareButtons from "@/components/share-buttons";
import { EmptyState, LifecycleChip, ParticipationChip, ProgressBar } from "@/components/ui";
import {
  formatDate,
  formatMoneyMinor,
  lifecycleLabel,
  participationLabel,
  paymentPolicyLabel,
  pricingKindLabel,
  savingsMinor,
  visibilityLabel,
} from "@/components/format";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NEUTRAL_TITLE = "نتفق — مع بعض، أرخص";
const NEUTRAL_DESC = "شراء جماعي بالرابط: اجمع ناس، اتفقوا، اشتروا بسعر أفضل.";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  // The public projection is exactly what an anonymous viewer (or a
  // link crawler) sees; anything else stays neutral.
  let group = null;
  try {
    group = await getPublicGroupProjection(slug);
  } catch {
    group = null;
  }
  if (!group) {
    return { title: NEUTRAL_TITLE, description: NEUTRAL_DESC, robots: { index: false, follow: false } };
  }
  const desc =
    group.pricingKind === "FINAL" && group.unitPriceMinor !== null
      ? `${group.title} — ${formatMoneyMinor(group.unitPriceMinor)} للوحدة. الدفع عند الاستلام.`
      : `${group.title} — ${pricingKindLabel(group.pricingKind)}.`;
  return {
    title: `${group.title} — نتفق`,
    description: desc,
    robots: { index: false, follow: false },
    openGraph: {
      title: `${group.title} — نتفق`,
      description: desc,
      type: "website",
      locale: "ar_EG",
    },
  };
}

function NeutralNotFound() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <EmptyState
        title="المجموعة غير موجودة"
        description="ربما انتهى الرابط أو أن المجموعة خاصة أو غير متاحة. تأكد من الرابط أو اطلب رابطًا جديدًا من المنظم."
        action={
          <Link href="/" className="btn-primary">
            الصفحة الرئيسية
          </Link>
        }
      />
    </div>
  );
}

/** Closed-collection / terminal status note for a public group. */
function ClosedStatusNote({ lifecycle }: { lifecycle: string }) {
  const text =
    lifecycle === "CONFIRMING"
      ? "المجموعة في مرحلة التأكيد — الانضمام مغلق حاليًا."
      : lifecycle === "ORDERED"
        ? "تم تنفيذ الطلب — الانضمام مغلق."
        : lifecycle === "FULFILLING"
          ? "المجموعة قيد التوصيل — الانضمام مغلق."
          : lifecycle === "COMPLETED"
            ? "اكتملت المجموعة — الانضمام مغلق."
            : lifecycle === "CLOSED_WITH_ISSUES"
              ? "أُغلقت المجموعة — الانضمام مغلق."
              : lifecycle === "CANCELLED"
                ? "أُلغيت هذه المجموعة."
                : lifecycle === "EXPIRED"
                  ? "انتهت مدة التجميع."
                  : "الانضمام غير متاح حاليًا.";
  return (
    <div className="card" role="status">
      <p className="text-sm font-bold">{text}</p>
      <p className="mt-1 text-sm text-muted">حالة المجموعة: {lifecycleLabel(lifecycle)}</p>
    </div>
  );
}

/**
 * The viewer's own reservation, rendered on every load (including a
 * fresh one) from the server-side participation row — quantity and
 * acceptance state always reflect the latest amendment. Quantity
 * changes themselves live on the reservation page (workstream 1 owns
 * the amendment flow); this card links there.
 */
function MyReservationCard({
  participation,
  currentOfferVersionId,
}: {
  participation: ParticipationDto;
  currentOfferVersionId: string | null;
}) {
  const acceptedCurrent =
    participation.acceptedOfferVersionId !== null &&
    participation.acceptedOfferVersionId === currentOfferVersionId;
  return (
    <div className="card" aria-label="حجزك الحالي">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">حجزك الحالي</h2>
        <ParticipationChip state={participation.state} />
      </div>
      <dl className="mt-3 space-y-2 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted">الكمية</dt>
          <dd className="font-bold">{participation.quantity} وحدة</dd>
        </div>
        {participation.totalMinor !== null ? (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">الإجمالي</dt>
            <dd className="font-bold">{formatMoneyMinor(participation.totalMinor)}</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-4">
          <dt className="text-muted">العرض الحالي</dt>
          <dd className="font-bold">
            {acceptedCurrent ? "قبلتَ العرض الحالي." : "لم تقبل العرض الحالي بعد."}
          </dd>
        </div>
      </dl>
      <p className="mt-2 text-sm text-muted">
        {participation.state === "RESERVED" || participation.state === "CONFIRMED"
          ? "حجزك نشط — يمكنك متابعة التأكيد والتنفيذ من صفحة الحجز."
          : `حالة حجزك: ${participationLabel(participation.state)}`}
      </p>
      <Link href={`/my-reservations/${participation.id}`} className="btn-secondary mt-4 w-full">
        إدارة حجزك
      </Link>
    </div>
  );
}

function PublicGroupArticle({ group }: { group: PublicGroupViewDto }) {
  const savings = savingsMinor(group.referencePriceMinor, group.unitPriceMinor);
  return (
    <article className="card sm:p-6" aria-label="تفاصيل المجموعة">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <LifecycleChip lifecycle={group.lifecycle} />
        <span className="chip bg-subtle text-muted">{visibilityLabel("PUBLIC_LINK")}</span>
      </div>
      <h1 className="mt-4 text-3xl">{group.title}</h1>
      {group.description ? <p className="mt-2 leading-relaxed">{group.description}</p> : null}

      <div className="mt-5">
        <p className="text-sm text-muted">{pricingKindLabel(group.pricingKind)}</p>
        {group.pricingKind === "FINAL" && group.unitPriceMinor !== null ? (
          <p className="mt-1 text-3xl font-bold text-ink">
            {formatMoneyMinor(group.unitPriceMinor)}
            <span className="text-base font-normal text-muted"> / وحدة</span>
          </p>
        ) : null}
        {group.referencePriceMinor !== null && group.unitPriceMinor !== null ? (
          <p className="mt-1 text-sm text-muted">
            السعر المرجعي: <s>{formatMoneyMinor(group.referencePriceMinor)}</s>
          </p>
        ) : null}
        {savings !== null ? (
          <p className="chip mt-2 bg-warm font-bold text-ink">وفّر {formatMoneyMinor(savings)} على كل وحدة</p>
        ) : null}
      </div>

      <div className="mt-5">
        <ProgressBar reserved={group.reservedUnits} min={group.minUnits} max={group.maxUnits} />
        <p className="mt-1 text-sm text-muted">{group.participantCount} مشارك حاجز</p>
      </div>

      <dl className="mt-5 space-y-2 border-t border-border pt-4 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted">ينتهي التجميع</dt>
          <dd className="font-bold">{formatDate(group.collectionDeadline)} (بتوقيت القاهرة)</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">الدفع</dt>
          <dd className="font-bold">{paymentPolicyLabel(group.paymentPolicy)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">التنفيذ</dt>
          <dd>{group.fulfillmentPolicy === "SUPPLIER" ? "المورد ينفّذ" : "المنظم ينفّذ"}</dd>
        </div>
        {group.supplierAcceptanceSource ? (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">موافقة المورد</dt>
            <dd>{group.supplierAcceptanceSource}</dd>
          </div>
        ) : null}
        {group.deliveryTerms ? (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">شروط التسليم</dt>
            <dd>{group.deliveryTerms}</dd>
          </div>
        ) : null}
        {group.cancellationTerms ? (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">شروط الإلغاء</dt>
            <dd>{group.cancellationTerms}</dd>
          </div>
        ) : null}
      </dl>
      {group.supplierAcceptanceSource ? (
        <p className="mt-2 text-sm text-muted">
          موافقة المورد يبلّغ عنها المنظم — وليست تحققًا مستقلًا من المنصة.
        </p>
      ) : null}

      <div className="mt-5">
        <ShareButtons groupId={group.id} slug={group.slug} title={group.title} />
      </div>
    </article>
  );
}

function AuthorizedGroupArticle({ group }: { group: AuthorizedGroupDetailDto }) {
  const offer = group.currentOffer;
  const savings = offer
    ? savingsMinor(offer.referencePriceMinor, offer.unitPriceMinor)
    : null;
  return (
    <article className="card sm:p-6" aria-label="تفاصيل المجموعة">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <LifecycleChip lifecycle={group.lifecycle} moderation={group.moderation} />
        <span className="chip bg-subtle text-muted">{visibilityLabel(group.visibility)}</span>
      </div>
      <h1 className="mt-4 text-3xl">{offer?.title ?? "مجموعة"}</h1>
      {offer?.description ? <p className="mt-2 leading-relaxed">{offer.description}</p> : null}
      {group.lifecycle === "DRAFT" ? (
        <p className="mt-3 rounded-md bg-subtle px-3 py-2 text-sm font-bold" role="status">
          هذه المجموعة مسودة — لا يراها أحد غيرك حتى تنشرها.
        </p>
      ) : null}
      {group.moderation === "SUSPENDED" ? (
        <p className="mt-3 rounded-md bg-danger-soft px-3 py-2 text-sm font-bold text-danger" role="status">
          هذه المجموعة موقوفة مؤقتًا — الكتابة التجارية متوقفة، ويمكنك الاطلاع على بياناتها السابقة.
        </p>
      ) : null}

      {offer ? (
        <div className="mt-5">
          <p className="text-sm text-muted">{pricingKindLabel(offer.pricingKind)}</p>
          {offer.pricingKind === "FINAL" && offer.unitPriceMinor !== null ? (
            <p className="mt-1 text-3xl font-bold text-ink">
              {formatMoneyMinor(offer.unitPriceMinor)}
              <span className="text-base font-normal text-muted"> / وحدة</span>
            </p>
          ) : null}
          {offer.referencePriceMinor !== null && offer.unitPriceMinor !== null ? (
            <p className="mt-1 text-sm text-muted">
              السعر المرجعي: <s>{formatMoneyMinor(offer.referencePriceMinor)}</s>
            </p>
          ) : null}
          {savings !== null ? (
            <p className="chip mt-2 bg-warm font-bold text-ink">وفّر {formatMoneyMinor(savings)} على كل وحدة</p>
          ) : null}
        </div>
      ) : null}

      <div className="mt-5">
        <ProgressBar reserved={group.reservedUnits} min={group.minUnits} max={group.maxUnits} />
        <p className="mt-1 text-sm text-muted">{group.participantCount} مشارك حاجز</p>
      </div>

      <dl className="mt-5 space-y-2 border-t border-border pt-4 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted">ينتهي التجميع</dt>
          <dd className="font-bold">{formatDate(group.collectionDeadline)} (بتوقيت القاهرة)</dd>
        </div>
        {group.confirmationDeadline ? (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">ينتهي التأكيد</dt>
            <dd className="font-bold">{formatDate(group.confirmationDeadline)} (بتوقيت القاهرة)</dd>
          </div>
        ) : null}
        {group.fulfillmentDueAt ? (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">موعد التوصيل المتوقع</dt>
            <dd className="font-bold">{formatDate(group.fulfillmentDueAt)} (بتوقيت القاهرة)</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-4">
          <dt className="text-muted">الدفع</dt>
          <dd className="font-bold">{paymentPolicyLabel(group.paymentPolicy)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">التنفيذ</dt>
          <dd>{group.fulfillmentPolicy === "SUPPLIER" ? "المورد ينفّذ" : "المنظم ينفّذ"}</dd>
        </div>
        {offer?.supplierAcceptanceSource ? (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">موافقة المورد</dt>
            <dd>{offer.supplierAcceptanceSource}</dd>
          </div>
        ) : null}
        {offer?.deliveryTerms ? (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">شروط التسليم</dt>
            <dd>{offer.deliveryTerms}</dd>
          </div>
        ) : null}
        {offer?.cancellationTerms ? (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">شروط الإلغاء</dt>
            <dd>{offer.cancellationTerms}</dd>
          </div>
        ) : null}
      </dl>
      {offer?.supplierAcceptanceSource ? (
        <p className="mt-2 text-sm text-muted">
          موافقة المورد يبلّغ عنها المنظم — وليست تحققًا مستقلًا من المنصة.
        </p>
      ) : null}

      <div className="mt-5">
        <ShareButtons groupId={group.id} slug={group.slug} title={offer?.title ?? "مجموعة"} />
      </div>
    </article>
  );
}

/** States in which the viewer holds a live reservation (join form hidden). */
const ACTIVE_PARTICIPATION_STATES = new Set([
  "PENDING_APPROVAL",
  "INTERESTED",
  "RESERVED",
  "WAITLISTED",
  "CONFIRMED",
]);

export default async function PublicGroupPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  let actor = null;
  try {
    actor = await getPageActor();
  } catch {
    // Auth resolution failure degrades to a guest view: public groups
    // still render, private groups still 404. Never invent an identity.
    actor = null;
  }
  let view: GroupView;
  try {
    view = await getGroupViewBySlug(slug, actor, getMyParticipationForGroup);
  } catch {
    // A read failure is not a group: render the neutral state rather
    // than leaking anything about why the read failed.
    return <NeutralNotFound />;
  }
  if (view.kind === "not-found") return <NeutralNotFound />;

  if (view.kind === "pending") {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <FreshnessSync slug={slug} lifecycle={view.detail.lifecycle} />
        <div className="card text-center sm:p-8" role="status">
          <LifecycleChip lifecycle={view.detail.lifecycle} />
          <h1 className="mt-4 text-xl">طلبك بانتظار موافقة المنظم</h1>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted">
            أرسلتَ طلب انضمام لهذه المجموعة، وهو قيد المراجعة. ستظهر لك تفاصيل المجموعة فور موافقة المنظم.
          </p>
          <div className="mt-5 flex justify-center">
            <Link href="/" className="btn-primary">
              الصفحة الرئيسية
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const signedIn = Boolean(actor?.userId);

  if (view.kind === "public") {
    const group = view.group;
    const mine = group.myParticipation;
    const hasActiveReservation =
      mine !== null && ACTIVE_PARTICIPATION_STATES.has(mine.state);
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <FreshnessSync slug={group.slug} lifecycle={group.lifecycle} />
        <FunnelBeacon groupId={group.id} />
        <PublicGroupArticle group={group} />
        <div className="mt-4 space-y-4">
          {hasActiveReservation && mine ? (
            <MyReservationCard participation={mine} currentOfferVersionId={group.currentOfferVersionId} />
          ) : null}
          {group.lifecycle === "COLLECTING" ? (
            group.currentOfferVersionId ? (
              <JoinForm
                groupId={group.id}
                slug={group.slug}
                offerVersionId={group.currentOfferVersionId}
                pricingKind={group.pricingKind}
                unitPriceMinor={group.unitPriceMinor}
                extraPerUnitMinor={group.extraPerUnitMinor}
                extraPerParticipantMinor={group.extraPerParticipantMinor}
                minUnits={group.minUnits}
                maxUnits={group.maxUnits}
                signedIn={signedIn}
                deliveryTerms={group.deliveryTerms}
                cancellationTerms={group.cancellationTerms}
                existingReservation={
                  hasActiveReservation && mine ? { id: mine.id, quantity: mine.quantity } : null
                }
              />
            ) : (
              <div className="card" role="status">
                <p className="text-sm font-bold">الانضمام غير متاح حاليًا.</p>
                <p className="mt-1 text-sm text-muted">تعذّر تحميل بيانات العرض الحالي. حدّث الصفحة وحاول مجددًا.</p>
              </div>
            )
          ) : (
            <ClosedStatusNote lifecycle={group.lifecycle} />
          )}
          <ReportForm groupId={group.id} />
        </div>
      </div>
    );
  }

  // Owner / approved member.
  const group = view.group;
  const mine = group.myParticipation;
  const isOwner = view.kind === "owner";
  const hasActiveReservation =
    mine !== null && ACTIVE_PARTICIPATION_STATES.has(mine.state);
  const canJoin =
    group.lifecycle === "COLLECTING" &&
    group.moderation === "ACTIVE" &&
    !hasActiveReservation;
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <FreshnessSync slug={group.slug} lifecycle={group.lifecycle} />
      {group.visibility === "PUBLIC_LINK" ? <FunnelBeacon groupId={group.id} /> : null}
      <AuthorizedGroupArticle group={group} />
      <div className="mt-4 space-y-4">
        {hasActiveReservation && mine ? (
          <MyReservationCard participation={mine} currentOfferVersionId={group.currentOfferVersionId} />
        ) : null}
        {/* Existing reservation + a pending join intent for a different
          quantity: ask explicitly whether to amend (the join form is
          hidden for this viewer, so the prompt lives here). Renders
          nothing when no such intent exists. */}
        {hasActiveReservation && mine && group.lifecycle === "COLLECTING" && group.currentOfferVersionId ? (
          <AmendPrompt
            groupId={group.id}
            offerVersionId={group.currentOfferVersionId}
            reservationId={mine.id}
            reservationQuantity={mine.quantity}
          />
        ) : null}
        {isOwner ? (
          <Link href={`/my-groups/${group.id}`} className="btn-secondary w-full">
            لوحة المنظم
          </Link>
        ) : mine ? (
          <Link href={`/my-reservations/${mine.id}`} className="btn-secondary w-full">
            تفاصيل حجزك والتأكيد
          </Link>
        ) : null}
        {canJoin && group.visibility === "PUBLIC_LINK" ? (
          group.currentOfferVersionId && group.currentOffer ? (
            <JoinForm
              groupId={group.id}
              slug={group.slug}
              offerVersionId={group.currentOfferVersionId}
              pricingKind={group.currentOffer.pricingKind}
              unitPriceMinor={group.currentOffer.unitPriceMinor}
              extraPerUnitMinor={group.currentOffer.extraPerUnitMinor}
              extraPerParticipantMinor={group.currentOffer.extraPerParticipantMinor}
              minUnits={group.minUnits}
              maxUnits={group.maxUnits}
              signedIn={signedIn}
              deliveryTerms={group.currentOffer.deliveryTerms}
              cancellationTerms={group.currentOffer.cancellationTerms}
            />
          ) : (
            <div className="card" role="status">
              <p className="text-sm font-bold">الانضمام غير متاح حاليًا.</p>
              <p className="mt-1 text-sm text-muted">تعذّر تحميل بيانات العرض الحالي. حدّث الصفحة وحاول مجددًا.</p>
            </div>
          )
        ) : group.lifecycle !== "COLLECTING" ? (
          <ClosedStatusNote lifecycle={group.lifecycle} />
        ) : null}
        <ReportForm groupId={group.id} />
      </div>
    </div>
  );
}
