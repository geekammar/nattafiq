/**
 * /admin/reports — admin abuse-report queue.
 *
 * Access gating mirrors /admin/page.tsx exactly, in the same order:
 * 1. Clerk step-up re-verification (fresh, default 10-minute window).
 * 2. Signed-in session (middleware + redirect).
 * 3. requireAdmin: verified + non-suspended + allowlisted + real MFA
 *    + re-verification ≤ 30 min.
 *
 * The queue itself lists minimal fields only — the reporter identity
 * is never exposed (adminReportDtoSchema has no reporter field).
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { ApiError } from "@/shared/errors";
import { AuthNotConfigured, getAuthAdapter } from "@/infra/auth";
import { requireClerkAdminStepUp } from "@/infra/auth/clerk";
import { listReports } from "@/modules/trust/service";
import { formatDate } from "@/components/format";
import ReviewReportForm from "./review-form";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATE_FILTERS = [
  { value: undefined, label: "الكل" },
  { value: "OPEN", label: "مفتوحة" },
  { value: "REVIEWING", label: "قيد المراجعة" },
  { value: "RESOLVED", label: "تمت المعالجة" },
  { value: "DISMISSED", label: "مرفوضة" },
] as const;

const STATE_LABELS: Record<string, string> = {
  OPEN: "مفتوحة",
  REVIEWING: "قيد المراجعة",
  RESOLVED: "تمت المعالجة",
  DISMISSED: "مرفوضة",
};

function AuthUnavailable() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">بلاغات الإساءة</h1>
      <div className="card mt-6 border-s-4 border-warning bg-warning-soft">
        <p className="text-sm font-bold">لوحة الإدارة غير متاحة حاليًا.</p>
        <p className="mt-2 text-sm">مزود المصادقة غير مضبوط على هذه البيئة. حاول لاحقًا.</p>
      </div>
    </div>
  );
}

function Forbidden({ message }: { message: string }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">بلاغات الإساءة</h1>
      <div className="card mt-6 border-s-4 border-danger bg-danger-soft">
        <p className="text-sm font-bold">الوصول مرفوض.</p>
        <p className="mt-2 text-sm">{message}</p>
      </div>
    </div>
  );
}

export default async function AdminReportsPage({
  searchParams,
}: {
  searchParams?: Promise<{ state?: string }>;
}) {
  try {
    // Step-up first: Clerk enforces a fresh re-verification.
    await requireClerkAdminStepUp();
  } catch (err) {
    if (err instanceof AuthNotConfigured) return <AuthUnavailable />;
    throw err;
  }

  const adapter = getAuthAdapter();
  let actor;
  try {
    actor = await adapter.getActor(new Request("http://localhost/admin/reports"));
  } catch (err) {
    if (err instanceof AuthNotConfigured) return <AuthUnavailable />;
    throw err;
  }
  if (!actor.userId) redirect("/sign-in");

  // Step-up already succeeded above, so the re-verification is fresh
  // as of now; the adapter's 30-minute window then applies from here.
  actor.adminReverifiedAt = new Date();

  try {
    adapter.requireAdmin(actor);
  } catch (err) {
    if (err instanceof ApiError) return <Forbidden message={err.message} />;
    throw err;
  }

  const sp = (await searchParams) ?? {};
  const stateFilter = STATE_FILTERS.some((f) => f.value === sp.state)
    ? sp.state
    : undefined;

  let reports;
  try {
    reports = await listReports(actor, { limit: 20, cursor: null }, stateFilter);
  } catch {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">بلاغات الإساءة</h1>
        <div className="card mt-6 border-s-4 border-warning bg-warning-soft">
          <p className="text-sm font-bold">تعذّر تحميل قائمة البلاغات حاليًا.</p>
          <p className="mt-2 text-sm">حاول لاحقًا.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">بلاغات الإساءة</h1>
      <p className="mt-2 text-sm text-muted">
        <Link href="/admin" className="text-primary underline">
          ← الإدارة
        </Link>
      </p>

      <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="تصفية حسب الحالة">
        {STATE_FILTERS.map((f) => (
          <Link
            key={f.value ?? "all"}
            href={f.value ? `/admin/reports?state=${f.value}` : "/admin/reports"}
            aria-current={stateFilter === f.value ? "true" : undefined}
            className={`btn ${stateFilter === f.value ? "btn-primary" : "btn-secondary"}`}
          >
            {f.label}
          </Link>
        ))}
      </div>

      {reports.data.length === 0 ? (
        <div className="card mt-6 text-sm">لا توجد بلاغات بهذه الحالة.</div>
      ) : (
        <ul className="mt-6 space-y-4">
          {reports.data.map((report) => (
            <li key={report.id} className="card space-y-3 text-sm leading-relaxed">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold">{report.reasonCode}</span>
                <span className="chip bg-subtle">{STATE_LABELS[report.state] ?? report.state}</span>
              </div>
              <p>
                <span className="font-bold">المجموعة: </span>
                <code dir="ltr">{report.groupSlug ?? report.groupId}</code>
              </p>
              {report.details ? (
                <p>
                  <span className="font-bold">التفاصيل: </span>
                  {report.details}
                </p>
              ) : null}
              <p className="text-muted">
                <time dateTime={report.createdAt}>
                  {formatDate(report.createdAt)}
                </time>
                {report.resolvedAt ? (
                  <>
                    {" — "}
                    {report.resolution === "RESOLVED" ? "تمت المعالجة" : "مرفوضة"}
                  </>
                ) : null}
              </p>
              {report.state === "OPEN" || report.state === "REVIEWING" ? (
                <ReviewReportForm reportId={report.id} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
