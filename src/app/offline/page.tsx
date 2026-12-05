/**
 * /offline — branded offline fallback page (PWA, B02 workstream C).
 *
 * Served by the service worker when a navigation fails offline. It is
 * a static, public page: it contains NO group data, NO prices, NO
 * reservation state, and it never implies any transaction succeeded.
 * It offers a retry and a link home. This is the ONLY document the
 * service worker may cache or serve from cache.
 */
import type { Metadata } from "next";
import Link from "next/link";
import OfflineRetry from "@/components/offline-retry";

export const metadata: Metadata = {
  title: "غير متصل — نتفق",
  description: "لا يوجد اتصال بالإنترنت حاليًا.",
  robots: { index: false, follow: false },
};

export default function OfflinePage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/logo-icon.svg" alt="" width={64} height={64} className="mx-auto h-16 w-16" />
      <h1 className="mt-6 text-3xl">أنت غير متصل بالإنترنت</h1>
      <p className="mt-3 text-base text-muted">
        تعذّر تحميل الصفحة لأن الاتصال انقطع. تحقّق من اتصالك ثم حاول مجددًا.
      </p>
      <p className="mt-2 text-sm font-bold text-ink">
        لم يتم تنفيذ أي عملية أثناء انقطاع الاتصال — لا حجز ولا دفع ولا تأكيد.
      </p>
      <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
        <OfflineRetry />
        <Link href="/" className="btn-secondary">
          العودة إلى الرئيسية
        </Link>
      </div>
    </div>
  );
}
