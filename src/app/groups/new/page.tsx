/**
 * /groups/new — three-step create-group wizard. Requires a signed-in
 * verified account; otherwise the sign-in prompt is shown.
 */
import { redirect } from "next/navigation";
import { getPageActor } from "@/components/actor";
import CreateWizard from "@/components/create-wizard";
import { ErrorBox } from "@/components/ui";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function NewGroupPage() {
  const actor = await getPageActor();
  if (actor === null) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">إنشاء مجموعة</h1>
        <div className="mt-6">
          <ErrorBox title="تسجيل الدخول غير متاح حاليًا." message="مزود المصادقة غير مضبوط على هذه البيئة. حاول لاحقًا." />
        </div>
      </div>
    );
  }
  if (!actor.userId) redirect("/sign-in");
  if (!actor.verified) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">إنشاء مجموعة</h1>
        <div className="mt-6">
          <ErrorBox title="برجاء تأكيد بريدك الإلكتروني." message="أكّد بريدك لتفعيل حسابك بالكامل قبل إنشاء مجموعة." />
        </div>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">إنشاء مجموعة جديدة</h1>
      <p className="mt-2 text-sm text-muted">
        ثلاث خطوات: التفاصيل، ثم العرض والمورد، ثم المراجعة والنشر.
      </p>
      <div className="mt-6">
        <CreateWizard />
      </div>
    </div>
  );
}
