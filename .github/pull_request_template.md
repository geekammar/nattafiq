## ماذا يغيّر هذا الـPR؟

<!-- ملخص قصير: الملفات والقرارات والانحرافات عن docs/source. -->

## SHA

- Base SHA:
- Head SHA:
- آخر SHA مقبول (إن وجد):

## الفحوصات (ضع رابط التشغيل ونتيجته — "لم يُشغَّل" ليست "ناجحة")

- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm test:unit`
- [ ] `pnpm test:db` (Postgres حقيقي)
- [ ] `pnpm build`
- [ ] `pnpm test:e2e` (Playwright: desktop 1280 + mobile 390)
- [ ] فحص الأسرار + `pnpm audit --audit-level=critical`
- رابط تشغيل CI:

## Migrations

- [ ] لا يوجد تغيير في الـschema
- [ ] يوجد migration جديد: `drizzle/____.sql`
  - متوافق توسّعيًا (expand-compatible)؟ نعم / لا — وضّح
  - تم اختباره من قاعدة فارغة وإعادة التشغيل آمنة؟

## المخاطر والأسئلة المفتوحة

<!-- ما الذي قد يكسر شيئًا؟ ما الذي يحتاج قرار المؤسس؟ -->

## ملاحظات المراجعة

- لا دمج ذاتي (no self-merge). الدمج قرار المؤسس/المراجع.
- لا أسرار إنتاج في هذا الـPR أو في وظائف CI.
- لا نشر إنتاجي من هذا الـPR.
