import Link from "next/link";
/**
 * Landing page — B01. Honest, functional CTAs: create a group, view my
 * groups / reservations. There is NO public group directory: no public
 * list endpoint exists, so no listings are shown or invented — groups
 * are reached through their own links.
 */
export default function Home() {
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:py-12">
      {/* Hero */}
      <section aria-labelledby="hero-title" className="card text-center sm:p-8">
        <p className="chip bg-warm font-bold text-ink">شراء جماعي بالرابط</p>
        <h1 id="hero-title" className="mt-4 text-4xl leading-tight sm:text-5xl">
          نتفق — مع بعض، أرخص
        </h1>
        <p className="mx-auto mt-4 max-w-xl text-lg">
          جمّع ناس عايزين نفس الحاجة، اشتروا مع بعض ووفروا فلوسكم. رابط واحد
          يجمع الطلبات ويحدّد السعر والكمية والالتزام وطريقة التنفيذ.
        </p>
        <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link href="/groups/new" className="btn-primary w-full sm:w-auto">
            أنشئ مجموعة
          </Link>
          <Link href="/my-groups" className="btn-secondary w-full sm:w-auto">
            مجموعاتي
          </Link>
          <Link href="/my-reservations" className="btn-secondary w-full sm:w-auto">
            حجوزاتي
          </Link>
        </div>
        <p className="mt-4 text-sm text-muted">
          لا دفع مسبق في المجموعات العامة — الدفع عند الاستلام فقط.
        </p>
      </section>

      {/* What it is */}
      <section aria-labelledby="what-title" className="mt-8">
        <h2 id="what-title" className="text-2xl">ما هو نتفق؟</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <article className="card">
            <h3 className="text-lg">رابط واحد يجمع الطلبات</h3>
            <p className="mt-2 text-sm">
              المنظم ينشئ مجموعة وينشر رابطها على واتساب أو تليجرام أو أي
              قناة. كل مشارك يرى نفس العرض ونفس الشروط.
            </p>
          </article>
          <article className="card">
            <h3 className="text-lg">سعر جماعي واضح</h3>
            <p className="mt-2 text-sm">
              السعر والكمية الدنيا والمصاريف الإضافية تظهر قبل الحجز. السعر
              التقديري لا يُعرض أبدًا كأنه سعر مؤكد.
            </p>
          </article>
          <article className="card">
            <h3 className="text-lg">مجموعات عامة وخاصة</h3>
            <p className="mt-2 text-sm">
              العامة عبر الرابط وبالدفع عند الاستلام. الخاصة بدعوة وموافقة
              المنظم فقط — الرابط وحده لا يمنح الدخول.
            </p>
          </article>
        </div>
      </section>

      {/* How it works */}
      <section id="how" aria-labelledby="how-title" className="mt-8">
        <h2 id="how-title" className="text-2xl">كيف يعمل؟</h2>
        <ol className="mt-4 grid gap-4 sm:grid-cols-3">
          <li className="card">
            <p className="text-3xl font-bold text-primary" aria-hidden="true">1</p>
            <h3 className="mt-2 text-lg">أنشئ مجموعة</h3>
            <p className="mt-2 text-sm">
              حدّد المنتج والسعر والكمية الدنيا والموعد وطريقة الدفع
              والاستلام.
            </p>
          </li>
          <li className="card">
            <p className="text-3xl font-bold text-primary" aria-hidden="true">2</p>
            <h3 className="mt-2 text-lg">شارك الرابط</h3>
            <p className="mt-2 text-sm">
              أرسل الرابط لأصحابك. الحجوزات والاهتمام يتجمعون في صفحة واحدة.
            </p>
          </li>
          <li className="card">
            <p className="text-3xl font-bold text-primary" aria-hidden="true">3</p>
            <h3 className="mt-2 text-lg">أكّد ونفّذ</h3>
            <p className="mt-2 text-sm">
              عند اكتمال الحد الأدنى، يثبّت المنظم العرض ويطلب تأكيدًا نهائيًا،
              ثم يسجّل التنفيذ والاستلام.
            </p>
          </li>
        </ol>
      </section>

      {/* Trust */}
      <section id="trust" aria-labelledby="trust-title" className="mt-8">
        <h2 id="trust-title" className="text-2xl">الثقة والأمان</h2>
        <div className="card mt-4 border-s-4 border-warning bg-warning-soft">
          <ul className="list-disc space-y-2 pe-4 text-sm leading-relaxed">
            <li>
              <strong>لا دفع مسبق في المجموعات العامة.</strong> الدفع عند
              الاستلام للمورد. إذا طلب منك أحدٌ تحويلًا مسبقًا في مجموعة عامة،
              أبلغ عن المجموعة.
            </li>
            <li>
              <strong>نتفق لا تحتفظ بأموالك.</strong> لا توجد محفظة ولا عربون
              ولا ضمان مالي من المنصة في هذه المرحلة.
            </li>
            <li>
              <strong>موافقة المورد يبلّغ عنها المنظم</strong> — وليست تحققًا
              مستقلًا من المنصة. اقرأ الشروط قبل الانضمام.
            </li>
            <li>
              <strong>المجموعات الخاصة</strong> تتطلب دعوة وموافقة، وأي تحويل
              خارجي فيها يكون على مسؤوليتك — تحذير صريح يظهر قبل عرض بيانات
              التحويل.
            </li>
            <li>
              يمكنك الإبلاغ عن أي مجموعة مشبوهة في أي وقت؛ البلاغات تُراجع
              يدويًا.
            </li>
          </ul>
        </div>
      </section>

      {/* Honest status */}
      <section id="status" aria-labelledby="status-title" className="mt-8">
        <h2 id="status-title" className="text-2xl">حالة الإطلاق</h2>
        <div className="card mt-4">
          <p className="text-sm leading-relaxed">
            هذه نسخة المنتج الأساسي (B01) من نتفق — قيد الاختبار. يمكنك الآن
            إنشاء مجموعة ونشرها ومشاركة رابطها، والانضمام إلى مجموعات عبر
            روابطها. <strong>لا توجد قائمة عامة للمجموعات ولا عروض معروضة
            هنا</strong> — المجموعات تُشارك عبر روابطها الخاصة، ولن نعرض
            مجموعات أو أسعارًا أو آراء مستخدمين قبل أن تكون حقيقية.
          </p>
          <p className="mt-3 text-sm text-muted">
            العملة: جنيه مصري (EGP). لا متجر عام ولا قائمة منتجات — نتفق أداة
            تنظيم، وليست Marketplace.
          </p>
        </div>
      </section>
    </div>
  );
}
