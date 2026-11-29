# Nattafiq — START HERE

> **الحالة الحالية: B01 — تنفيذ المنتج الأساسي مكتمل (مجموعات، عروض، انضمام، دعوات، حجز/انتظار، ثقة/إدارة) على الفرع `b01/core-product`، مبني على `main` المدموج `00a1441` (PR #1 دُمج 2026-11-29 14:23 EET). إصلاح مركَّز جارٍ (docs + تحقق) على الفرع نفسه؛ مسودة PR #2 مفتوحة: https://github.com/geekammar/nattafiq/pull/2 — بانتظار قرار المراجعة بعد الإصلاح؛ لا دمج ذاتي، لا B02. سير النشر المحكوم: `docs/DEPLOYMENT.md`. الـpreview الحي على `d56b689`؛ حد Vercel متوقع انتهاؤه ~16:51 EET 2026-11-30.**
> آخر SHA على `main`: `00a1441263b57668df86d52a42ec205b938256f7`
> (دمج PR #1؛ لم يُنشأ أي نشر إنتاجي من الدمج — الـIgnored Build Step يمنع بناء الإنتاج).
> التقارير: `docs/reports/B00-foundation.md` (الأساس) و`docs/reports/B00-completion.md` (الإكمال التشغيلي) و`docs/reports/B01-implementation.md` (تقرير B01 النهائي، مكتمل 2026-11-29).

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
- GitHub: https://github.com/geekammar/nattafiq — PR #1 **مدموج** في `main` (`00a1441`)؛ فرع B01: `b01/core-product` (محلي) / `batch01/core-product` (بعيد)؛ مسودة PR #2 مفتوحة: https://github.com/geekammar/nattafiq/pull/2 — CI أخضر 6/6 (متحقق 2026-11-29 17:14 EET)؛ فحص Vercel وحده فاشل بسبب حد معدل Hobby (أكثر من 100 deployment في اليوم) — ليس فشل كود، وhead الـPR `9f84312` بلا deployment حتى انتهاء الحد.
- Vercel staging (canonical): Preview لكل فرع تحت `ammar-and-asia`؛ الإنتاج معطّل عبر Ignored Build Step (يُتحقق: لا نشر إنتاجي من دمج PR #1). سير النشر المحكوم (`docs/DEPLOYMENT.md`): يبني فقط commit موسوم `[deploy]`؛ الـpreview الحي على `d56b689` (انظر الصحة أعلاه).
- Neon staging: مشروع منفصل "Nattafiq Staging" (لا يُستخدم إنتاج `neondb` أبدًا للاختبار). سجل الـmigrations يحمل 3 صفوف (0001/0002/0003 — `0003` طُبّقت عبر `staging-migrate.yml` تشغيل #6 `46276732385` في 2026-11-29 ~17:13 EET بعد إصلاحَي صلاحيات للمهاجر؛ انظر تقرير B01 §5). دور التشغيل `nattafiq_app` بلا DDL (CREATE على public/drizzle = false، DML على الجداول = true — مُتحقق 2026-11-29).

## العمل الحالي (B01)

- الأساس: Next.js 15.5 App Router + TypeScript strict + Tailwind v4 +
  Drizzle + pg Pool (Node runtime فقط) + Zod + Vitest + Playwright.
- Schema كامل + migrations `drizzle/0001_b00_foundation.sql` و
  `drizzle/0002_quality_review_fixes.sql` (مُطبَّقة على Neon staging) و
  `drizzle/0003_b01_contacts_and_offer_immutability.sql` (عمودا
  `key_version` لتشفير بيانات الاتصال + trigger يمنع تعديل/حذف
  `offer_versions` — النسخ غير قابلة للتعديل على مستوى قاعدة البيانات).
- العقود المشتركة لـB01: `src/shared/contracts.ts` (كل مخططات طلبات
  B01 واستجاباتها)، `src/shared/pagination.ts` (cursor مستقر)،
  `src/infra/idempotency.ts` (مفتاح + hash canonical + replay آمن)،
  `src/infra/http.ts` (envelope + CSRF same-origin + no-store)،
  `src/infra/audit.ts` (audit + product events داخل نفس المعاملة)،
  `src/infra/crypto/contacts.ts` (AES-256-GCM لبيانات الاتصال، مفتاح
  منفصل `CONTACT_ENCRYPTION_KEY_V1` — لا تخزين plaintext أبدًا).
- التعارض C13: نقاط الإدارة الخمس (تقارير/تعليق/استئناف مجموعة/
  تعليق مستخدم) نُقلت من B02 إلى B01 بأمر المراجع؛ C14: نقطة
  `POST /groups/:id/share-intent` تحليلات مضافة (ليست إثبات إرسال).
- المسارات الموجودة: `/` و`/privacy` و`/terms` و`/api/v1/healthz` و
  `/sign-in` و`/sign-up` و`/account` و`/admin` (الأخيران محميّان بـClerk).
  مسارات B01 (مجموعات/مشاركات/دعوات/إدارة) منفَّذة على هذا الفرع
  (27 endpoint + healthz؛ انظر `docs/API_CONTRACTS.md`).
- المصادقة: Clerk حقيقي على staging (نسخة تطوير مجانية) — Google + كود
  إيميل + باسورد؛ SMS مقفول. انظر `docs/ADR-002-auth-clerk.md`.
  إعادة توجيه middleware أُصلحت في B01: الكود يمرّر signInUrl/signUpUrl
  إلى ClerkProvider، و`NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in` و
  `NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up` ضُبطا على Vercel (Preview)
  في 2026-11-29 16:03 EET.
- CI على `main` أخضر (13/13 على head B00 النهائي `d887f49`)؛ CI
  على PR #2 أخضر **6/6** (متحقق 2026-11-29 17:14 EET): build 39s،
  lint/typecheck/unit 28s، migration+integration 44s، Playwright smoke
  2m30s، secret scan 13s، audit (critical) 18s. فحص Vercel وحده فاشل
  (حد معدل Hobby) — انظر قسم الروابط.

## الخطوة التالية

**B01 مكتمل** — التنفيذ والتحقق والقبول الحي والتقرير النهائي
(`docs/reports/B01-implementation.md`) كلها منجزة. **إصلاح مركَّز
جارٍ الآن** (docs + تحقق، منها سير النشر المحكوم
`docs/DEPLOYMENT.md`)؛ بعده مباشرة قرار المراجعة من المؤسس على
PR #2. بعد الموافقة الصريحة فقط: B02، ثم B03. لا دمج ذاتي، لا نشر
إنتاجي، لا اشتراك مدفوع دون موافقة.

## المعوّقات المتبقية

| المعوّق | التفصيل |
|---|---|
| `staging-migrate` | migration `0003` طُبّقت بنجاح (تشغيل #6 `46276732385`، 2026-11-29 ~17:13 EET، 12 ثانية) بعد فشلين بإصلاحَي صلاحيات للمهاجر (ملكية الجداول الـ20، ثم sequence سجل drizzle) — التفاصيل في تقرير B01 §5. السجل الآن 3 صفوف. لا بيانات مُسّت. |
| حد Vercel | خطة Hobby حدّت deployments (أكثر من 100 في اليوم)؛ head الـPR `9f84312` بلا deployment حتى انتهاء الحد ("retry in 24 hours"، كود `api-deployments-young-hobby-team`، أول ظهور ~16:51 EET 2026-11-29، متوقع الانتهاء ~16:51 EET 2026-11-30)؛ الـpreview القانوني حي على `d56b689` (B01 كامل). ليس فشل كود. سير النشر المحكوم + مسار التعافي: `docs/DEPLOYMENT.md` §5–§6؛ تغيير الـIgnored Build Step نفسه خطوة dashboard للمنسق (المسار والنص الدقيق في `docs/DEPLOYMENT.md` §4). |
| Clerk للإنتاج | نسخة الإنتاج + خطة Pro (‏$25/شهر) اللازمة لـMFA الإداري قرار مؤسس لم يُتخذ بعد؛ نسخة التطوير الحالية لا تصلح للإنتاج. الدخول الإداري الإيجابي الحي غير مختبَر (يحتاج مسؤولًا مفعّلًا MFA). |
| Vercel MCP | وصول الـconnector لنطاق الفريق `ammar-and-asia` ما زال 403؛ الإعدادات تُدار عبر متصفح Vercel (مسجَّل الدخول). لا يؤثر على التشغيل. |
| الشروط/الخصوصية | صفحتا `/privacy` و`/terms` عنصران نائبان صريحان — النص القانوني النهائي قيد المراجعة، لم يُصغ بعد. |
| اختبار جهاز حقيقي | لم يُجرَ — يُسجَّل كـ "not run". |

## الأوامر السريعة

```bash
pnpm install && pnpm dev        # تطوير
pnpm lint && pnpm typecheck && pnpm test   # فحوصات
pnpm db:migrate                 # migrations (MIGRATION_DATABASE_URL فقط)
pnpm build && pnpm test:e2e     # بناء + Playwright
```
