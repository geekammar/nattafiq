import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import { arSA } from "@clerk/localizations";
import Link from "next/link";
import AuthHeader from "@/components/auth-header";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_URL ?? "http://localhost:3000"),
  title: "نتفق — مع بعض، أرخص",
  description:
    "نتفق: اجمع ناس عايزين نفس الحاجة، اشتروا مع بعض ووفروا فلوسكم. شراء جماعي بالرابط — بدون دفع مسبق في المجموعات العامة.",
  // Pilot: no public directory / no indexing.
  robots: { index: false, follow: false },
  openGraph: {
    title: "نتفق — مع بعض، أرخص",
    description:
      "شراء جماعي بالرابط: اجمع ناس، اتفقوا، اشتروا بسعر أفضل. بدون دفع مسبق في المجموعات العامة.",
    type: "website",
    locale: "ar_EG",
    images: [{ url: "/brand/social-card.svg", width: 1200, height: 630, alt: "نتفق — مع بعض، أرخص" }],
  },
  twitter: { card: "summary_large_image", title: "نتفق — مع بعض، أرخص" },
  icons: { icon: "/brand/favicon.svg", apple: "/brand/app-icon.svg" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Clerk is the verified provider for B00 staging. Without keys the app
  // still renders its public pages; authenticated routes fail closed
  // server-side instead (see src/middleware.ts and src/infra/auth).
  // arSA is Clerk's Arabic locale (community-maintained, experimental —
  // see docs/ADR-002-auth-clerk.md).
  const hasClerkKey = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
  const body = (
    <body>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-white"
      >
        تخطَّ إلى المحتوى
      </a>
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3">
          <Link href="/" className="flex min-h-[44px] items-center gap-3" aria-label="نتفق — الصفحة الرئيسية">
            {/* Logo icon + ink-navy wordmark. The full logo.svg carries
                white small text on coral (≈2.8:1) — it is preserved as
                supplied but not used as the header mark (see
                docs/CONTRADICTIONS.md C3). */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/logo-icon.svg" alt="" width={40} height={40} className="h-10 w-10 shrink-0" />
            <span className="text-2xl font-bold leading-none text-ink">نتفق</span>
          </Link>
          <nav aria-label="التنقل الرئيسي" className="flex items-center gap-1">
            <a href="#how" className="rounded-md px-3 py-2 text-sm font-medium text-text hover:text-primary">
              كيف يعمل
            </a>
            <a href="#trust" className="rounded-md px-3 py-2 text-sm font-medium text-text hover:text-primary">
              الثقة والأمان
            </a>
            {hasClerkKey ? <AuthHeader /> : null}
          </nav>
        </div>
      </header>
      <main id="main">{children}</main>
      <footer className="border-t border-border bg-card">
        <div className="mx-auto flex max-w-5xl flex-col gap-3 px-4 py-6 text-sm text-muted sm:flex-row sm:items-center sm:justify-between">
          <p>نتفق — مع بعض، أرخص. نسخة تجريبية محدودة.</p>
          <nav aria-label="روابط قانونية" className="flex gap-4">
            <a href="/privacy" className="underline-offset-4 hover:text-primary hover:underline">
              سياسة الخصوصية
            </a>
            <a href="/terms" className="underline-offset-4 hover:text-primary hover:underline">
              شروط الاستخدام
            </a>
          </nav>
        </div>
      </footer>
    </body>
  );
  return (
    <html lang="ar" dir="rtl">
      {hasClerkKey ? (
        <ClerkProvider
          localization={arSA}
          signInUrl="/sign-in"
          signUpUrl="/sign-up"
        >
          {body}
        </ClerkProvider>
      ) : (
        body
      )}
    </html>
  );
}
