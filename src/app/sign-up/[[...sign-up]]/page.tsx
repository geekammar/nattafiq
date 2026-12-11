/**
 * Sign-up page — Clerk prebuilt component (Arabic UI via arSA locale).
 * The optional `redirect_url` query param is validated as a same-origin
 * relative path before it is used as the post-sign-up destination.
 */
import { SignUp } from "@clerk/nextjs";
import { getSafeReturnUrl, withRedirectUrl } from "@/lib/safe-redirect";

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect_url?: string | string[] }>;
}) {
  const params = await searchParams;
  const returnUrl = getSafeReturnUrl(params.redirect_url);
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) {
    return (
      <div className="mx-auto max-w-md px-4 py-10">
        <h1 className="text-2xl font-bold">إنشاء حساب</h1>
        <div className="card mt-6 border-s-4 border-warning bg-warning-soft">
          <p className="text-sm font-bold">إنشاء الحساب غير متاح حاليًا.</p>
          <p className="mt-2 text-sm">مزود المصادقة غير مضبوط على هذه البيئة.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-4 py-10">
      <h1 className="text-2xl font-bold">إنشاء حساب</h1>
      <p className="mt-2 text-sm text-muted">
        أنشئ حسابك بحساب Google أو ببريدك الإلكتروني ورمز تحقق.
      </p>
      <div className="mt-6 w-full" dir="rtl">
        <SignUp
          forceRedirectUrl={returnUrl}
          fallbackRedirectUrl="/account"
          // A returning user who taps "sign in" inside Clerk must not
          // lose the group they came from (frictionless auth §8).
          signInUrl={withRedirectUrl("/sign-in", returnUrl)}
        />
      </div>
    </div>
  );
}
