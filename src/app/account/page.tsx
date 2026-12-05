/**
 * /account — proves session-based actor resolution and verified
 * identity mapping: the Clerk session is resolved server-side and
 * mapped to the internal `users` row (issuer "clerk", auth_subject =
 * Clerk user id). Unauthenticated visitors are redirected to /sign-in
 * by the middleware; unverified accounts see a verification prompt.
 */
import { redirect } from "next/navigation";
import { ApiError } from "@/shared/errors";
import { getAuthAdapter } from "@/infra/auth";
import { getPageActor } from "@/components/actor";
import InstallButton from "@/components/install-button";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function AuthUnavailable() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">حسابي</h1>
      <div className="card mt-6 border-s-4 border-warning bg-warning-soft">
        <p className="text-sm font-bold">تسجيل الدخول غير متاح حاليًا.</p>
        <p className="mt-2 text-sm">مزود المصادقة غير مضبوط على هذه البيئة. حاول لاحقًا.</p>
      </div>
    </div>
  );
}

export default async function AccountPage() {
  // Resolve the actor from the incoming request headers (getPageActor),
  // like every other B01 page: the Clerk adapter resolves the session
  // from its own cookies, and the dev-fixture adapter reads the
  // x-dev-fixture header. The previous code built a synthetic request
  // with no headers, so fixture-authenticated page loads always saw a
  // visitor and redirected to /sign-in (found by the B02 PWA e2e).
  const actor = await getPageActor();
  if (actor === null) return <AuthUnavailable />;
  if (!actor.userId) redirect("/sign-in");
  if (!actor.verified) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">حسابي</h1>
        <div className="card mt-6 border-s-4 border-warning bg-warning-soft">
          <p className="text-sm font-bold">برجاء تأكيد بريدك الإلكتروني.</p>
          <p className="mt-2 text-sm">
            أرسلنا رمز تحقق إلى بريدك. أكّد بريدك لتفعيل حسابك بالكامل.
          </p>
        </div>
      </div>
    );
  }
  try {
    getAuthAdapter().requireVerified(actor);
  } catch (err) {
    if (err instanceof ApiError) {
      return (
        <div className="mx-auto max-w-3xl px-4 py-8">
          <h1 className="text-3xl">حسابي</h1>
          <div className="card mt-6 border-s-4 border-danger bg-danger-soft">
            <p className="text-sm font-bold">لا يمكن عرض الحساب.</p>
            <p className="mt-2 text-sm">{err.message}</p>
          </div>
        </div>
      );
    }
    throw err;
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">حسابي</h1>
      <div className="card mt-6 space-y-3 text-sm leading-relaxed">
        <p>
          <span className="font-bold">الاسم: </span>
          {actor.displayName ?? "—"}
        </p>
        <p>
          <span className="font-bold">المعرّف الداخلي: </span>
          <code dir="ltr">{actor.userId}</code>
        </p>
        <p>
          <span className="font-bold">مزوّد الهوية: </span>
          <code dir="ltr">{actor.issuer}</code>
        </p>
        <p>
          <span className="font-bold">البريد مؤكّد: </span>
          {actor.verified ? "نعم" : "لا"}
        </p>
        <p>
          <span className="font-bold">تحقق بخطوتين في هذه الجلسة: </span>
          {actor.mfaVerified ? "نعم" : "لا"}
        </p>
        <p className="text-muted">
          هويتك الداخلية مربوطة بحساب تسجيل الدخول (Clerk) وليست بالبريد
          الإلكتروني — تغيير البريد لا يغيّر حسابك.
        </p>
      </div>
      <div className="card mt-6 space-y-3">
        <h2 className="text-xl">التطبيق على جهازك</h2>
        <p className="text-sm text-muted">
          ثبّت نتفق على شاشتك الرئيسية لوصول أسرع. التثبيت اختياري — كل شيء يعمل من المتصفح بدون تثبيت.
        </p>
        <InstallButton />
      </div>
    </div>
  );
}
