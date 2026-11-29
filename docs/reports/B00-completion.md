# تقرير إكمال B00 — الأساس التشغيلي (نتفق)

> **التاريخ:** 2026-11-29
> **الحالة:** مكتمل — كل المتطلبات موثّقة بدليل حي، مع قيد واحد موثّق (دخول إداري إيجابي يحتاج مسؤولًا مفعّلًا MFA).
> **الفرع:** `batch00/foundation` — **PR:** https://github.com/geekammar/nattafiq/pull/1 (مسودة، لم تُدمج)
> **SHA قبل المراجعة:** `9da943e77146d88a0d5d35c61ec484d4729e22ce`
> **SHA الحالي على الفرع:** `fdf7381373d59fd51ba857de6b109c077ed943d3` (التوثيق) — الكود عند `3f00e95ed86186352b6b2e4b00933550b45000d3`
> **رابط staging الموحّد:** https://nattafiq-git-batch00-foundation-ammar-and-asia.vercel.app

## الحكم العام

| المتطلب (من قرار المراجعة) | الحكم | الدليل |
|---|---|---|
| 1. عزل Neon staging | **PASS** | مشروع منفصل + أدوار منفصلة + TLS + migration موثّقة — §1 |
| 2. إعدادات Vercel | **PASS** | Node 24 + منع نشر الإنتاج + URL موحّد + noindex — §2 |
| 3. صحة حية (health) | **PASS** | HTTP 200 مع `db: "connected"` والـSHA الدقيق — §3 |
| 4. مصادقة Clerk | **PASS** | التطبيق والمفاتيح والكود وقبول الدخول الحي — §4 (قيد واحد موثّق) |
| 5. مراجعة جودة الأساس | **PASS** | 3 عيوب مؤكدة أُصلحت + تحقق محلي كامل — §5 |
| 6. CI كامل + قبول حي | **PASS** | CI أخضر 13/13 على آخر head؛ القبول الحي مكتمل — §6 |
| 7. التوثيق والتقارير | **PASS** (هذا التقرير) | START_HERE + ADR-001/002 + ENVIRONMENT + هذا التقرير — §7 |

**لم يحدث:** لا دمج لـPR #1، لا نشر إنتاجي، لا تعديل على قاعدة الإنتاج، لا اشتراك مدفوع، لا نطاق B01/B02/B03.

## §1 — عزل Neon staging (PASS)

- مشروع منفصل **"Nattafiq Staging"** (`weathered-wind-90566599`)، خطة Free،
  Postgres 18، AWS US East 2 — وليس فرعًا داخل مشروع الإنتاج.
  قاعدة `nattafiq_staging`؛ الإنتاج (`neondb` في مشروع "Nattafiq"
  `super-tree-68749319`) لم يُلمس أبدًا. المشروع غير المرتبط "Test" لم يُلمس.
- دوران منفصلان بأقل صلاحية: `nattafiq_app` (تشغيل، بلا DDL) و
  `nattafiq_migrator` (migrations فقط). كلمات المرور مولّدة قوية ولم تظهر
  لأحد. الاتصال `sslmode=verify-full`، والكود يرفض أي اتصال بلا تحقق
  شهادة (`rejectUnauthorized: true`).
- الـmigration طُبّقت عبر عملية مضبوطة: `drizzle/0001_b00_foundation.sql`
  (113 statement: 16 نوعًا، 20 جدولًا، 43 مفتاحًا أجنبيًا، 33 فهرسًا) و
  `drizzle/0002_quality_review_fixes.sql` (3 تعديلات) — نُفّذا في SQL Editor
  على staging فقط لأن GitHub لا يسجّل workflow غير موجود على `main`
  (الـworkflow `staging-migrate.yml` يبقى العملية الدائمة بعد الدمج).
