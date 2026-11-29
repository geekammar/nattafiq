/**
 * Header auth controls (client component — Clerk's <SignedIn>,
 * <SignedOut>, <SignInButton>, <SignUpButton> and <UserButton>).
 * Rendered only when Clerk keys are configured; the header falls back
 * to plain navigation otherwise.
 */
"use client";

import { SignedIn, SignedOut, SignInButton, SignUpButton, UserButton } from "@clerk/nextjs";

export default function AuthHeader() {
  return (
    <div className="flex items-center gap-2">
      <SignedOut>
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
      </SignedOut>
      <SignedIn>
        <a href="/account" className="rounded-md px-3 py-2 text-sm font-medium text-text hover:text-primary">
          حسابي
        </a>
        <UserButton />
      </SignedIn>
    </div>
  );
}
