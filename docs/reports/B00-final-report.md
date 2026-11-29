# تقرير B00 النهائي — نتفق (Nattafiq)

**التاريخ:** الأحد 29 نوفمبر 2026
**الفرع:** `batch00/foundation` — آخر commit `9da943e`
**الحالة:** مكتمل وموثّق — بانتظار قرار المؤسس (دمج أو ملاحظات). لا دمج ذاتي، لا B01/B02/B03، لا خطوة إنتاج قبل موافقة صريحة.

## 1. ما تم إنجازه

- أساس B00 كامل على فرع `batch00/foundation`: واجهة عربية RTL (صفحة هبوط + `/privacy` + `/terms`)، واجهة `/api/v1/healthz`، مخطط Drizzle كامل + migration ‏`drizzle/0001_b00_foundation.sql`، عقود API ‏(42 endpoint: 1 منفذ، 41 manifest-only)، ‏CI على GitHub Actions، وتوثيق المصدر والـbrand kit.
- ‏100 ملف على الفرع (نصوص + صور). ملف تجربة الكتابة حُذف من الفرع.
- ‏PR #1 (مسودة): ‏https://github.com/geekammar/nattafiq/pull/1 — من `batch00/foundation` إلى `main`، ‏100 ملف، ‏15,338+ سطر، ولا دمج تم.

## 2. التحقق

| الفحص | النتيجة |
|---|---|
| ‏CI على GitHub Actions — تشغيل #6 (commit ‏`9da943e`، موثق 05:11 UTC) | **أخضر 14/14** — ‏lint/typecheck/unit ‏(36/36)، ‏migration+integration على Postgres 16 حقيقية ‏(9/9)، ‏build، ‏Playwright smoke ‏(8/8 محليًا)، ‏secret scan، ‏dependency audit |
| ‏Vercel Preview | جاهز: ‏https://nattafiq-git-batch00-foundation-ammar-and-asia.vercel.app |
| محليًا | ‏lint/typecheck نظيف، ‏unit ‏36/36، ‏integration ‏9/9، ‏build ‏(5 routes، ‏102 kB)، ‏Playwright ‏8/8، ‏secret scan نظيف |
| جهاز حقيقي | **لم يُختبر بعد** — تجربة المعاينة من موبايل المؤسس هي هذا الاختبار |

### إصلاحات CI بعد أول تشغيل فاشل (تشغيل #1)

1. ‏`@next/eslint-plugin-next` لم يكن اعتمادًا مباشرًا ففشل الـlint في CI — ثُبّت مباشرة ‏(15.5.29).
2. ثغرتان حرجتان في `tinypool` عبر `vitest` ‏3.2.7 فشلتا الـaudit — رُقّي `vitest` إلى ‏4.1.12 (أزال `tinypool` نهائيًا).
3. ‏`typescript-eslint` لم يكن اعتمادًا مباشرًا ففشل الـlint — ثُبّت مباشرة ‏(8.47.0).

## 3. حماية معاينة Vercel — اتشالت ✅

- **Vercel Authentication: OFF** — أُطفئ خيار "Require Log In" من Settings → Deployment Protection (كان "Standard Protection")، وتأكد الحفظ برسالة "Vercel Authentication disabled". كلمة المرور (Password Protection) كانت مطفأة أصلًا ولم تُلمس.
- التحقق كضيف (بدون تسجيل دخول): الصفحة الرئيسية و`/brand/logo.svg` بيفتحوا مباشرة، والشعار بيظهر "نتفق / Nattafiq / مع بعض، أرخص".
- لم يُغيَّر أي إعداد إنتاج، ولا دومين، ولا إعادة نشر، ولا دمج.

## 4. مشكلة المعاينة التي ظهرت بعد إزالة الحماية — اتحلّت ✅

- بعد إزالة الحماية، الرابط كان بيرد **404** من Vercel ("This page doesn't exist") بدل الصفحة الرئيسية.
- التشخيص (من سجل الـbuild وإعدادات المشروع): الـbuild نفسه كان بينجح (`next build` بيكمّل وبيطلع الـroutes)، لكن **Framework Preset كان "Other"** بدل Next.js، فـVercel كان بيبني التطبيق ومش بيعرضه.
- الإصلاح: غُيّر Framework Preset إلى **Next.js** (باقي الإعدادات كما هي: Root ‏`./`، ‏Node ‏26.x، بدون override للأوامر)، ثم أُعيد نشر نسخة المعاينة فقط (فرع `batch00/foundation`، ‏commit ‏`9da943e`) — إعادة النشر طلبت كود تحقق من Vercel على zaidadamy@gmail.com وقدّمه المؤسس. نسخة النشر الجديدة `Gd6KiTT5q` جاهزة (Ready) بتاريخ 29 نوفمبر 2026، 12:35 EET.
- التحقق النهائي (12:41 EET، مستقل من مصدرين): الصفحة الرئيسية بتعرض الواجهة العربية RTL كاملة (عنوان "نتفق — مع بعض، أرخص" وأقسام "ما هو نتفق؟" و"كيف يعمل؟" و"الثقة والأمان" و"حالة الإطلاق")، و`/privacy` بتعرض سياسة الخصوصية (مسودة أولية، آخر تحديث 29 نوفمبر 2026). الإنتاج لم يُلمس.

## 5. ملاحظة واحدة مفتوحة عن `/api/v1/healthz`

- الـroute شغال (مش 404) لكن بيرجع خطأ `{"error":{"code":"INTERNAL","message":"Server configuration is incomplete"}}`.
- السبب: لا يوجد `DATABASE_URL` (ولا أي متغيرات بيئة) مضبوطة على مشروع Vercel، فالتطبيق بيقفل بأمان (fail-closed) كما هو مصمم في B00 — سلوك متعمد، مش عطل في الكود.
- الحل الصحيح مرتبط بقرار Neon staging (القسم التالي): بعد إنشاء قاعدة staging، تُضبط متغيرات البيئة على Vercel للمعاينة فقط، ويرجع `healthz` سليمًا. **لا** يُوصَّل بقاعدة الإنتاج أبدًا للاختبار.

## 6. بنود مفتوحة (ليست طلبات جديدة)

- ‏**Neon:** لا يوجد staging branch/database — الفرع الوحيد `production` (قاعدة `neondb`). لا يُستخدم الإنتاج للاختبار ولا يُلمس.
- ‏**Vercel:** وصول Muse لفريق `ammar-and-asia` عبر الـconnector ما زال 403 — اسم المشروع والرابط عُرفا من المعاينة فقط.
- ‏**Auth:** ‏Clerk ما زال مرشحًا غير معتمد؛ لا SDK مثبّت، ولا نظام OTP/كلمات مرور محلي.

## 7. المطلوب من المؤسس

مراجعة سريعة (الواجهة العربية RTL، الصفحة الرئيسية، `/healthz`) ثم القرار: **"ادمج"** أو ملاحظات.