- **دليل التحقق (Neon SQL Editor، 2026-11-29 ~13:17 EET):**
  - `drizzle.__drizzle_migrations`: صفّان —
    `53482d9f…036bb | 1795911232705` و`eb4e8f81…b8a0 | 1795950130422`
    (الـhashes مطابقة لمحتوى الملفات الملتزم بها).
  - 20 جدولًا في `public` (من `abuse_reports` إلى `users`).
  - 6 مفاتيح أجنبية على `external_payment_records`، منها المفتاح المركّب
    الجديد `(group_id, order_id)` إلى `fulfillment_orders`.
  - قيدا `fulfillment_orders_currency_egp` و`offer_versions_currency_egp`.
  - `has_table_privilege('nattafiq_app','users','SELECT, INSERT, UPDATE, DELETE')` = `t`.
  - تصحيح لاحق: جدول السجل كان ينقصه عمود `id` الذي يتطلبه migrator
    drizzle؛ أُضيف (`id SERIAL PRIMARY KEY`، الصفان 1 و2) وتحقّق
    استعلام `SELECT id, hash, created_at` (~13:20 EET).

## §2 — إعدادات Vercel (PASS)

- **Node.js:** 24.x (كان 26.x) — مطابق لـCI. تم التأكيد بعد إعادة التحميل.
- **منع النشر الإنتاجي التلقائي:** Ignored Build Step = Custom:
  `if [ "$VERCEL_ENV" = "production" ]; then exit 0; else exit 1; fi`
  — يلغي builds الإنتاج ويبني الـpreviews. فرع الإنتاج `main`؛ الدمج إلى
  `main` لا يمكنه إصدار إنتاج تلقائيًا. لم يُنشأ أي deployment إنتاجي.
- **Framework Preset:** Next.js (كان "Other" — وهو سبب 404 المنصة سابقًا).
- **Deployment Protection:** OFF (Vercel Authentication معطّل) بأمر المؤسس
  المباشر؛ Password Protection كان معطّلًا أصلًا.
- **منع الفهرسة:** `robots: { index: false }` في metadata التخطيط الجذري
  (لا يُقدَّم `robots.txt`؛ آلية المنع هي وسم noindex).
- **وصول الفريق:** نطاق connector الـMCP لفريق `ammar-and-asia` ما زال
  403؛ الإعدادات تُدار عبر متصفح Vercel (مسجَّل الدخول zaidadamy-9296).
  موثّق كقيد، لا يؤثر على التشغيل.
- **متغيرات البيئة (Preview فقط):** `DATABASE_URL` (دور التشغيل،
  `sslmode=verify-full`)، `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (Config)،
  `CLERK_SECRET_KEY` (Secret)، `ADMIN_ALLOWLIST` (Config). لا قيم في
  السجلات أو التقارير أو الـURLs.

## §3 — الصحة الحية (PASS)

`GET https://nattafiq-git-batch00-foundation-ammar-and-asia.vercel.app/api/v1/healthz`
— تحقق مستقل 2026-11-29 ~13:48 EET:

```json
{"status":"ok","buildSha":"3f00e95ed86186352b6b2e4b00933550b45000d3","db":"connected","time":"2026-11-29T11:48:56.357Z"}
```

- HTTP **200**، و`buildSha` يطابق تمامًا head الفرع (`3f00e95`)، و
  `db: "connected"` — اتصال حقيقي بقاعدة staging (لا `SELECT 1` وحده:
  الـhealth يتحقق من جاهزية الـpool والـschema عبر استعلام فعلي).
- الصفحة الرئيسية تُعرض كاملة بالعربية RTL ("نتفق — مع بعض، أرخص")،
  و`/privacy` تُعرض.
- الفشل الآمن محفوظ في الكود: بلا `DATABASE_URL` في الإنتاج يفشل مغلقًا
  (503/`INTERNAL`) بدل عرض بيانات ناقصة — سلوك موثّق من التحقق السابق.
- لا connection string ظهر في أي رد أو سجل.

## §4 — مصادقة Clerk (PASS — مع قيد موثّق: الدخول الإداري الإيجابي غير مختبَر)

**ما تم:**

- **التحقق:** Next.js 15 App Router PASS؛ Google PASS (مجاني، ضمن حد
  3 social)؛ كود تحقق الإيميل PASS؛ الجلسات PASS؛ **MFA فشل على المجاني
  (Pro فقط)**؛ إعادة التحقق للإداريين PARTIAL؛ Hobby $0 (حد 50,000
  مستخدم محتفظ به شهريًا). التفاصيل في `docs/ADR-002-auth-clerk.md`.
