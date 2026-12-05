/**
 * /admin — admin-only foundation page.
 *
 * Access requires, in order:
 * 1. A signed-in session (middleware).
 * 2. Clerk step-up re-verification (fresh, default 10-minute window).
 * 3. Membership in the ADMIN_ALLOWLIST (local allowlist, out-of-band).
 * 4. Real MFA verified in this session.
 * 5. A verified, non-suspended account.
 *
 * The "sign out everywhere" action revokes all Clerk sessions of the
 * admin and returns to the sign-in page.
 */
import { redirect } from "next/navigation";
import Link from "next/link";
import { ApiError } from "@/shared/errors";
import { AuthNotConfigured, getAuthAdapter } from "@/infra/auth";
import { requireClerkAdminStepUp } from "@/infra/auth/clerk";
import { countOpenReports } from "@/modules/trust/service";
import { getFounderSummary } from "@/modules/analytics/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function revokeAllSessions() {
  "use server";
  const adapter = getAuthAdapter();
  const actor = await adapter.getActor(new Request("http://localhost/admin"));
  if (!actor.userId) redirect("/sign-in");
  await adapter.revokeSessions(actor.authSubject);
  redirect("/sign-in");
}

function AuthUnavailable() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">الإدارة</h1>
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
      <h1 className="text-3xl">الإدارة</h1>
      <div className="card mt-6 border-s-4 border-danger bg-danger-soft">
        <p className="text-sm font-bold">الوصول مرفوض.</p>
        <p className="mt-2 text-sm">{message}</p>
      </div>
    </div>
  );
}

export default async function AdminPage() {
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
    actor = await adapter.getActor(new Request("http://localhost/admin"));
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

  // Founder summary (counts only, no PII). getFounderSummary takes no
  // actor by design — admin access was already enforced above
  // (step-up + requireAdmin), and this page is the only caller.
  let summary: Awaited<ReturnType<typeof getFounderSummary>> | null = null;
  let openReports: number | null = null;
  try {
    summary = await getFounderSummary();
    openReports = await countOpenReports(actor);
  } catch {
    summary = null;
    openReports = null;
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">الإدارة</h1>
      <div className="card mt-6 space-y-3 text-sm leading-relaxed">
        <p>
          <span className="font-bold">المسؤول: </span>
          {actor.displayName ?? "—"}
        </p>
        <p>
          <span className="font-bold">المعرّف الداخلي: </span>
          <code dir="ltr">{actor.userId}</code>
        </p>
        <p>
          <span className="font-bold">تحقق بخطوتين في هذه الجلسة: </span>
          {actor.mfaVerified ? "نعم" : "لا"}
        </p>
        <p>
          <span className="font-bold">أُعيد التحقق قبل الدخول: </span>نعم (إعادة تحقق
          صارمة عبر Clerk)
        </p>
        <p className="text-muted">
          هذه صفحة أساس فقط — لا توجد إجراءات إدارية على بيانات المنتج في
          B00.
        </p>
        <form action={revokeAllSessions}>
          <button type="submit" className="rounded-md border border-danger px-4 py-2 text-sm font-medium text-danger">
            تسجيل الخروج من كل الجلسات
          </button>
        </form>
      </div>

      <section aria-labelledby="admin-summary-heading" className="card mt-6 space-y-3 text-sm leading-relaxed">
        <h2 id="admin-summary-heading" className="text-xl">ملخص المؤسس</h2>
        {summary === null || openReports === null ? (
          <p className="text-muted">الملخص غير متاح حاليًا. حاول لاحقًا.</p>
        ) : (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <dt className="text-muted">مجموعات منشأة</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.groupsCreated}</dd>
            </div>
            <div>
              <dt className="text-muted">مجموعات منشورة</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.groupsPublished}</dd>
            </div>
            <div>
              <dt className="text-muted">حجوزات</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.reservationsCreated}</dd>
            </div>
            <div>
              <dt className="text-muted">حجوزات ملغاة</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.reservationsCancelled}</dd>
            </div>
            <div>
              <dt className="text-muted">نوايا مشاركة</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.shareIntents}</dd>
            </div>
            <div>
              <dt className="text-muted">بلاغات</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.reportsCreated}</dd>
            </div>
            <div>
              <dt className="text-muted">مجموعات موقوفة</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.groupsSuspended}</dd>
            </div>
            <div>
              <dt className="text-muted">بلاغات مفتوحة</dt>
              <dd className="text-xl font-bold" dir="ltr">{openReports}</dd>
            </div>
            <div>
              <dt className="text-muted">مشاهدات مجموعات (قمع)</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.funnelGroupViews}</dd>
            </div>
            <div>
              <dt className="text-muted">نوايا انضمام (قمع)</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.funnelJoinIntents}</dd>
            </div>
            <div>
              <dt className="text-muted">بدء مصادقة (قمع)</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.funnelAuthStarted}</dd>
            </div>
            <div>
              <dt className="text-muted">إكمال مصادقة (قمع)</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.funnelAuthCompleted}</dd>
            </div>
            <div>
              <dt className="text-muted">حجوزات مكتملة (قمع)</dt>
              <dd className="text-xl font-bold" dir="ltr">{summary.funnelReservationsCompleted}</dd>
            </div>
          </dl>
        )}
        <p className="text-muted">
          أعداد القمع تحافظ على الخصوصية: أحداث بلا بيانات شخصية (اسم الحدث +
          المجموعة فقط؛ الفاعل باسم مستعار). اكتمال الحجز يُقاس من حدث
          `reservation_created` على الخادم، لا من العميل.
        </p>
        <p>
          <Link href="/admin/reports" className="btn btn-secondary">
            قائمة بلاغات الإساءة
            {openReports !== null ? ` (${openReports} مفتوحة)` : ""}
          </Link>{" "}
          <Link href="/admin/console" className="btn btn-secondary">
            وحدة تحكم المؤسس
          </Link>
        </p>
      </section>
    </div>
  );
}
