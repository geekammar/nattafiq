# Nattafiq — START HERE

> **الحالة الحالية: B02 — تنفيذ النطاق المتبقي من MVP مكتمل محليًا (تأكيد نهائي + تنفيذ، مدفوعات خارجية + وفاء، PWA أولًا، إشعارات + وحدة تحكم المؤسس) على الفرع `b02/complete-mvp`، مبني على `main` المدموج `7e87c3e` (PR #2 دُمج 2026-11-30 ~00:22 EET). مسودة PR لـB02 تُفتح من المنسق؛ لا دمج ذاتي، لا نشر إنتاجي. سير النشر المحكوم: `docs/DEPLOYMENT.md`. الـpreview الحي ما زال على `d56b689` (B01) — مرشح B02 لم يُنشر بعد؛ حد Vercel متوقع انتهاؤه ~16:51 EET 2026-11-30.**
> آخر SHA على `main`: `7e87c3e1236dc1d887fb4419d8c15ae3969547b2`
> (دمج PR #2؛ لم يُنشأ أي نشر إنتاجي من الدمج — الـIgnored Build Step يمنع بناء الإنتاج).
> التقارير: `docs/reports/B00-foundation.md` (الأساس) و`docs/reports/B00-completion.md` (الإكمال التشغيلي) و`docs/reports/B01-implementation.md` (تقرير B01 النهائي، مكتمل 2026-11-29) و`docs/reports/B01-repair-report.md` (تقرير إصلاح B01 — الحكم PARTIAL: القبول الحي معلّق على النشر).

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
- الصحة (staging): `GET https://nattafiq-git-batch01-core-product-ammar-and-asia.vercel.app/api/v1/healthz`
  → `{"status":"ok","buildSha":"d56b6892e2173967212eb301d5e41d83b9733548","db":"connected"}` (HTTP 200، متحقق 2026-11-29 16:57 EET) — الـpreview القانوني لـB01 عند commit `d56b689` (B01 كامل؛ الفرق عن head الـPR `9f84312` ملفات غير تشغيلية فقط).
  (رابط staging القديم من B00: `https://nattafiq-git-batch00-foundation-ammar-and-asia.vercel.app`.)
- GitHub: https://github.com/geekammar/nattafiq — PR #1 **مدموج** في `main` (`00a1441`)؛ PR #2 **مدموج** في `main` (`7e87c3e`، 2026-11-30 ~00:22 EET)؛ فرع B02: `b02/complete-mvp` (محلي — مسودة PR تُفتح من المنسق)؛ CI على PR #2 أخضر على head `31a099f` (تشغيل #70، 3m52s، متحقق 2026-11-29 ~23:30 EET)؛ فحص Vercel وحده "Canceled by Ignored Build Step" (بوابة `[deploy]` مثبَتة) — ليس فشل كود.
- Vercel staging (canonical): Preview لكل فرع تحت `ammar-and-asia`؛ الإنتاج معطّل عبر Ignored Build Step (يُتحقق: لا نشر إنتاجي من دمج PR #1 أو PR #2). سير النشر المحكوم (`docs/DEPLOYMENT.md`): يبني فقط commit موسوم `[deploy]`؛ الـpreview الحي على `d56b689` (B01؛ انظر الصحة أعلاه) — مرشح B02 بلا deployment حتى انتهاء حد Vercel.
- Neon staging: مشروع منفصل "Nattafiq Staging" (لا يُستخدم إنتاج `neondb` أبدًا للاختبار). سجل الـmigrations يحمل 5 صفوف (0001/0002/0003 — `0003` طُبّقت عبر `staging-migrate.yml` تشغيل #6 `46276732385` في 2026-11-29 ~17:13 EET؛ 0004 إشعارات + اشتراكات push و0005 أعمدة أسباب النزاع/الحل وتفاصيل المشكلة — أُضيفتا في B02 ولم تُطبَّقا على staging بعد). دور التشغيل `nattafiq_app` بلا DDL (CREATE على public/drizzle = false، DML على الجداول = true — مُتحقق 2026-11-29).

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
- مفتاح `PAYMENT_INSTRUCTIONS_KEY_V1` غير موجود على Vercel بعد — وضع
  الدفع الخارجي الخاص يفشل مغلقًا على staging حتى يُنشأ (Secret /
  Preview، 44 حرف base64 من 32 بايت عشوائي) ويُسجَّل بالاسم فقط في سجل
  متغيرات Drive. `CONTACT_ENCRYPTION_KEY_V1` موجود (Preview، أُنشئ
  2026-11-29 ~21:59 EET) ولم يُتحقق حيًا بعد إلا محليًا.
- المصادقة: Clerk حقيقي على staging (نسخة تطوير مجانية) — Google + كود
  إيميل + باسورد؛ SMS مقفول. انظر `docs/ADR-002-auth-clerk.md`.
  إعادة توجيه middleware أُصلحت في B01: الكود يمرّر signInUrl/signUpUrl
  إلى ClerkProvider، و`NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in` و
  `NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up` ضُبطا على Vercel (Preview)
  في 2026-11-29 16:03 EET.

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

## الخطوة التالية

**B02 مكتمل محليًا** — التنفيذ + الاختبارات الآلية كلها خضراء على الفرع
`b02/complete-mvp` (انظر الأوامر السريعة أدناه). الخطوات التالية من المنسق:
فتح مسودة PR، تحقق CI، نشر staging عبر `[deploy]` بعد انتهاء حد Vercel،
تطبيق migrations 0004/0005 على staging، إنشاء
`PAYMENT_INSTRUCTIONS_KEY_V1`، تكرار قبول B01 الحي + قبول B02 الحي، ثم
تقرير B02 النهائي بالعربية (Drive + نسخة GitHub). بعدها مباشرة قرار
المراجعة من المؤسس على B02؛ B03 وإصدار الإنتاج يحتاجان قرار مراجعة
منفصلًا. لا دمج ذاتي، لا نشر إنتاجي، لا اشتراك مدفوع دون موافقة.

## المعوّقات المتبقية

| المعوّق | التفصيل |
|---|---|
| `staging-migrate` | migration `0003` طُبّقت بنجاح (تشغيل #6 `46276732385`، 2026-11-29 ~17:13 EET، 12 ثانية) بعد فشلين بإصلاحَي صلاحيات للمهاجر (ملكية الجداول الـ20، ثم sequence سجل drizzle) — التفاصيل في تقرير B01 §5. السجل الآن 5 صفوف محليًا (0004/0005 بانتظار التطبيق على staging). لا بيانات مُسّت. |
| حد Vercel | خطة Hobby حدّت deployments (أكثر من 100 في اليوم)؛ مرشح B02 بلا deployment حتى انتهاء الحد ("retry in 24 hours"، كود `api-deployments-young-hobby-team`، أول ظهور ~16:51 EET 2026-11-29، متوقع الانتهاء ~16:51 EET 2026-11-30)؛ الـpreview القانوني حي على `d56b689` (B01 كامل). ليس فشل كود. سير النشر المحكوم + مسار التعافي: `docs/DEPLOYMENT.md` §5–§6. |
| `PAYMENT_INSTRUCTIONS_KEY_V1` | غير موجود على Vercel — الدفع الخارجي الخاص يفشل مغلقًا على staging حتى يُنشأ (Secret / Preview). التنفيذ والاختبارات المحلية تستعمل مفتاح اختبار عبر env فقط. |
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
