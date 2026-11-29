/**
 * /g/[slug] — public group detail. Renders the PUBLIC DTO only.
 *
 * - OG metadata is built from the public DTO only.
 * - Private / suspended / unknown slugs: the service returns null and
 *   this page renders the same neutral "not found" state — no group
 *   details, no existence leak. Metadata is neutral in that case too.
 *   (The service also returns null for expired/cancelled groups, so
 *   those render the same neutral state.)
 */
import type { Metadata } from "next";
import Link from "next/link";
import { ApiError } from "@/shared/errors";
import { getPublicGroupBySlug } from "@/modules/groups/service";
import { getPageActor } from "@/components/actor";
import JoinForm from "@/components/join-form";
import ReportForm from "@/components/report-form";
import ShareButtons from "@/components/share-buttons";
import { EmptyState, LifecycleChip, ProgressBar } from "@/components/ui";
import { formatDate, formatMoneyMinor, paymentPolicyLabel, pricingKindLabel, savingsMinor, visibilityLabel } from "@/components/format";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NEUTRAL_TITLE = "نتفق — مع بعض، أرخص";
const NEUTRAL_DESC = "شراء جماعي بالرابط: اجمع ناس، اتفقوا، اشتروا بسعر أفضل.";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  let group = null;
  try {
    group = await getPublicGroupBySlug(slug);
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

export default async function PublicGroupPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  let group;
  try {
    group = await getPublicGroupBySlug(slug);
  } catch (err) {
    if (err instanceof ApiError) return <NeutralNotFound />;
    throw err;
  }
  if (!group) return <NeutralNotFound />;

  const actor = await getPageActor();
  const savings = savingsMinor(group.referencePriceMinor, group.unitPriceMinor);
  // The service returns a DTO only for PUBLIC_LINK + COLLECTING + ACTIVE
  // groups, so a rendered group is always collecting here. Private,
  // suspended, expired, cancelled, and unknown slugs all return null
  // above and render the same neutral state — no existence leak.

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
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
            <dd className="font-bold">{formatDate(group.collectionDeadline)}</dd>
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

      <div className="mt-4 space-y-4">
        {group.currentOfferVersionId ? (
          <JoinForm
            groupId={group.id}
            offerVersionId={group.currentOfferVersionId}
            pricingKind={group.pricingKind}
            unitPriceMinor={group.unitPriceMinor}
            extraPerUnitMinor={null}
            extraPerParticipantMinor={null}
            minUnits={group.minUnits}
            maxUnits={group.maxUnits}
            signedIn={Boolean(actor?.userId)}
          />
        ) : (
          <div className="card" role="status">
            <p className="text-sm font-bold">الانضمام غير متاح حاليًا.</p>
            <p className="mt-1 text-sm text-muted">تعذّر تحميل بيانات العرض الحالي. حدّث الصفحة وحاول مجددًا.</p>
          </div>
        )}
        <ReportForm groupId={group.id} />
      </div>
    </div>
  );
}
