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
import { ApiError } from "@/shared/errors";
import { AuthNotConfigured, getAuthAdapter } from "@/infra/auth";
import { requireClerkAdminStepUp } from "@/infra/auth/clerk";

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
    </div>
  );
}