- **التطبيق:** "Nattafiq" — نسخة **Development مجانية**
  (`app_3MmMk3WZbXdnLL692Y1vT8tC5XS` / `ins_3MmMk2iNiuuQXlz7SBD67zkq59R`)،
  Google (بيانات Clerk المشتركة) + كود إيميل + باسورد (حد أدنى 15 حرفًا)؛
  SMS مقفول. لا شراء. نسخ التطوير تشمل مزايا Pro للاختبار.
- **المفاتيح:** محفوظة على Vercel (Preview فقط) — لم تُطبع قيمها أبدًا.
- **الكود (ملتزم ومرفوع، head `3f00e95`):** `@clerk/nextjs` 7.10.10 +
  locale عربي `arSA`؛ middleware يحمي `/account` و`/admin`؛ صفحتا
  `/sign-in` و`/sign-up` بمكوّنات Clerk الجاهزة؛ `/account` يثبت
  resolution الجلسة وربط الهوية (issuer `clerk`، لا يُستخدم الإيميل
  كمفتاح)؛ `/admin` يتطلب قائمة مسموحين + MFA حقيقي + إعادة تحقق صارمة،
  مع "تسجيل خروج من كل الجلسات" (إلغاء الجلسات)؛ return URLs آمنة
  (same-origin فقط، مختبَرة وحدويًا). الـfixtures التجريبية تبقى
  test-only (لا تعمل على staging لأن `NODE_ENV=production`).
- **إصلاح Core 3:** أول build للـpreview فشل لأن `@clerk/nextjs` 7
  (Core 3) أزال `<SignedIn>`/`<SignedOut>`؛ الهيدر يستخدم الآن
  `<Show when="signed-in" | "signed-out">` (commit `977081b`)، وتحقّق
  بـbuild محلي بمفاتيح (9 routes تُولَّد). موثّق في `docs/CONTRADICTIONS.md` C12.
- **مستخدم تجريبي (staging فقط):** "Staging Test"
  (`zaidadamy+staging-test@gmail.com`، موثّق، Clerk id
  `user_3MmR8IdnWWcXjqOVVVFdwcGsA8C`؛ الباسورد ضُبط داخل المتصفح فقط
  ولم يُسجَّل). `ADMIN_ALLOWLIST` على Vercel (Preview) = هذا الـid —
  يحتاج redeploy ليأخذ مفعوله.

**القبول الحي (مكتمل 2026-11-29 ~14:12 EET):**

| الاختبار | النتيجة |
|---|---|
| `/account` و`/admin` من غير تسجيل دخول | ✅ يتحولان إلى صفحة دخول Clerk المستضافة |
| الدخول بالباسورد للمستخدم التجريبي | ✅ نجح (بعد كود Device Trust لجهاز جديد، قدّمه المؤسس)؛ الدخول الثاني مرّ مباشرة بلا كود (الجهاز صار موثوقًا) |
| `/account` بعد الدخول (ربط الهوية) | ✅ يعرض: الاسم "Staging Test"، المعرّف الداخلي `ff06ec2a-a614-4825-be1f-0e4f9662d698`، المزوّد `clerk`، البريد مؤكّد: نعم، تحقق بخطوتين في الجلسة: لا — مع نص أن الهوية مربوطة بحساب Clerk لا بالإيميل. هذا يثبت إنشاء صف `users` الداخلي وربطه |
| تسجيل الخروج ثم `/account` | ✅ الخروج من قائمة المستخدم يعيد للرئيسية بلا avatar؛ `/account` بعدها يتحول للدخول مجددًا |
| `/admin` أثناء الدخول | ✅ يعرض "الوصول مرفوض — Admin access requires MFA" بلا محتوى إداري. والدلالة دقيقة: الـadapter يفحص قائمة المسموحين **قبل** MFA، فهذه الرسالة (لا رسالة القائمة) تثبت أن المستخدم التجريبي **في القائمة** في الـdeployment الحي (build التوثيق التقط `ADMIN_ALLOWLIST`)، وأن إعادة التحقق مرّت على الجلسة الحديثة، وأن **بوابة MFA تعمل ورفضت كما يجب** |
| دخول إداري إيجابي (مسؤول مفعّل MFA يصل `/admin`) | ⏳ **غير مختبَر** — يحتاج تفعيل TOTP على حساب إداري (تطبيق authenticator). البوابة نفسها موثّقة بالرفض أعلاه؛ الخطوة الإيجابية تبقى للمؤسس أو لجولة قبول لاحقة |

