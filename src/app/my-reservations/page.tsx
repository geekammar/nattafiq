/**
 * /my-reservations — participant's own participations, exception-first:
 * items needing action (new offer to accept, waitlisted, pending) first.
 *
 * Lists via listMyParticipations (service) — the actor's own rows only.
 */
import { redirect } from "next/navigation";
import Link from "next/link";
import { ApiError } from "@/shared/errors";
import type { MyParticipationSummary } from "@/shared/contracts";
import { getPageActor } from "@/components/actor";
import { listMyParticipations } from "@/modules/participation/service";
import { EmptyState, ErrorBox, ParticipationChip } from "@/components/ui";
import { formatDate } from "@/components/format";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function MyReservationsPage() {
  const actor = await getPageActor();
  if (actor === null) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">حجوزاتي</h1>
        <div className="mt-6">
          <ErrorBox title="تسجيل الدخول غير متاح حاليًا." message="مزود المصادقة غير مضبوط على هذه البيئة. حاول لاحقًا." />
        </div>
      </div>
    );
  }
  if (!actor.userId) redirect("/sign-in");

  let rows: MyParticipationSummary[];
  try {
    rows = await listMyParticipations(actor);
  } catch (err) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">حجوزاتي</h1>
        <div className="mt-6">
          <ErrorBox
            title="تعذّر تحميل حجوزاتك."
            message={err instanceof ApiError ? err.message : "حاول مجددًا لاحقًا."}
          />
        </div>
      </div>
    );
  }

  const needsAction = (r: MyParticipationSummary) =>
    r.state === "PENDING_APPROVAL" ||
    r.state === "WAITLISTED" ||
    (r.acceptedOfferVersionId !== null &&
      r.currentOfferVersionId !== null &&
      r.acceptedOfferVersionId !== r.currentOfferVersionId) ||
    (r.acceptedOfferVersionId === null && ["INTERESTED", "RESERVED"].includes(r.state));
  const sorted = [...rows].sort((a, b) => Number(needsAction(b)) - Number(needsAction(a)));

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">حجوزاتي</h1>
      {sorted.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="لا توجد حجوزات بعد"
            description="انضم إلى مجموعة عبر رابط وصل إليك، وستظهر حجوزاتك هنا."
            action={
              <Link href="/" className="btn-primary">
                الصفحة الرئيسية
              </Link>
            }
          />
        </div>
      ) : (
        <ul className="mt-6 space-y-4">
          {sorted.map((r) => (
            <li key={r.id} className={`card ${needsAction(r) ? "border-s-4 border-warning" : ""}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <ParticipationChip state={r.state} />
                <span className="text-sm text-muted">{formatDate(r.createdAt)}</span>
              </div>
              <Link href={`/my-reservations/${r.id}`} className="mt-3 block min-h-0">
                <h2 className="text-xl hover:text-primary hover:underline">
                  {r.groupTitle ?? "مجموعة"}
                </h2>
              </Link>
              <p className="mt-1 text-sm text-muted">
                الكمية: {r.quantity} وحدة — ينتهي التجميع {formatDate(r.collectionDeadline)} (بتوقيت القاهرة)
              </p>
              {needsAction(r) ? (
                <p className="mt-2 text-sm font-bold text-warning">
                  {r.state === "PENDING_APPROVAL"
                    ? "طلبك بانتظار موافقة المنظم."
                    : r.state === "WAITLISTED"
                      ? "أنت في قائمة الانتظار."
                      : "يوجد عرض جديد يحتاج قبولك."}
                </p>
              ) : null}
              <div className="mt-3 flex gap-2">
                <a href={`/my-reservations/${r.id}`} className="btn-secondary flex-1">
                  التفاصيل
                </a>
                <a href={`/g/${r.groupSlug}`} className="btn-secondary flex-1">
                  صفحة المجموعة
                </a>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
