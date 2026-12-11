/**
 * /admin/console — founder console.
 *
 * Access requires, in order (same as /admin — preserved, not weakened):
 * 1. A signed-in session (middleware).
 * 2. Clerk step-up re-verification (fresh, default 10-minute window).
 * 3. Membership in the ADMIN_ALLOWLIST.
 * 4. Real MFA verified in this session.
 * 5. A verified, non-suspended account.
 *
 * Shows published groups, reservations, final confirmations, executed
 * orders, completed purchases, groups requiring attention, open
 * reports, overdue fulfillment, and cohort-based conversion metrics
 * (from product_events + current state). Counts only — no PII.
 */
import { redirect } from "next/navigation";
import Link from "next/link";
import { ApiError } from "@/shared/errors";
import { AuthNotConfigured, getAuthAdapter } from "@/infra/auth";
import { requireClerkAdminStepUp } from "@/infra/auth/clerk";
import { getFounderConsole } from "@/modules/analytics/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function AuthUnavailable() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">وحدة تحكم المؤسس</h1>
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
      <h1 className="text-3xl">وحدة تحكم المؤسس</h1>
      <div className="card mt-6 border-s-4 border-danger bg-danger-soft">
        <p className="text-sm font-bold">الوصول مرفوض.</p>
        <p className="mt-2 text-sm">{message}</p>
      </div>
    </div>
  );
}

export default async function FounderConsolePage() {
  try {
    await requireClerkAdminStepUp();
  } catch (err) {
    if (err instanceof AuthNotConfigured) return <AuthUnavailable />;
    throw err;
  }

  const adapter = getAuthAdapter();
  let actor;
  try {
    actor = await adapter.getActor(new Request("http://localhost/admin/console"));
  } catch (err) {
    if (err instanceof AuthNotConfigured) return <AuthUnavailable />;
    throw err;
  }
  if (!actor.userId) redirect("/sign-in");

  actor.adminReverifiedAt = new Date();

  try {
    adapter.requireAdmin(actor);
  } catch (err) {
    if (err instanceof ApiError) return <Forbidden message={err.message} />;
    throw err;
  }

  let consoleData: Awaited<ReturnType<typeof getFounderConsole>> | null = null;
  try {
    consoleData = await getFounderConsole();
  } catch {
    consoleData = null;
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">وحدة تحكم المؤسس</h1>
      <p className="mt-2 text-sm text-muted">
        <Link href="/admin" className="underline">
          العودة إلى الإدارة
        </Link>
        {" — "}
        <Link href="/admin/reports" className="underline">
          بلاغات الإساءة
        </Link>
      </p>
      {consoleData === null ? (
        <div className="card mt-6">
          <p className="text-sm text-muted">وحدة التحكم غير متاحة حاليًا. حاول لاحقًا.</p>
        </div>
      ) : (
        <>
          <section aria-labelledby="console-counts-heading" className="card mt-6">
            <h2 id="console-counts-heading" className="text-xl">الأعداد</h2>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div><dt className="text-muted">مجموعات منشورة</dt><dd className="text-xl font-bold" dir="ltr">{consoleData.publishedGroups}</dd></div>
              <div><dt className="text-muted">حجوزات</dt><dd className="text-xl font-bold" dir="ltr">{consoleData.reservations}</dd></div>
              <div><dt className="text-muted">تأكيدات نهائية</dt><dd className="text-xl font-bold" dir="ltr">{consoleData.finalConfirmations}</dd></div>
              <div><dt className="text-muted">طلبات منفذة</dt><dd className="text-xl font-bold" dir="ltr">{consoleData.executedOrders}</dd></div>
              <div><dt className="text-muted">مجموعات مكتملة</dt><dd className="text-xl font-bold" dir="ltr">{consoleData.completedPurchases}</dd></div>
              <div><dt className="text-muted">تحتاج انتباهًا</dt><dd className="text-xl font-bold" dir="ltr">{consoleData.groupsRequiringAttention}</dd></div>
              <div><dt className="text-muted">بلاغات مفتوحة</dt><dd className="text-xl font-bold" dir="ltr">{consoleData.openReports}</dd></div>
              <div><dt className="text-muted">تسليم متأخر</dt><dd className="text-xl font-bold" dir="ltr">{consoleData.overdueFulfillment}</dd></div>
            </dl>
          </section>

          <section aria-labelledby="console-cohorts-heading" className="card mt-6">
            <h2 id="console-cohorts-heading" className="text-xl">التحويل حسب شهر الإنشاء</h2>
            <p className="mt-2 text-sm text-muted">
              مجموعات تحتاج انتباهًا (تأكيدات غير كافية، جولات تنتهي قريبًا،
              تسليم متأخر):{" "}
              <span className="font-bold" dir="ltr">{consoleData.groupsRequiringAttention}</span>
            </p>
            {consoleData.conversionByCohort.length === 0 ? (
              <p className="mt-3 text-sm text-muted">لا توجد مجموعات بعد.</p>
            ) : (
              <table className="mt-3 w-full text-sm">
                <thead>
                  <tr className="text-start text-muted">
                    <th className="py-1 text-start">الشهر</th>
                    <th className="py-1">منشورة</th>
                    <th className="py-1">حجوزات</th>
                    <th className="py-1">تأكيدات</th>
                    <th className="py-1">منفذة</th>
                    <th className="py-1">مكتملة</th>
                  </tr>
                </thead>
                <tbody>
                  {consoleData.conversionByCohort.map((row) => (
                    <tr key={row.cohort} className="border-t">
                      <td className="py-1" dir="ltr">{row.cohort}</td>
                      <td className="py-1 text-center" dir="ltr">{row.groupsPublished}</td>
                      <td className="py-1 text-center" dir="ltr">{row.reservations}</td>
                      <td className="py-1 text-center" dir="ltr">{row.confirmations}</td>
                      <td className="py-1 text-center" dir="ltr">{row.ordersExecuted}</td>
                      <td className="py-1 text-center" dir="ltr">{row.groupsCompleted}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </div>
  );
}