**ملاحظتان:**

- إعادة التوجيه من الـmiddleware تذهب حاليًا إلى صفحة دخول Clerk
  المستضافة، لا إلى `/sign-in` الخاصة بالتطبيق — يحتاج
  `NEXT_PUBLIC_CLERK_SIGN_IN_URL` / `NEXT_PUBLIC_CLERK_SIGN_UP_URL`
  (Preview) + redeploy. تحسين موثّق، غير حاجب.
- **حاجب الإنتاج (قرار مؤسس):** MFA الإداري يتطلب خطة Clerk Pro
  ($25/شهر، $20/شهر سنويًا). لا نسخة إنتاج ولا اشتراك — لم يُشترَ شيء.

## §5 — مراجعة جودة الأساس (PASS)

مراجعة قراءة فقط على head `b574582` (lint ✅، typecheck ✅، unit 36/36 ✅،
`drizzle-kit check` ✅، `generate` بلا انحراف ✅، فحص أسرار ✅)؛
الـintegration والـbuild لم يُعاد تشغيلهما محليًا (لا Postgres محلي؛
CI هو الدليل).

| العيب | الإصلاح (في الـPR) |
|---|---|
| D1 (متوسط): مفتاح أجنبي مركّب مفقود على `external_payment_records.order_id` | أُضيف FK مركّب `(group_id, order_id)` إلى `fulfillment_orders` + اختبار integration سلبي جديد |
| D2 (منخفض–متوسط): حارس seed يقبله أي `postgres://` URL | أُعيد كتابته بتحليل الـhost وقائمة مسموحات محلية؛ URL غير قابل للتحليل يُرفض |
| D3 (منخفض): تعليقات تعد بتشفير غير موجود لأعمدة اتصال plaintext | التعليقات صارت صريحة: plaintext في B00 — لا بيانات حقيقية حتى يأتي التشفير (B01) |
| O2 (تصليب): لا قيد DB على العملة | قيود `CHECK (currency = 'EGP')` على `offer_versions` و`fulfillment_orders` |
| O3: تعليق healthz غير دقيق | صُحّح |

- الـmigration `drizzle/0002_quality_review_fixes.sql` وُلدت من `db:generate`
  (3 ALTERs فقط)؛ `db:check` ✅ وإعادة `generate` بلا تغييرات.
- بعد الإصلاحات محليًا: lint ✅، typecheck ✅، unit **40/40** ✅،
  build ينجح (9 routes) ✅.
- ملاحظات موثّقة بلا إصلاح (خارج نطاق B00): ثبات العروض اتفاقية فقط
  (لا `db.update()` في `src/`)، لا تنظيف لانتهاء idempotency، محدّد
  المعدل يستخدم ساعة التطبيق، أصول brand غير مستخدمة.

## §6 — CI الكامل والقبول الحي (PASS)

**CI على head `fdf7381` — أخضر بالكامل (13/13):**

- التشغيلان: https://github.com/geekammar/nattafiq/actions/runs/46260525985
  (push) وhttps://github.com/geekammar/nattafiq/actions/runs/46260532080
  (pull_request) — كل job مرتان، وكلها `completed / success`.
- Jobs: build (×2)، lint / typecheck / unit (×2)، migration + integration
  على Postgres 16 حقيقي (×2)، Playwright smoke desktop + mobile (×2)،
  secret scan (×2)، dependency audit critical (×2)، Vercel Preview Comments.
- محليًا: unit 40/40 (منها 4 جديدة لـsafe-redirect)، والـbuild بمفاتيح
  Clerk ينجح. الـintegration (10 اختبارات، منها FK السلبي الجديد) مرّت
  في CI على Postgres 16. (CI على head الكود `3f00e95` كان أخضر أيضًا
  13/13: التشغيلان 46258884438 و46258890650.)

