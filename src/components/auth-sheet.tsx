/**
 * AuthSheet — lightweight authentication presentation (B02 closure §8).
 *
 * A bottom sheet on mobile / centered dialog on desktop, opened from
 * the guest join CTA instead of navigating away immediately. It
 * embeds Clerk's prebuilt <SignIn> with hash routing (the documented
 * embedded usage: no `path`, so Clerk's internal steps — Google
 * redirect, email-code factor — run inside the sheet without
 * fighting the Next router) and `forceRedirectUrl` back to the exact
 * group page, so a guest who signs in here returns directly to the
 * group with their quantity preserved — never to a generic
 * dashboard.
 *
 * Reliable redirect fallback: the sheet ALWAYS offers the full
 * /sign-in page link carrying the same validated `redirect_url`. If
 * the embedded form cannot load (Clerk not configured on this
 * environment, modal blocked, anything else), the fallback is the
 * same sign-in page the guest flow already used — no dead end.
 * Without Clerk keys (local dev, key-less fallback) the embedded
 * form is not rendered at all — <SignIn> outside a <ClerkProvider>
 * throws — and only the fallback link + unavailable note show.
 *
 * The sheet carries no identity, token or personal data: the join
 * intent (group / offer version / quantity) is saved by JoinForm
 * before the sheet opens, exactly as it was before the full-page
 * link. Closing the sheet changes nothing — no reservation is ever
 * created from this component.
 */
"use client";

import Link from "next/link";
import { SignIn } from "@clerk/nextjs";
import { useEffect, useRef } from "react";
import { withRedirectUrl } from "@/lib/safe-redirect";

export default function AuthSheet({
  returnUrl,
  onClose,
}: {
  /** Validated same-origin path back to the group (e.g. `/g/<slug>`). */
  returnUrl: string;
  onClose: () => void;
}) {
  const hasClerkKey = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const fullPageHref = withRedirectUrl("/sign-in", returnUrl);
  const signUpHref = withRedirectUrl("/sign-up", returnUrl);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="تسجيل الدخول"
    >
      <button
        type="button"
        aria-label="إغلاق نافذة تسجيل الدخول"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-black/50"
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-card p-5 shadow-lg outline-none sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold">تسجيل الدخول للانضمام</h2>
            <p className="mt-1 text-sm text-muted">
              سجّل دخولك بحساب Google أو برمز تحقق على بريدك الإلكتروني — وستعود
              إلى هذه المجموعة بنفس الكمية التي اخترتها.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-border text-lg"
          >
            ×
          </button>
        </div>

        <div className="mt-4">
          {hasClerkKey ? (
            <div dir="rtl">
              <SignIn
                routing="hash"
                forceRedirectUrl={returnUrl}
                fallbackRedirectUrl="/account"
                signUpUrl={signUpHref}
              />
            </div>
          ) : (
            <div className="card border-s-4 border-warning bg-warning-soft">
              <p className="text-sm font-bold">تسجيل الدخول غير متاح هنا حاليًا.</p>
              <p className="mt-2 text-sm">
                مزود المصادقة غير مضبوط على هذه البيئة. استخدم رابط صفحة تسجيل
                الدخول الكاملة أدناه — وسيعيدك إلى هذه المجموعة بعد الدخول.
              </p>
            </div>
          )}
        </div>

        <p className="mt-4 text-center text-sm">
          <Link href={fullPageHref} className="font-bold text-primary underline-offset-4 hover:underline">
            فتح صفحة تسجيل الدخول الكاملة
          </Link>
        </p>
        <p className="mt-2 text-center text-sm text-muted">
          لن يُحفظ أي حجز قبل أن تراجع التفاصيل وتؤكدها بنفسك بعد تسجيل الدخول.
        </p>
      </div>
    </div>
  );
}
