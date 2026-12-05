/**
 * /notifications — the user's own in-app notification center.
 *
 * Server-rendered from listNotifications (user-scoped server-side).
 * Shows the unread badge state, the list with mark-read actions, and
 * the Web Push opt-in (PushPreferences — never prompts on load).
 */
import { redirect } from "next/navigation";
import { ApiError } from "@/shared/errors";
import { getPageActor } from "@/components/actor";
import { listNotifications } from "@/modules/notifications/service";
import NotificationList from "@/components/notification-list";
import PushPreferences from "@/components/push-preferences";
import { ErrorBox } from "@/components/ui";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function NotificationsPage() {
  const actor = await getPageActor();
  if (actor === null) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">الإشعارات</h1>
        <div className="mt-6">
          <ErrorBox title="تسجيل الدخول غير متاح حاليًا." message="مزود المصادقة غير مضبوط على هذه البيئة. حاول لاحقًا." />
        </div>
      </div>
    );
  }
  if (!actor.userId) redirect("/sign-in");

  let result;
  try {
    result = await listNotifications(actor, { limit: 20, cursor: null });
  } catch (err) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">الإشعارات</h1>
        <div className="mt-6">
          <ErrorBox
            title="تعذّر تحميل الإشعارات."
            message={err instanceof ApiError ? err.message : undefined}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">
        الإشعارات
        {result.page.unreadCount > 0 ? (
          <span
            className="ms-2 inline-flex min-h-[24px] min-w-[24px] items-center justify-center rounded-full bg-danger px-2 text-base font-bold text-white"
            data-testid="notifications-unread-badge"
          >
            {result.page.unreadCount}
          </span>
        ) : null}
      </h1>
      <p className="mt-2 text-sm text-muted">
        تحديثات مجموعاتك — الموافقات، العروض، جولات التأكيد، التنفيذ،
        الدفع، والتسليم. التذكيرات بالمواعيد تصل هنا داخل التطبيق.
      </p>
      <NotificationList initial={result.data} />
      <PushPreferences />
    </div>
  );
}
