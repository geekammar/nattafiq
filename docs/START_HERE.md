# Nattafiq — START HERE

> **الحالة الحالية: B00 — الأساس (مسودة، محلي فقط، لم يُدفع ولم يُنشر).**
> آخر SHA على `batch00/foundation`: `e8157c6c31a00a5dd696c8d1ed1edc19a2d5c231`
> (الأساس `main`: `cfca019a71a6131de1a96e85be33778530432931`).
> التقرير الكامل: `docs/reports/B00-foundation.md`.

## ما هذا؟

نتفق (Nattafiq) — شراء جماعي بالرابط: عربي RTL، Mobile-first، بدون تطبيق
إلزامي. ليست متجرًا ولا محفظة مالية ولا Marketplace. العملة EGP فقط.
المجموعات العامة: الدفع عند الاستلام (COD) فقط. لا دفع مسبق، لا عربون،
لا Escrow، لا حفظ أموال في MVP.

## ابدأ من هنا

1. اقرأ `AGENTS.md` (قواعد العمل + ترتيب الأولوية).
2. اقرأ `docs/ADR-001-vercel-deployment.md` (Vercel يستبدل Render).
3. اقرأ `docs/CONTRADICTIONS.md` (كل تعارض وُجد وكيف حُسم).
4. اقرأ `docs/API_CONTRACTS.md` (قائمة الـendpoints — B00: manifest فقط).
5. الأصول حرفيًا: `docs/source/` (كل وثائق الهاندوف) و`docs/brand-kit/`.

## الروابط

- التقرير: `docs/reports/B00-foundation.md`
- لقطات الشاشة: `docs/reports/B00-screenshots/`
- الصحة: `GET /api/v1/healthz` (محلي: `http://localhost:3000/api/v1/healthz`)
- GitHub repo: **لم يُنشأ بعد** — الإنشاء قرار/إجراء المؤسس (لا وصول متاح في B00).
- Vercel staging: **لم يُنشأ بعد** — انظر المعوّقات أدناه.
- Neon: **لم يُنشأ بعد** — انظر المعوّقات أدناه.

## العمل الحالي (B00)

- الأساس: Next.js 15.5 App Router + TypeScript strict + Tailwind v4 +
  Drizzle + pg Pool (Node runtime فقط) + Zod + Vitest + Playwright.
- Schema كامل + migration `drizzle/0001_b00_foundation.sql` + اختبارات
  وحدة وتكامل (Postgres حقيقي) وsmoke في المتصفح.
- المسارات الموجودة فقط: `/` و`/privacy` و`/terms` و`/api/v1/healthz`.
- لا Clerk SDK مثبت — Clerk مرشّح لم يُعتمد بعد.

## الخطوة التالية

**مراجعة المؤسس لـB00** (هذا التقرير). بعد الموافقة الصريحة فقط:
B01 (مجموعات، عروض، انضمام، دعوات، حجز/انتظار)، ثم B02، ثم B03.
لا دمج ذاتي، لا نشر إنتاجي، لا اشتراك مدفوع دون موافقة.

## المعوّقات (BLOCKED — لم تُحل في B00)

| المعوّق | التفصيل |
|---|---|
| GitHub | متصل باسم geekammar (Ammar Jaber)، ولا يوجد repo باسم nattafiq. محاولة إنشاء `geekammar/nattafiq` خاص أعادت 403 لأن تطبيق GitHub المتصل لا يستطيع إنشاء repositories. **الإجراء المطلوب من المؤسس:** إنشاء الـrepo الخاص الفارغ بنفسه وإضافته إلى تثبيت تطبيق Muse GitHub قبل أن يمكن دفع فرع `batch00/foundation`. |
| Vercel | متصل بهوية مختلفة، zaidadamy على خطة Hobby، ونطاق الفريق (ammar-and-asia) يعيد 403. لم يُنشأ أي مشروع، والإنتاج منفصل عمدًا حتى يمنح المؤسس الوصول إلى ذلك الفريق أو يؤكد الحساب/الفريق الصحيح. لم يُتحقق بعد من دعم الخطة لـ deployment protection / aliases / Git integration / manual exact-SHA promotion / تعطيل النشر الإنتاجي التلقائي — يجب التحقق قبل ربط `main`. |
| Neon | لا connector/حساب متاح. لا قواعد بيانات staging/production. الاختبارات تعمل على Postgres محلي (16.15) وPostgres 16 في CI فقط. |
| Clerk (auth) | مرشّح لم يُعتمد؛ لا connector، لا مفاتيح، لا تحقق من Google/email/MFA/revocation/التكلفة. الـadapter يفشل مغلقًا عند غياب المفاتيح. |
| الشروط/الخصوصية | صفحتا `/privacy` و`/terms` عنصران نائبان صريحان — النص القانوني النهائي قيد المراجعة، لم يُصغ بعد. |
| اختبار جهاز حقيقي | لم يُجرَ — يُسجَّل كـ "not run". |

## الأوامر السريعة

```bash
pnpm install && pnpm dev        # تطوير
pnpm lint && pnpm typecheck && pnpm test   # فحوصات
pnpm db:migrate                 # migrations (MIGRATION_DATABASE_URL فقط)
pnpm build && pnpm test:e2e     # بناء + Playwright
```
