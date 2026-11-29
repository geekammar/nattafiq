/**
 * Privacy policy — HONEST PLACEHOLDER. The final legal text is under
 * review and has NOT been written yet. Do not treat this page as a
 * finished privacy policy.
 */
export default function PrivacyPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">سياسة الخصوصية</h1>
      <div className="card mt-6 border-s-4 border-warning bg-warning-soft">
        <p className="text-sm font-bold">هذه الصفحة عنصر نائب — وليست سياسة خصوصية نهائية.</p>
        <p className="mt-2 text-sm">
          سياسة الخصوصية النهائية قيد المراجعة القانونية ولم تُعتمد بعد. لن
          يُطلق المنتج للاستخدام العام قبل نشر سياسة خصوصية نهائية موضّحة.
        </p>
      </div>
      <section className="mt-6 space-y-4 text-sm leading-relaxed">
        <h2 className="text-xl">المبادئ المعمول بها حتى اعتماد السياسة</h2>
        <ul className="list-disc space-y-2 pe-4">
          <li>نجمع الحد الأدنى من البيانات اللازمة لتشغيل المجموعات فقط.</li>
          <li>لا تُعرض أسماء المشاركين أو بيانات الاتصال الخاصة في الصفحات العامة.</li>
          <li>لا نبيع البيانات ولا نشاركها لأغراض إعلانية.</li>
          <li>بيانات الدفع الخاصة (للمجموعات الخاصة فقط) تُشفَّر ولا تظهر في الصفحات العامة أو السجلات.</li>
          <li>يمكنك طلب حذف بياناتك أو تصديرها عبر قناة الدعم بعد الإطلاق.</li>
        </ul>
        <p className="text-muted">
          آخر تحديث للعنصر النائب: 29 نوفمبر 2026. الصياغة النهائية بعد
          المراجعة القانونية المناسبة للسوق المصري.
        </p>
      </section>
    </div>
  );
}
