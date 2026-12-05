/**
 * Sign-in page — Clerk prebuilt component (Arabic UI via arSA locale).
 * The optional `redirect_url` query param is validated as a same-origin
 * relative path before it is used as the post-sign-in destination.
 */
import { SignIn } from "@clerk/nextjs";
import { getSafeReturnUrl, withRedirectUrl } from "@/lib/safe-redirect";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect_url?: string | string[] }>;
}) {
  const params = await searchParams;
  const returnUrl = getSafeReturnUrl(params.redirect_url);
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) {
    return (
      <div className="mx-auto max-w-md px-4 py-10">
        <h1 className="text-2xl font-bold">تسجيل الدخول</h1>
        <div className="card mt-6 border-s-4 border-warning bg-warning-soft">
          <p className="text-sm font-bold">تسجيل الدخول غير متاح حاليًا.</p>
          <p className="mt-2 text-sm">مزود المصادقة غير مضبوط على هذه البيئة.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-4 py-10">
      <h1 className="text-2xl font-bold">تسجيل الدخول</h1>
      <p className="mt-2 text-sm text-muted">
        سجّل دخولك بحساب Google أو برمز تحقق على بريدك الإلكتروني.
      </p>
      <div className="mt-6 w-full" dir="rtl">
        <SignIn
          forceRedirectUrl={returnUrl}
          fallbackRedirectUrl="/account"
          // A new guest who taps "create an account" inside Clerk must
          // not lose the group they came from: the sign-up page gets
          // the same validated return URL (frictionless auth §8).
          signUpUrl={withRedirectUrl("/sign-up", returnUrl)}
        />
      </div>
    </div>
  );
}
