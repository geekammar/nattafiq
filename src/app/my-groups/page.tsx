/**
 * /my-groups — organizer + participant summaries, exception-first:
 * groups needing action now (pending approvals, waitlisted members,
 * expiring soon) are listed first with their counts.
 */
import { redirect } from "next/navigation";
import Link from "next/link";
import { ApiError } from "@/shared/errors";
import { getPageActor } from "@/components/actor";
import { listMyGroups } from "@/modules/groups/service";
import { listParticipants as listRoster } from "@/modules/participation/service";
import { EmptyState, ErrorBox, LifecycleChip, ParticipationChip } from "@/components/ui";
import { formatDate } from "@/components/format";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function MyGroupsPage() {
  const actor = await getPageActor();
  if (actor === null) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">مجموعاتي</h1>
        <div className="mt-6">
          <ErrorBox title="تسجيل الدخول غير متاح حاليًا." message="مزود المصادقة غير مضبوط على هذه البيئة. حاول لاحقًا." />
        </div>
      </div>
    );
  }
  if (!actor.userId) redirect("/sign-in");

  let groups;
  try {
    groups = await listMyGroups(actor, { limit: 50, cursor: null });
  } catch (err) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">مجموعاتي</h1>
        <div className="mt-6">
          <ErrorBox
            title="تعذّر تحميل مجموعاتك."
            message={err instanceof ApiError ? err.message : "حاول مجددًا لاحقًا."}
          />
        </div>
      </div>
    );
  }

  // Exception-first: for owned groups, count pending approvals and
  // waitlisted members via the owner roster, and flag expiring-soon.
  const exceptions = new Map<string, { pending: number; waitlisted: number; expiringSoon: boolean }>();
  await Promise.all(
    groups.data
      .filter((g) => g.role === "OWNER" && g.lifecycle === "COLLECTING")
      .map(async (g) => {
        try {
          const roster = await listRoster(actor, g.id, { limit: 50, cursor: null });
          const pending = roster.data.filter((r) => r.state === "PENDING_APPROVAL").length;
          const waitlisted = roster.data.filter((r) => r.state === "WAITLISTED").length;
          const expiringSoon =
            new Date(g.collectionDeadline).getTime() - Date.now() < 48 * 60 * 60 * 1000;
          exceptions.set(g.id, { pending, waitlisted, expiringSoon });
        } catch {
          exceptions.set(g.id, { pending: 0, waitlisted: 0, expiringSoon: false });
        }
      }),
  );

  const sorted = [...groups.data].sort((a, b) => {
    const score = (g: typeof a) => {
      const e = exceptions.get(g.id);
      return (e?.pending ?? 0) * 10 + (e?.waitlisted ?? 0) * 5 + (e?.expiringSoon ? 3 : 0);
    };
    return score(b) - score(a) || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl">مجموعاتي</h1>
        <Link href="/groups/new" className="btn-primary">
          أنشئ مجموعة
        </Link>
      </div>

      {sorted.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="لا توجد مجموعات بعد"
            description="أنشئ أول مجموعة وشارك رابطها، أو انضم إلى مجموعة عبر رابط وصل إليك."
            action={
              <Link href="/groups/new" className="btn-primary">
                أنشئ مجموعة
              </Link>
            }
          />
        </div>
      ) : (
        <ul className="mt-6 space-y-4">
          {sorted.map((g) => {
            const e = exceptions.get(g.id);
            const needsAction = (e?.pending ?? 0) > 0 || (e?.waitlisted ?? 0) > 0 || e?.expiringSoon;
            return (
              <li key={g.id} className={`card ${needsAction ? "border-s-4 border-warning" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <LifecycleChip lifecycle={g.lifecycle} moderation={g.moderation} />
                  <span className="chip bg-subtle text-muted">{g.role === "OWNER" ? "منظم" : "مشارك"}</span>
                </div>
                <Link href={g.role === "OWNER" ? `/my-groups/${g.id}` : `/g/${g.slug}`} className="mt-3 block min-h-0">
                  <h2 className="text-xl hover:text-primary hover:underline">{g.title}</h2>
                </Link>
                {needsAction && e ? (
                  <ul className="mt-2 space-y-1 text-sm font-bold text-warning">
                    {e.pending > 0 ? <li>بانتظار موافقتك: {e.pending} طلب انضمام</li> : null}
                    {e.waitlisted > 0 ? <li>في قائمة الانتظار: {e.waitlisted} مشارك</li> : null}
                    {e.expiringSoon ? <li>ينتهي التجميع قريبًا: {formatDate(g.collectionDeadline)} (بتوقيت القاهرة)</li> : null}
                  </ul>
                ) : null}
                <p className="mt-2 text-sm text-muted">
                  {g.reservedUnits} من {g.minUnits} وحدة — ينتهي {formatDate(g.collectionDeadline)} (بتوقيت القاهرة)
                </p>
                {g.myParticipationState ? (
                  <p className="mt-2">
                    <ParticipationChip state={g.myParticipationState} />
                  </p>
                ) : null}
                <div className="mt-3">
                  {g.role === "OWNER" ? (
                    <a href={`/my-groups/${g.id}`} className="btn-secondary w-full">
                      لوحة المنظم
                    </a>
                  ) : (
                    <a href={`/g/${g.slug}`} className="btn-secondary w-full">
                      عرض المجموعة
                    </a>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {groups.page.nextCursor ? (
        <p className="mt-4 text-sm text-muted">توجد مجموعات أكثر — اعرض المزيد من القائمة الكاملة لاحقًا.</p>
      ) : null}
    </div>
  );
}
