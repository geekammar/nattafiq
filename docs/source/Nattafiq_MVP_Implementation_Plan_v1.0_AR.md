# نتفق — MVP Implementation Plan v1.0
29 نوفمبر 2026 | خطة تنفيذ مقترحة، لا إثبات بناء أو إطلاق.

## 1. المرجع والهدف
تسري استراتيجية المنتج وUX وBrand Kit وDomain Architecture وDatabase Design وSecurity Architecture وTechnical Design. قواعد الأمن الأشد وتصحيحات schema في Technical Design تتقدم على النصوص الأقدم. الهدف إطلاق pilot محدود خلال يومي عمل (20 ساعة عمل تقريبًا، تقدير لا ضمان) لمجموعات شراء حقيقية منخفضة القيمة. لا اتصال بمشروعات نكمل/يكفي أو بياناتها. لا عربون أو escrow أو مدفوعات داخلية أو marketplace أو شراء مدار.

## 2. ترتيب الأولويات
P0: عرض موجود، public COD بمورد موافق، إنشاء ونشر ومشاركة وحجز كمية وتأكيد نهائي وتنفيذ خارجي واستلام وبلاغ وإدارة آمنة؛ private invite+approval وCOD/تحويل خارجي مشفر غير محمي؛ demand aggregation اهتمام ثم عرض FINAL؛ انتظار وإعادة تأكيد ونسخ عرض؛ قياس funnel. كل المسارات المنشورة يجب أن تكون مكتملة end-to-end. إذا ضاق الوقت يمكن تعطيل private external وdemand aggregation أولًا عبر server flags ثم private كله إن لم يكتمل؛ هذا pilot أضيق من MVP الكامل ويتطلب موافقة المؤسس. لا قص للأمان أو اختبارات المسار المفعّل. لا ادعاء توفر المسارات المعطلة.

## 3. جدول اليومين
| الفترة | العمل | بوابة الخروج |
|---|---|---|
| يوم 1، 0–3 ساعات | B00 foundation + تحقق الهوية والميزانية | CI أساس، schema وcontracts موحدة |
| يوم 1، 3–7 | B01 ثلاثة مسارات بالتوازي | PRs مستقلة واختبارات |
| يوم 1، 7–10 | دمج وتسوية، migration ثم staging | SHA مطابق، رحلة create/share/join |
| يوم 2، 0–5 | B02 ثلاثة مسارات بالتوازي | رحلة كاملة وحالات الفشل |
| يوم 2، 5–8 | دمج وQA آلي وإصلاحات مركزة | release candidate واحد |
| يوم 2، 8–10 | قبول staging وإعداد الإنتاج | قرار go/no-go وليس نشرًا تلقائيًا |

## 4. B00 — Foundation (عامل واحد)
- repo مستقل بعد موافقة المستخدم؛ main + PRs؛ تثبيت إصدارات Node/pnpm/Next/Drizzle متوافقة وlockfile، لا نسخ تطبيق سابق.
- استيراد المراجع والهوية، AGENTS.md يحدد source precedence؛ CSS tokens، RTL وlayout؛ فحص SVG العربي والتباين وتصحيح الاستخدام لا تغيير العلامة.
- Zod contracts/DTO/error conventions، route ownership manifest، money bigint، UTC، transaction wrapper pg TLS، group lock، audit/idempotency primitives؛ schema لكل MVP مع تصحيحات Technical Design: issuer scoped subject، membership منفصلة، private instructions versioned encrypted، rate limits، admin allowlist/session metadata؛ migrations يملكها عامل واحد.
- auth adapter + Clerk spike للتحقق من Google/email code/MFA/step-up/revocation/RTL والتكلفة؛ لا bypass إنتاجي. إذا لا مفاتيح استخدم fixtures معزولة CI فقط وأبلغ blocker.
- CI lint/typecheck/unit/real Postgres migration+integration/build/browser/secret scan؛ health SHA؛ .env.example بلا أسرار. لا إنشاء موارد مدفوعة أو نشر قبل الموافقة. VPS للتطوير فقط، البناء الثقيل في CI.
- قبول: PR draft، SHA، نتائج CI، contracts manifest، قائمة المخاطر، لا schema أو API ناقص غير معلن.

## 5. B01 — من الإنشاء إلى الحجز
| العامل | المهام | ملكية الملفات |
|---|---|---|
| A | إنشاء/نشر/offer versions، intent، read DTO، public join، capacity، invite/approve/withdraw/waitlist | modules/groups,offers,participation + API ذات الصلة |
| B | landing/create/preview/public share/private join/my groups، loading/error/stale states، RTL | app UI routes, components، API client فقط |
| C | auth guard integration، moderation/report/admin queue، rate limits، audit/analytics queries | modules/identity,trust,analytics + admin routes |
A/C لا يغيران schema/lockfile/contracts shared مباشرة؛ طلب تغيير إلى integrator مع test. B يستخدم typed mocks fixtures فقط في اختبارات لا runtime production. كل عامل يبدأ من نفس merged B00 SHA؛ PR draft إلى main؛ لا merges/deploys من العامل. Integration: A ثم C ثم B بعد تحديث كل فرع على main ومراجعة SHA الجديدة؛ CI كامل قبل كل دمج. staging migration gate قبل auto-deploy. أول staging ليست إطلاقًا: تعطيل الأوامر الناقصة وعدم عرض وعود دفع أو تنفيذ. اختبار real auth إن أمكن.

