# -*- coding: utf-8 -*-
"""Generate the B01 interim progress report as a .docx (Arabic, RTL)."""
from docx import Document
from docx.shared import Pt, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT

OUT = "/home/hatch/workspace/nattafiq/docs/reports/B01-progress-report.docx"

doc = Document()
doc.core_properties.title = "Nattafiq — B01 Progress Report (Interim)"

style = doc.styles["Normal"]
style.font.name = "Calibri"
style.font.size = Pt(12)
style.paragraph_format.space_after = Pt(6)


def p(text, bold=False, size=None, align=WD_ALIGN_PARAGRAPH.RIGHT):
    par = doc.add_paragraph()
    par.alignment = align
    run = par.add_run(text)
    run.bold = bold
    if size:
        run.font.size = Pt(size)
    return par


def h(text, level=1):
    par = doc.add_heading(level=level)
    par.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    run = par.add_run(text)
    run.bold = True
    return par


def bullet(text):
    par = doc.add_paragraph(style="List Bullet")
    par.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    par.add_run(text)
    return par


def table(headers, rows):
    t = doc.add_table(rows=1, cols=len(headers))
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    hdr = t.rows[0].cells
    for i, htxt in enumerate(headers):
        hdr[i].text = ""
        par = hdr[i].paragraphs[0]
        par.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        run = par.add_run(htxt)
        run.bold = True
    for row in rows:
        cells = t.add_row().cells
        for i, val in enumerate(row):
            cells[i].text = ""
            par = cells[i].paragraphs[0]
            par.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            par.add_run(val)
    doc.add_paragraph()
    return t


# ---- Title ----
p("نتفق (Nattafiq) — تقرير تقدّم B01", bold=True, size=20)
p("تقرير مرحلي — وليس التقرير النهائي", bold=True, size=14)
p("التاريخ: 29 نوفمبر 2026 — 15:27 بتوقيت القاهرة", size=11)
p("الأساس: main بعد دمج PR #1 — SHA ‏00a1441263b57668df86d52a42ec205b938256f7", size=11)
p("الفرع: b01/core-product (محلي — لم يُرفع بعد، ولا يوجد draft PR بعد)", size=11)

h("الخلاصة أولًا", 1)
p("لا — B01 لم يكتمل بعد. هذا تقرير تقدّم مرحلي بُني على حقائق موثّقة حتى لحظة كتابته، "
  "وليس التقرير النهائي للتنفيذ. الأساس كله متحقق، ومسارا التجارة والثقة/الإدارة "
  "مكتوبان ومثبّتان محليًا، ومسار الواجهات ما زال قيد التنفيذ. لم يبدأ بعد: التحقق الكامل "
  "بالاختبارات، وCI على فرع B01، والنشر على staging، والقبول الحي بحسابين.", size=12)

h("1 — الأساس (Baseline): كلّه متحقق بدليل", 1)
table(
    ["البند", "الحكم", "الدليل"],
    [
        ["دمج PR #1", "PASS",
         "مدموج 14:23 EET؛ main = 00a1441؛ merge commit ‏00a1441263b57668df86d52a42ec205b938256f7"],
        ["لا نشر إنتاجي من الدمج", "PASS",
         "فحص Vercel ‏14:33: لا يوجد deployment إنتاجي للـmerge commit؛ Ignored Build Step مؤكد"],
        ["عزل staging عن الإنتاج", "PASS",
         "Neon ‏14:36: مشروع الإنتاج لم يُلمس (فرع واحد، قاعدة neondb واحدة)؛ staging مشروع منفصل"],
        ["دور التشغيل لا يستطيع DDL", "PASS",
         "nattafiq_app: ‏CREATE=false على public وعلى drizzle؛ DML على groups=true"],
        ["workflow الـmigration", "PASS",
         "التشغيل #3 (run ‏46263539602) نجح: السجل صفّان فقط (0001+0002) بلا إعادة، و20 جدولًا"],
    ],
)
p("ملاحظة: التشغيلان الأولان للـmigration فشلا قبل النجاح، وأُصلحا بصلاحيتين مفقودتين "
  "لدور الـmigrator ‏(CREATE ON DATABASE ثم DML على جدول السجل). لا بيانات تأثرت. "
  "وطُلب أيضًا إصلاح سكربت الـmigration ليطبع سبب الخطأ الحقيقي بدل إخفائه.", size=11)

h("2 — ما تم تنفيذه حتى الآن (فرع b01/core-product محليًا)", 1)
p("العقود المشتركة والـmigration ‏(commit ‏691fcce):", bold=True)
bullet("عقود Zod مشتركة، معالجة Idempotency-Key، ترقيم cursor، تشفير بيانات التواصل، "
       "وmigration ‏0003_b01_contacts_and_offer_immutability.sql (توليد ذاتي للصلاحيات لدور التشغيل).")
bullet("تحديث manifest الـendpoints وdocs/API_CONTRACTS.md وdocs/CONTRADICTIONS.md ‏(C13: "
       "إدارة التقارير والإيقاف انتقلت من B02 إلى B01 بقرار المراجعة) وSTART_HERE.")
