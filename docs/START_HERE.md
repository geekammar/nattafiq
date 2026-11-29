# Nattafiq — START HERE

> **الحالة الحالية: B01 — تنفيذ المنتج الأساسي (مجموعات، عروض، انضمام، دعوات، حجز/انتظار، ثقة/إدارة) على الفرع `b01/core-product`، مبني على `main` المدموج `00a1441` (PR #1 دُمج 2026-11-29 14:23 EET).**
> آخر SHA على `main`: `00a1441263b57668df86d52a42ec205b938256f7`
> (دمج PR #1؛ لم يُنشأ أي نشر إنتاجي من الدمج — الـIgnored Build Step يمنع بناء الإنتاج).
> التقارير: `docs/reports/B00-foundation.md` (الأساس) و`docs/reports/B00-completion.md` (الإكمال التشغيلي)؛ تقرير B01 في `docs/reports/B01-implementation.md` عند اكتماله.

## ما هذا؟

نتفق (Nattafiq) — شراء جماعي بالرابط: عربي RTL، Mobile-first، بدون تطبيق
إلزامي. ليست متجرًا ولا محفظة مالية ولا Marketplace. العملة EGP فقط.
المجموعات العامة: الدفع عند الاستلام (COD) فقط. لا دفع مسبق، لا عربون،
لا Escrow، لا حفظ أموال في MVP.

## ابدأ من هنا

1. اقرأ `AGENTS.md` (قواعد العمل + ترتيب الأولوية).
2. اقرأ `docs/ADR-001-vercel-deployment.md` (Vercel يستبدل Render؛ التحقق مكتمل).
3. اقرأ `docs/ADR-002-auth-clerk.md` (Clerk موثّق لـstaging؛ نسخة تطوير فقط).
4. اقرأ `docs/ENVIRONMENT.md` (متغيرات البيئة والأدوار — أين تعيش وكيف تُضبط).
5. اقرأ `docs/CONTRADICTIONS.md` (كل تعارض وُجد وكيف حُسم).
6. اقرأ `docs/API_CONTRACTS.md` (قائمة الـendpoints — B00: manifest فقط).
7. الأصول حرفيًا: `docs/source/` (كل وثائق الهاندوف) و`docs/brand-kit/`.

## الروابط

- التقريران: `docs/reports/B00-foundation.md` و`docs/reports/B00-completion.md`
- لقطات الشاشة: `docs/reports/B00-screenshots/` (B01 في `docs/reports/B01-screenshots/`)
- الصحة (staging): `GET https://nattafiq-git-b01-core-product-ammar-and-asia.vercel.app/api/v1/healthz`
  → `{"status":"ok","buildSha":"...","db":"connected"}` (HTTP 200) — يُتحقق بعد أول نشر Preview من فرع B01.
  (رابط staging القديم من B00: `https://nattafiq-git-batch00-foundation-ammar-and-asia.vercel.app`.)
- GitHub: https://github.com/geekammar/nattafiq — PR #1 **مدموج** في `main` (`00a1441`)؛ فرع B01: `b01/core-product` (مسودة PR تُفتح لاحقًا، لا دمج ذاتي).
- Vercel staging (canonical): Preview لكل فرع تحت `ammar-and-asia`؛ الإنتاج معطّل عبر Ignored Build Step (يُتحقق: لا نشر إنتاجي من دمج PR #1).
- Neon staging: مشروع منفصل "Nattafiq Staging" (لا يُستخدم إنتاج `neondb` أبدًا للاختبار). سجل الـmigrations يحمل صفّي B00 (0001/0002)؛ migration `0003` في B01 تُطبَّق عبر `staging-migrate.yml` بعد الدمج، والمُهاجر يتعرّف على السجل ولا يعيد تطبيق ما طُبِّق. دور التشغيل `nattafiq_app` بلا DDL (CREATE على public/drizzle = false، DML على الجداول = true — مُتحقق 2026-11-29).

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
  مسارات B01 (مجموعات/مشاركات/دعوات/إدارة) قيد التنفيذ على هذا الفرع.
- المصادقة: Clerk حقيقي على staging (نسخة تطوير مجانية) — Google + كود
  إيميل + باسورد؛ SMS مقفول. انظر `docs/ADR-002-auth-clerk.md`.
- CI على `main` أخضر (13/13 على head B00 النهائي `d887f49`)؛ CI
  على فرع B01 يُشغَّل من `b01/core-product` (أُضيف لنطاق push في
  `.github/workflows/ci.yml`).

## الخطوة التالية

**تنفيذ B01** (هذا الفرع): مجموعات، عروض، انضمام، دعوات، حجز/انتظار،
بلاغات وإدارة، تحليلات المؤسس — ثم تقرير B01 ومراجعة المؤسس. بعد
الموافقة الصريحة فقط: B02، ثم B03. لا دمج ذاتي، لا نشر إنتاجي، لا
اشتراك مدفوع دون موافقة.

## المعوّقات المتبقية

| المعوّق | التفصيل |
|---|---|
| `staging-migrate` | أول dispatch (run 46262740233، commit 00a1441) فشل عند `CREATE SCHEMA IF NOT EXISTS "drizzle"` لأن `nattafiq_migrator` كان يفتقد `CREATE ON DATABASE`؛ أُصلح بـ`GRANT CREATE ON DATABASE nattafiq_staging` وإعادة التشغيل جارية. لا بيانات مُسّت. |
| إعادة توجيه middleware | `/account` و`/admin` من غير تسجيل دخول يتحولان إلى صفحة دخول Clerk المستضافة، لا إلى `/sign-in` الخاصة بالتطبيق — يحتاج `NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in` و`NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up` (Preview) + redeploy. في B01 يُسجَّل كمتغيرات مطلوبة، لا يُنفَّذ من الكود. |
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
