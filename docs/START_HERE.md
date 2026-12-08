# Nattafiq — START HERE

> **الحالة الحالية: B02 — الإغلاق النهائي (B02f) منشور على staging: الكود `4edfc0a7` (دفع 2026-12-08)، وCI أخضر 10/10 (تشغيل `48084825988`)، ونشر staging محكوم عبر `[deploy]` ‏`5210a73` جاهز (healthz: `ok` + `db connected`، متحقق 2026-12-08 ~17:10 EET). الإصلاحات الثلاثة: (1) استرداد الدعوات — تحقق دقيق 43 حرف base64url برسالة "الرابط غير مكتمل" بدل NOT_FOUND؛ (2) المصادقة بلا احتكاك مكتملة — نية الانضمام تبقى عبر تبويب جديد، شروط الضيوف ظاهرة قبل الدخول، ومسار تعديل الكمية من صفحة المجموعة؛ (3) عدم تطابق hydration على `/g/[slug]` — سببه زر المشاركة (أصل مطلق مقابل نسبي) وأُصلح. القبول الحي على `5210a73` لم يُجرَ بعد (يحتاج مهمة متصفح). لا دمج ذاتي، لا نشر إنتاجي.**
> آخر SHA على `main`: `7e87c3e1236dc1d887fb4419d8c15ae3969547b2`
> (دمج PR #2؛ لم يُنشأ أي نشر إنتاجي من الدمج — الـIgnored Build Step يمنع بناء الإنتاج).
> التقارير: `docs/reports/B00-foundation.md` (الأساس) و`docs/reports/B00-completion.md` (الإكمال التشغيلي) و`docs/reports/B01-implementation.md` (تقرير B01 النهائي، مكتمل 2026-11-29) و`docs/reports/B01-repair-report.md` (تقرير إصلاح B01 — الحكم PARTIAL: 4 عيوب؛ انظر قسم الإصلاح المتكامل أدناه) و`docs/reports/B02-final-acceptance.md` (قبول B02 الحي — الحكم PARTIAL 10/12، 2026-12-05) و`docs/B02F-FINAL-CLOSURE.md` (سجل قرارات الإغلاق النهائي B02f).

## ما هذا؟

نتفق (Nattafiq) — شراء جماعي بالرابط: عربي RTL، Mobile-first، بدون تطبيق
إلزامي. ليست متجرًا ولا محفظة مالية ولا Marketplace. العملة EGP فقط.
المجموعات العامة: الدفع عند الاستلام (COD) فقط. لا دفع مسبق، لا عربون،
لا Escrow، لا حفظ أموال في MVP.

## ابدأ من هنا

1. اقرأ `AGENTS.md` (قواعد العمل + ترتيب الأولوية).
2. اقرأ `docs/ADR-001-vercel-deployment.md` (Vercel يستبدل Render؛ التحقق مكتمل).
2أ. اقرأ `docs/DEPLOYMENT.md` (سير النشر المحكوم: `[deploy]` فقط يبني، والإنتاج محظور دائمًا، ومسار التعافي من حد Vercel).
3. اقرأ `docs/ADR-002-auth-clerk.md` (Clerk موثّق لـstaging؛ نسخة تطوير فقط).
4. اقرأ `docs/ENVIRONMENT.md` (متغيرات البيئة والأدوار — أين تعيش وكيف تُضبط).
5. اقرأ `docs/CONTRADICTIONS.md` (كل تعارض وُجد وكيف حُسم).
6. اقرأ `docs/API_CONTRACTS.md` (قائمة الـendpoints — B00: manifest فقط).
7. الأصول حرفيًا: `docs/source/` (كل وثائق الهاندوف) و`docs/brand-kit/`.

## الروابط

- التقريران: `docs/reports/B00-foundation.md` و`docs/reports/B00-completion.md`
- لقطات الشاشة: `docs/reports/B00-screenshots/` (B01 في `docs/reports/B01-screenshots/`)
- الصحة (staging): `GET https://nattafiq-git-batch02-complete-mvp-ammar-and-asia.vercel.app/api/v1/healthz`
  → `{"status":"ok","buildSha":"5210a73f41654ba442fdf337b1efd64e107a1f33","db":"connected"}` (HTTP 200، متحقق 2026-12-08 ~17:10 EET) — الـpreview القانوني لـB02f عند commit `[deploy]` ‏`5210a73` (نفس شجرة `4edfc0a7`).
  (رابط staging القديم من B02c: `https://nattafiq-pq659tmxd-ammar-and-asia.vercel.app` عند commit `aa0ff159`؛ ورابط B02: `https://nattafiq-git-batch01-core-product-ammar-and-asia.vercel.app` عند commit `d56b689`.)
- GitHub: https://github.com/geekammar/nattafiq — PR #1 **مدموج** في `main` (`00a1441`)؛ PR #2 **مدموج** في `main` (`7e87c3e`، 2026-11-30 ~00:22 EET)؛ فرع B02: `b02/complete-mvp`؛ مسودة PR #3 مفتوحة (https://github.com/geekammar/nattafiq/pull/3) — رأسها الآن `4edfc0a7` (إصلاحات B02f الثلاثة) + مشغّل النشر `5210a73`؛ CI أخضر 10/10 على `4edfc0a7` (تشغيل #48084825988)؛ فحص Vercel وحده "Canceled by Ignored Build Step" (بوابة `[deploy]` مثبَتة) — ليس فشل كود.
- Vercel staging (canonical): Preview لكل فرع تحت `ammar-and-asia`؛ الإنتاج معطّل عبر Ignored Build Step (يُتحقق: لا نشر إنتاجي من دمج PR #1 أو PR #2). سير النشر المحكوم (`docs/DEPLOYMENT.md`): يبني فقط commit موسوم `[deploy]`؛ الـpreview الحي على `19db2a0` (B02؛ انظر الصحة أعلاه) — حد Vercel انتهى ونشر B02 نجح 2026-11-30 ~19:48 EET.
- Neon staging: مشروع منفصل "Nattafiq Staging" (لا يُستخدم إنتاج `neondb` أبدًا للاختبار). سجل الـmigrations يحمل 5 صفوف (0001–0005 — 0004 إشعارات + اشتراكات push و0005 أعمدة أسباب النزاع/الحل وتفاصيل المشكلة طُبّقتا على staging 2026-11-30 ~19:51 EET؛ السجل 5 صفوف مطابقة للهاشات). دور التشغيل `nattafiq_app` بلا DDL (CREATE على public/drizzle = false، DML على الجداول = true — مُتحقق 2026-11-29).

## العمل الحالي (B02)

- الأساس: Next.js 15.5 App Router + TypeScript strict + Tailwind v4 +
  Drizzle + pg Pool (Node runtime فقط) + Zod + Vitest + Playwright.
- Schema كامل + migrations `drizzle/0001_b00_foundation.sql` و
  `drizzle/0002_quality_review_fixes.sql` (مُطبَّقة على Neon staging) و
  `drizzle/0003_b01_contacts_and_offer_immutability.sql` (عمودا
  `key_version` لتشفير بيانات الاتصال + trigger يمنع تعديل/حذف
  `offer_versions` — النسخ غير قابلة للتعديل على مستوى قاعدة البيانات)
  و`drizzle/0004_b02_notifications.sql` (جدولا `notifications` +
  `push_subscriptions`) و`drizzle/0005_b02_payment_reason_columns.sql`
  (أعمدة `dispute_reason_code` / `resolve_reason` /
  `issue_details` — إضافية، nullable).
- B02 منفَّذ كاملًا محليًا (51 endpoint + healthz؛ انظر
  `docs/API_CONTRACTS.md`): تأكيد نهائي + تنفيذ (جولات تأكيد، تجميد نسخة
  العرض، تنفيذ لمرة واحدة بأمر واحد)، مدفوعات خارجية مشفّرة + وفاء (COD
  للعامة؛ تحويلات خارجية للخاصة فقط بعد التنفيذ، مع إفصاح صريح أنها غير
  محمية)، PWA أولًا (انظر القسم أدناه)، إشعارات داخل التطبيق + وحدة تحكم
  المؤسس، إدارة دعوات المنظم (قائمة + إلغاء بلا كشف رموز).
- Web Push: التسليم معلَّق (PENDING) — لا مفاتيح VAPID في أي بيئة، لا
  مرسِل push موصَّل، لا معالج `push` في الـservice worker؛ التخزين
  والاشتراك وإلغاؤه وتنظيف النقاط المنتهية منفَّذة ومختبَرة. التذكير
  بالمواعيد النهائية داخل التطبيق فقط (لا cron على خطة Hobby). انظر
  `docs/b02-notifications-web-push.md`.
- مفتاح `PAYMENT_INSTRUCTIONS_KEY_V1` أُنشئ على Vercel 2026-11-30 ~13:43 EET
  (Secret / Preview، 44 حرف base64 من 32 بايت عشوائي) وسُجّل بالاسم فقط في
  سجل متغيرات Drive. `CONTACT_ENCRYPTION_KEY_V1` موجود (Preview، أُنشئ
  2026-11-29 ~21:59 EET) ولم يُتحقق حيًا بعد إلا محليًا.
- المصادقة: Clerk حقيقي على staging (نسخة تطوير مجانية) — Google + كود
  إيميل + باسورد؛ SMS مقفول. انظر `docs/ADR-002-auth-clerk.md`.
  إعادة توجيه middleware أُصلحت في B01: الكود يمرّر signInUrl/signUpUrl
  إلى ClerkProvider، و`NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in` و
  `NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up` ضُبطا على Vercel (Preview)
  في 2026-11-29 16:03 EET.

## الإصلاح المتكامل لـB02 (عيوب القبول الحي الأربعة + قابلية الاستخدام + مصادقة بلا احتكاك)

- التفويض: قرار مراجعة المؤسس 2026-12-02 ~00:26 EET ("أصلح العيوب أولًا") —
  إصلاح العيوب الأربعة على فرع B02 الحالي (`batch02/complete-mvp`، مسودة
  PR #3)، دون إعادة بناء B01/B02؛ PR #4 يبقى تقريرًا فقط. لا عمل B03 عام
  قبل مراجعة تقرير الإصلاح المتكامل.
- العيب 1 — تعديل الكمية: تعديل صريح بخطوة واحدة مع موافقة + نسخة العرض
  الحالية (`PATCH /api/v1/participations/:id/quantity` يتطلب
  `offerVersionId` + `amendmentConsent`)، إعادة حساب المال خادميًا،
  قفل المجموعة + idempotency، COLLECTING فقط، وإبطال التأكيد عند تغيّر
  العرض؛ القرار موثَّق في `docs/ADR-004-quantity-amendment.md` (يلغي سلوك
  مسح القبول القديم + اختباراته). لا migration (سجل `audit_events` موجود).
- العيب 2 — حداثة الصفحة عبر التبويبات: قناة `BroadcastChannel`
  (`nattafiq-invalidate`) + حدث نافذة `nattafiq:invalidate` + إعادة تحقق
  عند التركيز/الظهور/الاتصال + polling تكيفي 15ث→120ث (`src/shared/freshness.ts`
  + `src/components/freshness.tsx`)؛ `<FreshnessSync>` مثبَّت في كل فروع
  صفحة `/g/[slug]`، وقائمة الدعوات تشترك في نفس الإشارة (الموجّه يمرّر
  `slug` عبر `InvitationSection`).
- العيب 3 — مزامنة قائمة الدعوات: `InvitationSection` يملك عدّاد `refreshKey`؛
  `refresh()` خلفية بلا وميض تحميل، تُبقي القائمة القديمة + لافتة "قد تكون
  قديمة" عند الفشل.
- العيب 4 (رئيسي) — مسار مجموعة واعٍ بالعضوية: نقطة قرار واحدة
  (`src/modules/groups/access.ts`) + DTOs حسب الدور
  (`minimalGroupDetailSchema` / `authorizedGroupDetailDtoSchema` /
  `publicGroupViewDtoSchema` / `groupViewDtoSchema` في `src/shared/contracts.ts`)؛
  صفحة `/g/[slug]` أُعيدت كتابتها (عرض عام + عرض مصرَّح + بطاقة "حجزك الحالي"
  عند كل تحميل + حالة مغلقة/ملغاة بدل رابط ميت + 404 محايد)؛
  `GET /api/v1/groups/:id` يعيد الآن العرض حسب الدور — الضيف على مجموعة
  عامة منشورة يأخذ الإسقاط العام بدل 401، والمجموعات الملغاة تُظهر العنوان
  + الحالة بدل 404 (مقصود، بقرار المؤسس/المنسق — انظر `docs/CONTRADICTIONS.md`
  C18؛ `getGroupDetail` المستعمل في لوحة المنظم وصفحات الحجز يحافظ على
  دلالاته التاريخية). لا migration.
- قابلية الاستخدام: إدخال موعد نهائي مكتوب (`src/lib/deadline-input.ts`)،
  `/dashboard` يعيد توجيهًا حسب الدور (ضيف→`/sign-in?redirect_url=%2Fdashboard`،
  مسؤول→`/admin/console`، منظم→`/my-groups`، مشارك→`/my-reservations`)،
  ومنع تكرار بلاغات إساءة الاستخدام (مفتاح idempotency مستقر + قاعدة خادم
  24 ساعة لنفس المجموعة+السبب+التفاصيل).
- المصادقة بلا احتكاك (§6): نُفّذت الشريحة المركّزة فقط (القرار A) — اختيار
  الكمية + معاينة التكلفة للضيف في `join-form.tsx` + حفظ نية الانضمام
  (sessionStorage، 24 ساعة، لمرة واحدة، `src/lib/join-intent.ts`) والعودة
  للمجموعة بنفس الكمية ونسخة العرض؛ **حكم الجدوى (§6): المعاينة بالإجمالي
  الدقيق والتحقق من OTP عبر Clerk كطريقة دخول يبقيان لـB03** (انظر ملف القرار
  `~/workspace/nattafiq-frictionless-auth-decision.md` §6). لا تغيير endpoints،
  لا migration.
- لا migration جديدة في هذا الإصلاح: سجل drizzle يبقى 5 صفوف (0001–0005)؛
  staging لا يحتاج migration جديدة.
- CI: مهمة جديدة `e2e-e` على قاعدة منفصلة للمواصفات الثلاث المتبقية
  (`b02r-quantity-amendment` + `b02r-usability` + `b02r-frictionless-auth`؛
  `b02r-freshness` بقيت في `e2e-b`)، و`playwright.b02.config.ts` وُسّع
  `testMatch` إلى `**/b02*.spec.ts` ليشمل `b02r-*`. ميزانيات حد الإنشاء
  (5/24س لكل منظم) أُعيد فحصها في تعليق رأس `ci.yml` — لا تخفيف لأي حد إنتاجي.

## PWA (B02 workstream C — أساس PWA)

- القرار: PWA أولًا (موافقة المؤسس 2026-11-29 ~23:28 EET) — انظر
  `docs/ADR-003-pwa-first.md` و`docs/PWA-SECURITY.md`. التثبيت اختياري؛
  الروابط والعروض والمصادقة والانضمام تعمل بدون تثبيت. ليس تطبيقًا أصليًا.
- المنفَّذ: `public/manifest.webmanifest` (هوية مستقرة `/`، `standalone`، RTL،
  ألوان Brand Kit)، أيقونات PNG مولّدة من `public/brand/app-icon.svg`
  (`scripts/generate-pwa-icons.mjs` — الشعار لا يُعاد رسمه)، service worker
  يدوي (`public/sw.js` — تخزين مؤقت للأصول الثابتة المسموح بها فقط، لا تخزين
  لبيانات تجارية/خاصة، لا قائمة انتظار دون اتصال)، صفحة `/offline`، تنقّل
  سفلي للجوال (آمن للمنطقة السفلية، أهداف لمس ≥44px)، تثبيت سياقي (Android /
  إرشادات iOS بالعربية)، Web Share، عزل التخزين المؤقت عند تسجيل الخروج،
  تحديث آمن للـworker دون فقدان نماذج غير محفوظة.
- التحقق: unit (manifest/أيقونات/سياسة تخزين/نماذج/خروج/تثبيت) + e2e
  `tests/e2e/b02-pwa.spec.ts` (Journey E) على خادم تطوير محلي. القبول على
  جهاز حقيقي (تثبيت فعلي + وضع standalone) لم يُجرَ بعد — محاكاة فقط.
- ملاحظة CI: مهمة e2e-c تحتاج `NEXT_PUBLIC_PWA_DEV_SW=true` على خادم
  التطوير، وإلا لا يُسجَّل الـworker في التطوير وتفشل اختباراته.

## الإغلاق النهائي B02 (B02f — 2026-12-08)

- التفويض: قرار المؤسس 2026-12-08 — إغلاق عيوب قبول B02 المتبقية وتجهيز مسودة PR #3 لقرار المراجعة النهائي، دون إعادة بناء وظائف مكتملة ودون بدء B03. الأساس `aa0ff159`؛ الإصلاحات على الفرع نفسه `batch02/complete-mvp`؛ لا migration جديدة (سجل drizzle يبقى 5 صفوف).
- الإصلاح 1 — استرداد الدعوات (عيب Journey B): السبب الجذري المؤكد أن سجلات التوكن لم تكن معيبة (التوليد `randomBytes(32).base64url` + هاش SHA-256 لنفس المتغير في نفس المعاملة سليمان، والـendpoint يعمل)؛ الثغرة كانت مخطط الاسترداد `min(32).max(128)` الذي كان يمرّر توكنًا مقصوصًا 32–42 حرفًا فيرجع `NOT_FOUND` بدل رسالة "الرابط غير مكتمل". الإصلاح: المخطط يتطلب الآن 43 حرف base64url بالضبط، والمقصوص/المشوَّه يرجع `VALIDATION` برسالة "انسخ الرابط كاملًا"، والتوكن سليم البنية غير المعروف يبقى `NOT_FOUND` محايدًا؛ البانر صار زر النسخ فيه المسار الأول (تحديد كامل + تلميح). اختبارات انحدار: توكن مقصوص 40 حرفًا + استرداد من قيمة الحافظة بحساب مستقل + استرداد دعوة واحدة لحسابين مستقلين. ملاحظة: ميزانية محاولات e2e-a صارت 10/10 بالضبط (حد `invite:ip`) — بلا هامش؛ إعادة محاولة لاختبار استرداد قد تصطدم بالحد.
- الإصلاح 2 — المصادقة بلا احتكاك (§8 مكتمل): نية الانضمام تُحفظ في `sessionStorage` (أساسي) + `localStorage` قصير العمر (احتياطي 30 دقيقة، مجموعة+نسخة عرض+كمية فقط، بلا هوية/رموز) فيبقى عبر تبويب/نافذة جديدة؛ `consumeJoinIntent` يستعيد عند المطابقة فقط ولا يمسح عند عدم المطابقة (إلا عند الاستعادة أو انتهاء TTL). لم يُستخدم معامل redirect (رابط قابل للمشاركة كان سيهرّب كمية زائر إلى زائر آخر). شروط التسليم/الإلغاء الخادمية تظهر الآن للضيوف قبل الدخول (حقول جديدة `deliveryTerms`/`cancellationTerms` في `publicGroupDto`، من صف العرض نفسه، بلا اختلاق)؛ وعند وجود حجز قائم ونية بكمية مختلفة يظهر سؤال "لديك حجز بكمية 1 — هل تريد تعديله إلى 2؟" رابطًا لمسار التعديل. لا حجز صامت أبدًا: التأكيد صريح بعد إعادة تحقق خادمية. اختبارات انحدار: تبويب جديد + مسح الجلسة + نية منتهية + سعة مستنفدة + سؤال التعديل (5/5 desktop و5/5 mobile). الجولة الحقيقية عبر Clerk (Google أولًا + OTP إيميل) تبقى قبولًا حيًا على staging.
- الإصلاح 3 — عدم تطابق hydration على `/g/[slug]`: السبب المؤكد الوحيد هو `ShareButtons` — الخادم يعرض رابطًا نسبيًا والعميل يعرض رابطًا مطلقًا (`window.location.origin` أثناء الـrender)؛ الإصلاح: أول render نسبي دائمًا، والأصل المطلق عبر `useEffect` بعد الـhydration، بلا `suppressHydrationWarning`. استُبعد بالأدلة: تنسيق التواريخ/العملة (متطابق Node/Chrome بما فيه DST القاهرة 2026)، استعادة النية (داخل `useEffect` فقط)، `randomUUID` غير المعروض، ومكونات تعرض `null`. فروع Clerk `<Show>` في الترويسة لا يمكن التحقق منها محليًا (بلا مفاتيح Clerk) — فحص staging مطلوب. اختبارات انحدار: `b02r-hydration.spec.ts` + وحدات DST.
- التحقق المحلي: lint PASS، typecheck PASS، unit ‏210/210، تكامل Postgres حقيقي 195/195، بناء إنتاجي PASS، e2e-a ‏40/40، e2e-b ‏11/12 + إعادة الاختبار المتعثر 2/2 (خطأ شريحة JS عابر من خادم التطوير)، e2e-c ‏16/16، e2e-d ‏23+3 متخطاة، e2e-e ‏55+1 متخطاة. تدقيق الاعتماديات لم يعمل محليًا (سياسة سجل 403) — مهمة audit في CI هي المرجع، وهي خضراء.
- CI على `4edfc0a7`: تشغيل `48084825988` — 10/10 خضراء (بما فيها فحص الأسرار والتدقيق). النشر المحكوم: مشغّل `[deploy]` ‏`5210a73` (نفس الشجرة، 0 ملف) — deployment جاهز، healthz متحقق.
- القبول الحي على `5210a73` لم يُجرَ بعد: إعادة اختبار Journey B كاملة + المصادقة بلا احتكاك عبر Clerk حقيقي + انحدار R1–R4 وJourneys A/C — يحتاج مهام متصفح مستقلة.

## الخطوة التالية

**الإغلاق النهائي B02f منشور على staging (`5210a73`) وCI أخضر.** الخطوات التالية
من المنسق: القبول الحي على `5210a73` (Journey B كاملة + المصادقة بلا احتكاك
عبر Clerk حقيقي + انحدار R1–R4 وJourneys A/C)، ثم التقرير العربي النهائي
بالحكم على جاهزية الدمج. بعدها مباشرة قرار المراجعة من المؤسس على الدمج؛
B03 (بما فيه Web Push) يحتاج قرار مراجعة منفصلًا. لا دمج ذاتي، لا نشر
إنتاجي، لا اشتراك مدفوع دون موافقة.

## المعوّقات المتبقية

| المعوّق | التفصيل |
|---|---|
| `staging-migrate` | migration `0003` طُبّقت بنجاح (تشغيل #6 `46276732385`، 2026-11-29 ~17:13 EET، 12 ثانية) بعد فشلين بإصلاحَي صلاحيات للمهاجر (ملكية الجداول الـ20، ثم sequence سجل drizzle) — التفاصيل في تقرير B01 §5. السجل الآن 5 صفوف (0004/0005 طُبّقتا على staging 2026-11-30 ~19:51 EET). لا بيانات مُسّت. |
| حد Vercel | خطة Hobby حدّت deployments (أكثر من 100 في اليوم)؛ الحد انتهى ونشر B02 (`19db2a0`) نجح 2026-11-30 ~19:48 EET (أول ظهور للحد ~16:51 EET 2026-11-29). سير النشر المحكوم + مسار التعافي: `docs/DEPLOYMENT.md` §5–§6. |
| `PAYMENT_INSTRUCTIONS_KEY_V1` | أُنشئ على Vercel 2026-11-30 ~13:43 EET (Secret / Preview). |
| Web Push | التسليم معلَّق (PENDING): لا مفاتيح VAPID، لا مرسِل، لا معالج `push` في الـSW، ولا خدمة push يصل إليها الـsandbox. خطوات فتحه في `docs/b02-notifications-web-push.md`. |
| Clerk للإنتاج | نسخة الإنتاج + خطة Pro (‏$25/شهر) اللازمة لـMFA الإداري قرار مؤسس لم يُتخذ بعد؛ نسخة التطوير الحالية لا تصلح للإنتاج. الدخول الإداري الإيجابي الحي غير مختبَر (يحتاج مسؤولًا مفعّلًا MFA). |
| Vercel MCP | وصول الـconnector لنطاق الفريق `ammar-and-asia` ما زال 403؛ الإعدادات تُدار عبر متصفح Vercel (مسجَّل الدخول). لا يؤثر على التشغيل. |
| الشروط/الخصوصية | صفحتا `/privacy` و`/terms` عنصران نائبان صريحان — النص القانوني النهائي قيد المراجعة، لم يُصغ بعد. |
| اختبار جهاز حقيقي | لم يُجرَ — يُسجَّل كـ "not run" (محاكاة فقط: Chromium + Pixel 5 + WebKit/iPhone 15). |
| تدوير كلمات سر الاختبار | مؤجَّل لجلسة قبول بمساعدة المؤسس (الملف النصي في Drive ما زال موجودًا)؛ والدخول الإداري الإيجابي بـMFA مؤجَّل كذلك. |

## الأوامر السريعة

```bash
pnpm install && pnpm dev        # تطوير
pnpm lint && pnpm typecheck && pnpm test:unit   # فحوصات سريعة
DATABASE_URL=... pnpm test:db   # تكامل (Postgres حقيقي، ملفات متسلسلة — لا تشغّل pnpm test المتوازي على قاعدة مشتركة)
pnpm db:migrate                 # migrations (MIGRATION_DATABASE_URL فقط)
pnpm build && pnpm test:e2e     # بناء + Playwright
```