p("الثقة والإدارة والتحليلات ‏(commit ‏29d6b39):", bold=True)
bullet("مسارات: تقارير الإساءة، قائمة تقارير الإدارة ومراجعتها، إيقاف/استئناف المجموعات، "
       "إيقاف المستخدمين، نية المشاركة (share-intent).")
bullet("خدمات trust وidentity وanalytics، واختبار integration ‏(838 سطرًا) يغطي المسارات "
       "السلبية والإيجابية للإدارة.")
p("التجارة ‏(Commerce Core) ‏(commit ‏3d4e8b2):", bold=True)
bullet("21 مسار API: إنشاء المجموعات ومسوداتها ونشرها وإلغاؤها، العروض، الدعوات الخاصة "
       "واستردادها وإلغاؤها، الانضمام وتغيير الكمية وقبول العرض والانسحاب والترقية من الانتظار، "
       "والموافقة/الرفض على طلبات الانضمام الخاصة.")
bullet("خدمات groups ‏(1390 سطرًا) وparticipation ‏(1161 سطرًا) وoffers، واختبار integration ‏"
       "(828 سطرًا) للسعة والتزامن وعدم الحجز الزائد والـidempotency.")
p("الواجهات ‏(Workstream B) — قيد التنفيذ، غير مثبّت بعد:", bold=True)
bullet("21 ملفًا قيد الكتابة: صفحات المجموعات والدعوات ومجموعاتي وحجوزاتي، ومكوّنات "
       "معالج الإنشاء (3 خطوات) والانضمام والمشاركة (WhatsApp/Telegram/نسخ الرابط)، "
       "واختبار Playwright ‏b01.spec.ts.")

h("3 — جرد الـendpoints المنفذة", 1)
p("كل مسارات B01 في API_CONTRACTS.md ما عدا الواجهات الإدارية المبنية أيضًا: "
  "POST /groups، ‏GET /groups/public/:slug، ‏GET /groups/:id، ‏GET /me/groups، "
  "‏GET /groups/:id/participants، ‏GET /me/participations/:id، ‏PATCH /groups/:id/draft، "
  "‏POST /groups/:id/publish، ‏POST /groups/:id/offers، ‏POST /groups/:id/cancel، "
  "‏POST /groups/:id/invitations، ‏POST /invitations/redeem، ‏POST /invitations/:id/revoke، "
  "‏POST /groups/:id/join، ‏POST /participations/:id/approve، ‏POST /participations/:id/reject، "
  "‏PATCH /participations/:id/quantity، ‏POST /participations/:id/accept-offer، "
  "‏POST /participations/:id/withdraw، ‏POST /participations/:id/promote، ‏POST /groups/:id/reports — "
  "إضافة إلى مسارات الإدارة ‏(GET /admin/reports، ‏POST /admin/reports/:id/review، "
  "‏POST /admin/groups/:id/suspend|resume، ‏POST /admin/users/:id/suspend) وPOST /groups/:id/share-intent.", size=11)

h("4 — ما لم يتم بعد", 1)
bullet("إكمال مسار الواجهات وتثبيته محليًا.")
bullet("تشغيل مجموعة الاختبارات كاملة محليًا (lint، typecheck، unit، build) — واختبارات "
       "الـintegration على Postgres حقيقي في CI (لا يوجد Postgres محلي).")
bullet("رفع الفرع إلى GitHub وفتح draft PR #2.")
bullet("CI أخضر على فرع B01، ونشر staging، والتحقق من الـSHA والصحة الحية.")
bullet("قبول حي بمتصفحين وحسابين اختبار مستقلين: منظم ينشئ وينشر ويشارك الرابط ← "
       "مستخدم آخر يفتحه ويسجّل دخوله وينضم ويحجز كمية ← تقدّم المجموعة يتحدث ← "
       "المنظم يرى المشاركة؛ إضافة إلى الدعوات الخاصة ورفض العرض القديم وحجز آخر وحدة "
       "بالتزامن والانسحاب والانتظار والإشراف.")
bullet("التقرير النهائي العربي لـB01 مع مصفوفة القبول.")

h("5 — المعوّقات والملاحظات", 1)
bullet("لا معوّق حاجب معروف. فريق التنفيذ ما زال يعمل؛ آخر نشاط مسجّل قبل كتابة هذا التقرير بقليل.")
bullet("الدخول الإداري الإيجابي (مسؤول مفعّل MFA يصل ‎/admin) ما زال غير مختبَر من B00 — "
       "يحتاج تفعيل TOTP على حساب إداري.")
bullet("قرار Clerk Pro للإنتاج (25 دولارًا/شهر) لم يُتخذ بعد.")
bullet("اختبار جهاز حقيقي: لم يُجرَ (not run) — وليس بوابة لـB01.")

h("6 — الروابط", 1)
bullet("المستودع: https://github.com/geekammar/nattafiq")
bullet("PR #1 (مدموج): https://github.com/geekammar/nattafiq/pull/1")
bullet("تشغيل migration الناجح: https://github.com/geekammar/nattafiq/actions/runs/46263539602")
bullet("Staging (B00): https://nattafiq-git-batch00-foundation-ammar-and-asia.vercel.app")
bullet("تقرير إكمال B00: docs/reports/B00-completion.md في المستودع")

doc.save(OUT)
print("saved:", OUT)
