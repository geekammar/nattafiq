# Nattafiq — START HERE

> **الحالة الحالية: B00 — الأساس التشغيلي مكتمل، بانتظار قبول المصادقة الحي والتقرير النهائي.**
> آخر SHA على `batch00/foundation`: `3f00e95ed86186352b6b2e4b00933550b45000d3`
> (الأساس `main`: `269eb06` — يحتوي README + ملف فحص فقط؛ PR #1 مسودة، لم تُدمج).
> التقارير: `docs/reports/B00-foundation.md` (الأساس) و`docs/reports/B00-completion.md` (الإكمال التشغيلي).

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
- لقطات الشاشة: `docs/reports/B00-screenshots/`
- الصحة (staging): `GET https://nattafiq-git-batch00-foundation-ammar-and-asia.vercel.app/api/v1/healthz`
  → `{"status":"ok","buildSha":"3f00e95...","db":"connected"}` (HTTP 200)
- GitHub: https://github.com/geekammar/nattafiq — PR #1 (مسودة) `batch00/foundation` → `main`
- Vercel staging (canonical): https://nattafiq-git-batch00-foundation-ammar-and-asia.vercel.app
- Neon staging: مشروع منفصل "Nattafiq Staging" (لا يُستخدم إنتاج `neondb` أبدًا للاختبار).

## العمل الحالي (B00)

- الأساس: Next.js 15.5 App Router + TypeScript strict + Tailwind v4 +
  Drizzle + pg Pool (Node runtime فقط) + Zod + Vitest + Playwright.
- Schema كامل + migration `drizzle/0001_b00_foundation.sql` +
  `drizzle/0002_quality_review_fixes.sql` (مفتاح أجنبي مركّب ناقص + قيود
  عملة EGP) — مُطبَّقة ومُتحقَّقة على Neon staging (20 جدولًا، سجل
  migrations بصفّين، صلاحيات دور التشغيل مُتحقَّقة).
- المسارات الموجودة: `/` و`/privacy` و`/terms` و`/api/v1/healthz` و
  `/sign-in` و`/sign-up` و`/account` و`/admin` (الأخيران محميّان بـClerk).
- المصادقة: Clerk حقيقي على staging (نسخة تطوير مجانية) — Google + كود
  إيميل + باسورد؛ SMS مقفول. انظر `docs/ADR-002-auth-clerk.md`.
- CI على آخر HEAD أخضر بالكامل (13/13): lint/typecheck/unit (40/40)،
  integration على Postgres 16 حقيقي (10 اختبارات)، build، Playwright
  (desktop + mobile)، secret scan، dependency audit.

## الخطوة التالية

**مراجعة المؤسس لـB00** (تقرير الإكمال). بعد الموافقة الصريحة فقط:
B01 (مجموعات، عروض، انضمام، دعوات، حجز/انتظار)، ثم B02، ثم B03.
لا دمج ذاتي، لا نشر إنتاجي، لا اشتراك مدفوع دون موافقة.

## المعوّقات المتبقية

| المعوّق | التفصيل |
|---|---|
| قبول المصادقة الحي (5b/5c) | تسجيل دخول المستخدم التجريبي توقّف عند تحقق Device Trust (كود إيميل إلى zaidadamy+staging-test@gmail.com)؛ بانتظار الكود من المؤسس. بعدها: صفحة `/account` (ربط الهوية) و`/admin` (قائمة المسموحين + إعادة تحقق + MFA). |
| إعادة نشر Preview | `ADMIN_ALLOWLIST` أُضيف على Vercel (Preview) لكنه يحتاج redeploy ليأخذ مفعوله؛ إعادة النشر اليدوية تطلب كود تحقق يُرسل إلى zaidadamy@gmail.com. |
| Vercel MCP | وصول الـconnector لنطاق الفريق `ammar-and-asia` ما زال 403؛ الإعدادات تُدار عبر متصفح Vercel (مسجَّل الدخول). لا يؤثر على التشغيل. |
| Clerk للإنتاج | نسخة الإنتاج + خطة Pro (‏$25/شهر) اللازمة لـMFA الإداري قرار مؤسس لم يُتخذ بعد؛ نسخة التطوير الحالية لا تصلح للإنتاج. |
| إعادة توجيه middleware | `/account` و`/admin` من غير تسجيل دخول يتحولان إلى صفحة دخول Clerk المستضافة، لا إلى `/sign-in` الخاصة بالتطبيق — يحتاج `NEXT_PUBLIC_CLERK_SIGN_IN_URL` و`NEXT_PUBLIC_CLERK_SIGN_UP_URL` (Preview) + redeploy. تحسين موثّق، غير حاجب. |
| الشروط/الخصوصية | صفحتا `/privacy` و`/terms` عنصران نائبان صريحان — النص القانوني النهائي قيد المراجعة، لم يُصغ بعد. |
| اختبار جهاز حقيقي | لم يُجرَ — يُسجَّل كـ "not run". |

## الأوامر السريعة

```bash
pnpm install && pnpm dev        # تطوير
pnpm lint && pnpm typecheck && pnpm test   # فحوصات
pnpm db:migrate                 # migrations (MIGRATION_DATABASE_URL فقط)
pnpm build && pnpm test:e2e     # بناء + Playwright
```