## 6. B02 — من الحجز إلى الاستلام
| العامل | المهام | ملكية الملفات |
|---|---|---|
| A | confirmation rounds، reaccept، execute unique، fulfillment snapshots وreceipt/issues، private external encrypted instructions/reports | modules/commitment,payment,fulfillment وAPI التابعة؛ أي تعديل participation يملكه A |
| B | شاشة تأكيد نهائي، organizer exception-first، my reservation، receipt/issue، share/reminder يدوي، privacy/terms placeholders للمراجعة | UI routes/components فقط |
| C | اختبارات authorization/CSRF/abuse، تعليق متزامن، admin MFA، funnel/kill switches، privacy DTO/OG/logs، runbooks | trust/identity/analytics/admin/security tests |
نفس قواعد الملكية. Integration A ثم C ثم B؛ لا تغيير مشترك إلا integrator. لا تخزين أموال أو بيانات بطاقات، لا دفع آلي، لا ادعاء توثيق المورد. اختبار private external يثبت encryption/versioning/no-store والمخاطر؛ إن لم يثبت يعطل المسار.

## 7. B03 — قبول وإصلاحات
QA مستقل (Muse أو متصفح آلي): exact staging SHA، حسابان مستقلان ومورد تجريبي، public COD end-to-end، private invite pending denial/approval، external risk، demand aggregation، stale price، waitlist، report/suspend، receipt؛ desktop وmobile viewport 360/390/430، keyboard/contrast/RTL. اختبارات PostgreSQL: 20 concurrent joins على آخر وحدة، duplicate execute، cross-group FK، confirm stale، execute vs withdraw/suspend/deadline، idempotency conflicting payload، exact minor money. اختبارات أمنية: private OG/cache، no PII logs، CSRF، XSS، rate limits، actual MFA/recovery/revocation، future flags fail closed. كل فشل يرفق خطوات وexpected/actual وSHA وseverity، إصلاح PR محدود وإعادة اختبار. اختبار هاتف حقيقي منفصل لا يعطل دمج التطوير، لا يعد مجتازًا دون دليل.

## 8. Release gates
- جميع checks المطلوبة خضراء على SHA المرشح، staging health SHA مطابق، migrations مثبتة، backup/restore rehearsal على DB منفصلة.
- لا P0/P1 auth/privacy/payment/consistency أو broken journey؛ لا skipped core tests. MFA إداري فعلي وstep-up وإدارة بلاغات تعمل؛ إذا لم يتوفر لا إطلاق عام.
- supplier قبول COD حقيقي، شروط وخصوصية ودعم واضحة بعد مراجعة مناسبة، لا ادعاء ضمان أو تحقق غير مثبت. اسم/علامة ودومين وتكلفة مزود الهوية تحتاج تحقق.
- production مستقل (Render/Neon/IdP)، runtime role بلا DDL، migration job protected exact SHA قبل deploy، auto deploy production off، موافقة المؤسس على SHA والنطاق. staging auto-deploy بعد CI/migration gate، إن تعذر الضبط استخدم نشر staging يدويًا حتى يثبت الترتيب. rollback artifact السابق فقط إذا schema متوافق، وإلا forward fix أو restore بموافقة. لا نشر أعمى لـmain.
- pilot محدود مع مجموعة واحدة ومورد معروف؛ لا عمومية قبل التحقق. قياس group_completed الحقيقي وjoin/share intent وconversion؛ لا بيانات اختبار في metrics الإنتاج.

## 9. آلية التقارير وإدارة العمل
كل agent يقدم branch/PR/base/head SHA، الملفات المتغيرة، القرارات والانحرافات، أوامر ونتائج الاختبارات مع روابط CI، blockers، screenshot/QA evidence، migration impact، handoff. لا يقرر الدمج أو الإنتاج. المؤسس/المراجع يقرر بعد فحص diff وCI. تقارير Drive اختيارية في مجلد مستقل بعد موافقة؛ لا استخدام مجلد نكمل. استخدم worktrees منفصلة، لا تعديل checkout مشترك. لا تدفع تكلفة جديدة دون موافقة. إذا تعذر تشغيل 3 عمال، A وB بالتوازي ثم C، ولا تتجاوز gates.

## 10. First execution prompt
استخدم الملف Nattafiq_B00_Foundation_Prompt.md. يبدأ الآن B00 فقط، لا تشغيل العمال قبل قبول foundation. لا توجد موارد منشأة أو اختبارات منفذة ضمن هذه الوثيقة. تقديرات الوقت وخطة cutline وتوزيع الملكية مقترحات تنفيذية، لا تعهد بالموعد.
