/**
 * Terms of use — HONEST PLACEHOLDER. The final legal text is under
 * review and has NOT been written yet. Do not treat this page as
 * finished terms.
 */
export default function TermsPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-3xl">شروط الاستخدام</h1>
      <div className="card mt-6 border-s-4 border-warning bg-warning-soft">
        <p className="text-sm font-bold">هذه الصفحة عنصر نائب — وليست شروط استخدام نهائية.</p>
        <p className="mt-2 text-sm">
          شروط الاستخدام النهائية قيد المراجعة القانونية ولم تُعتمد بعد. لن
          يُطلق المنتج للاستخدام العام قبل نشر شروط نهائية موضّحة.
        </p>
      </div>
      <section className="mt-6 space-y-4 text-sm leading-relaxed">
        <h2 className="text-xl">المبادئ المعمول بها حتى اعتماد الشروط</h2>
        <ul className="list-disc space-y-2 pe-4">
          <li>نتفق أداة تنظيم للشراء الجماعي، وليست متجرًا ولا محفظة مالية.</li>
          <li>لا دفع مسبق في المجموعات العامة؛ الدفع عند الاستلام للمورد.</li>
          <li>موافقة المورد يبلّغ عنها المنظم، وليست تحققًا مستقلًا من المنصة.</li>
          <li>لا ضمان مالي من المنصة في هذه المرحلة، ولا عربون ولا Escrow.</li>
          <li>المشارك وحده يؤكد مشاركته واستلامه؛ لا يؤكد أحد نيابة عن غيره.</li>
          <li>يُحظر نشر تعليمات تحويل في المجموعات العامة، أو مشاركة كلمات مرور، أو إساءة استخدام المنصة.</li>
        </ul>
        <p className="text-muted">
          آخر تحديث للعنصر النائب: 29 نوفمبر 2026. الصياغة النهائية بعد
          المراجعة القانونية المناسبة للسوق المصري.
        </p>
      </section>
    </div>
  );
}