**القبول الحي:** الصحة والصفحة الرئيسية و`/privacy` ✅ (انظر §3)؛
حماية `/account` و`/admin` من غير دخول ✅؛ الدخول وربط الهوية والخروج
✅؛ بوابة MFA للإدارة ✅ (رفض موثّق) — انظر §4. **اختبار جهاز حقيقي:
لم يُجرَ** (يُسجَّل "not run" حسب تعليمات المراجع — وليس بوابة لـB00).
**دخول إداري إيجابي:** غير مختبَر (يحتاج مسؤولًا مفعّلًا MFA).

## §7 — التوثيق (PASS)

- `docs/START_HERE.md` — حدّثت بالحالة والروابط والمعوّقات الحالية.
- `docs/ADR-001-vercel-deployment.md` — أُضيف قسم التحقق المكتمل
  (Node 24، Ignored Build Step، URL الموحّد، health 200).
- `docs/ADR-002-auth-clerk.md` — جديد: سجل قرار Clerk كاملًا.
- `docs/ENVIRONMENT.md` — جديد: المتغيرات والنطاقات والأدوار وTLS
  وإجراء التغيير.
- `docs/CONTRADICTIONS.md` — أُضيف C12 (Core 3).
- `AGENTS.md` — حدّثت: Clerk موثّق لـstaging (ليس مرشحًا).
- هذا التقرير: `docs/reports/B00-completion.md`.

## لقطات الشاشة

- `docs/reports/B00-screenshots/landing-1280.png` و`landing-390.png` —
  من تحقق الأساس (B00) على النسخة المحلية.
- لقطات جديدة من staging الحي لم تُؤخذ من هذه البيئة: متصفح Chromium
  المحلي محظور شبكيًا (`ERR_TUNNEL_CONNECTION_FAILED`) ولا يصل إلى
  الإنترنت. البديل الموثّق: نص الصفحة الرئيسية كاملًا مُتحقَّق عبر جلب
  مستقل (§3)، وتأكيد بصري من المتصفح بأن الصفحة تُعرض ("نتفق — مع بعض،
  أرخص")، ورد الـhealth حرفيًا أعلاه.

## المعوّقات المتبقية (باختصار)

1. **دخول إداري إيجابي** — غير مختبَر: يحتاج تفعيل TOTP على حساب
   إداري (المستخدم التجريبي أو حساب المؤسس). بوابة MFA موثّقة بالرفض؛
   الخطوة الإيجابية اختيارية لجولة قبول لاحقة.
2. **إعادة توجيه middleware** — `/account` و`/admin` من غير دخول
   يتحولان لصفحة Clerk المستضافة لا لـ`/sign-in` الخاصة بالتطبيق؛
   يحتاج `NEXT_PUBLIC_CLERK_SIGN_IN_URL` / `SIGN_UP_URL` (Preview)
   + redeploy. تحسين موثّق، غير حاجب.
3. **قرار المؤسس:** Clerk Pro للإنتاج ($25/شهر) لـMFA الإداري — لم يُتخذ.
4. **وصول Vercel MCP** للفريق 403 — يُدار عبر المتصفح؛ غير حاجب.
5. **النص القانوني** لـ`/privacy` و`/terms` — عنصران نائبان، قيد المراجعة.
6. **اختبار جهاز حقيقي** — لم يُجرَ (not run).

## عزل الإنتاج — إثبات

- لا deployment إنتاجي على Vercel (فرع الإنتاج `main` عند commit
  `269eb06` فقط؛ Ignored Build Step يلغي builds الإنتاج).
- قاعدة الإنتاج `neondb` لم تُفتح ولم تُهاجَر ولم تُختبر؛ كل العمل على
  مشروع Neon staging المنفصل ودورَيه.
- PR #1 ما زالت مسودة غير مدموجة؛ `main` لم تُلمس إلا بقراءتها.
- لا أسرار في هذا التقرير أو في الـrepo أو السجلات.
