/**
 * Header auth controls (client component — Clerk's <Show>,
 * <SignInButton>, <SignUpButton> and <UserButton>).
 * Rendered only when Clerk keys are configured; the header falls back
 * to plain navigation otherwise.
 *
 * Note: @clerk/nextjs 7 (Clerk Core 3) removed <SignedIn>/<SignedOut>/
 * <Protect> — the replacement is <Show when="signed-in" | "signed-out">.
 * Using the removed components throws at prerender time.
 */
"use client";

import { Show, SignInButton, SignUpButton, UserButton } from "@clerk/nextjs";

export default function AuthHeader() {
  return (
    <div className="flex items-center gap-2">
      <Show when="signed-out">
        <SignInButton mode="modal">
          <button type="button" className="min-h-[44px] rounded-md px-3 py-2 text-sm font-medium text-text hover:text-primary">
            تسجيل الدخول
          </button>
        </SignInButton>
        <SignUpButton mode="modal">
          <button type="button" className="min-h-[44px] rounded-md bg-primary px-3 py-2 text-sm font-medium text-white">
            إنشاء حساب
          </button>
        </SignUpButton>
      </Show>
      <Show when="signed-in">
        <a href="/account" className="rounded-md px-3 py-2 text-sm font-medium text-text hover:text-primary">
          حسابي
        </a>
        {/* Sign-out destination is Clerk's default ("/"); the
            deterministic part of the B02f round-2 sign-out fix lives
            in PwaSignOutCleaner (hard reload after sign-out), because
            this Clerk version exposes no afterSignOutUrl prop on
            <UserButton />. */}
        <UserButton />
      </Show>
    </div>
  );
}
