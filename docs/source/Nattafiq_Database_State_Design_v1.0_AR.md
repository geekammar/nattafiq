# نتفق — Database & State Design v1.0
الحالة: مواصفات مقترحة للتنفيذ، 28 نوفمبر 2026. المرجع: Nattafiq_Domain_System_Architecture_v1.0_AR.md، ووثيقتا Product Strategy وUX. لا migrations منفذة أو اختبارات تشغيلية بعد.

## 1. قواعد التخزين
PostgreSQL/Drizzle/Neon مقترحة؛ UUID داخلي، timestamptz UTC، EGP قرش bigint مع حدود تطبيقية تمنع overflow، لا float. كل جدول له id إلا الجداول ذات المفتاح المركب، created_at، وupdated_at للكيانات المتغيرة. FK ON DELETE RESTRICT للسجلات التجارية. بيانات الاختبار منفصلة عن الإنتاج. لا حذف صلب للاتفاقات المنشورة؛ سياسة حذف/إخفاء PII لاحقًا. أسماء الحالات أدناه canonical؛ لا حالات مشتقة مخزنة كـREADY.

## 2. قاموس الجداول
الحقول غير الموسومة ? مطلوبة، وFK تعني مفتاحًا خارجيًا. حقول الوقت timestamps. نصوص المستخدم محدودة الطول ومتحقق منها على الخادم.

| الجدول | الحقول الأساسية | القيود |
|---|---|---|
| users | id, auth_subject, display_name, contact_private?, contact_verified_at?, created_at | unique auth_subject؛ لا اسم كأساس هوية |
| sessions | وفق مزود الهوية المختار | لا تخزين token خام؛ التفاصيل مؤجلة للمرحلة الأمنية |
| groups | id, owner_id FK users, public_slug, intent, visibility, payment_policy, fulfillment_policy, product_kind, lifecycle, moderation, min_units, max_units?, current_offer_version_id?, collection_deadline, confirmation_deadline?, fulfillment_due_at?, revision, created_at, updated_at | unique slug؛ min>0؛ max>=min؛ policy allowlist؛ revision>=0 |
| supplier_references | id, group_id FK, name, public_reference_url?, private_contact?, created_at | لا تمثل موردًا موثقًا |
| offer_versions | id, group_id FK, version_no, title, description, unit_label, currency, pricing_kind, unit_price_minor?, reference_price_minor?, extra_per_unit_minor, extra_per_participant_minor, supplier_reference_id?, supplier_snapshot?, supplier_acceptance_source?, supplier_acceptance_at?, delivery_terms, cancellation_terms, created_by, created_at | unique(group_id,version_no)؛ immutable؛ قيم مالية >=0؛ سعر FINAL مطلوب ومصدر قبول المورد العام قبل التأكيد |
| invitations | id, group_id FK, token_hash, expires_at, revoked_at?, created_by | unique token_hash؛ دعوة ليست صلاحية إدارة |
| participations | id, group_id FK, user_id FK, state, quantity, accepted_offer_version_id?, accepted_at?, waitlisted_at?, created_at, updated_at | unique(group_id,user_id)؛ quantity>0؛ لا عداد مكرر |
| confirmation_rounds | id, group_id FK, offer_version_id FK, status, deadline, opened_by, closed_at? | unique partial group_id where status=OPEN |
| confirmations | id, group_id FK, round_id FK, participation_id FK, offer_version_id FK, quantity, total_minor, confirmed_at, invalidated_at? | unique(round_id,participation_id)؛ الكمية والمبلغ snapshot؛ لا تعديلهما |
| external_payment_records | id, group_id FK, participation_id FK, order_id?, offer_version_id FK, amount_minor, kind, state, reported_by, acknowledged_by?, reported_at, acknowledged_at?, reference_note? | لا سجل بنك أو أسرار؛ المبلغ موجب؛ السجل مرتبط بالاتفاق؛ لا أموال داخل المنصة |
| fulfillment_orders | id, group_id FK, offer_version_id FK, round_id FK, executed_by, external_reference?, quantity_total, total_minor, currency, supplier_snapshot, terms_snapshot, executed_at | unique group_id؛ immutable؛ تسجيل تنفيذ خارجي لا شراء آلي |
| fulfillment_items | id, group_id FK, order_id FK, participation_id FK, quantity, total_minor, state, reported_at?, received_at?, issue_code?, resolved_at? | unique(order_id,participation_id)؛ snapshot ثابت للكمية والمبلغ |
| abuse_reports | id, group_id FK, reporter_id?, reason_code, details?, state, reviewed_by?, resolution?, resolved_at? | الحد من البلاغات؛ تفاصيل غير عامة |
| audit_events | id, group_id?, actor_id?, action, entity_type, entity_id, safe_before?, safe_after?, reason_code?, correlation_id, occurred_at | append-only؛ منع secrets وPII غير ضرورية |
| product_events | id, group_id?, pseudonymous_actor?, event_name, dedupe_key?, safe_properties, occurred_at | unique dedupe_key إن وجد؛ بلا بيانات اتصال |
| idempotency_records | actor_id, command, key, request_hash, result_code, result_resource_id?, created_at, expires_at | primary key(actor_id,command,key)؛ نتيجة محدودة لا PII |

ملاحظة: بيانات التحويل الخارجية الخاصة إن لزم تخزن في جدول private_payment_instructions (group_id, protected_value, updated_at)، مقيدة بالمالك والمشارك المؤكد، لا تظهر في العرض أو السجل العام. لا تخزين صور إيصالات في MVP. تفاصيل التشفير في Security Design.

## 3. العلاقات والقيود المركبة
تضاف UNIQUE(group_id,id) في offer_versions, participations, confirmation_rounds, fulfillment_orders, supplier_references. كل FK تابع حساس يحمل group_id: (group_id,participation_id)، (group_id,offer_version_id)، (group_id,round_id)، (group_id,order_id)، (group_id,supplier_reference_id). current_offer_version_id يرتبط بـ(group_id,id) في offer_versions؛ ينشأ group بلا نسخة ثم تضاف النسخة داخل المعاملة. confirmation ترتبط بنسخة الجولة نفسها عبر UNIQUE(group_id,id,offer_version_id) في rounds. لا FK يسمح بربط حجز مجموعة بعرض أخرى. توافق roster مع التأكيدات يفرض داخل المعاملة. تفاصيل auth schema حسب المزود.

```mermaid
erDiagram
 USERS ||--o{ GROUPS : owns
 GROUPS ||--o{ OFFER_VERSIONS : versions
 GROUPS ||--o{ PARTICIPATIONS : collects
 USERS ||--o{ PARTICIPATIONS : joins
 GROUPS ||--o{ CONFIRMATION_ROUNDS : opens
 OFFER_VERSIONS ||--o{ CONFIRMATION_ROUNDS : freezes
 CONFIRMATION_ROUNDS ||--o{ CONFIRMATIONS : collects
 PARTICIPATIONS ||--o{ CONFIRMATIONS : accepts
 GROUPS ||--o| FULFILLMENT_ORDERS : executes
 FULFILLMENT_ORDERS ||--o{ FULFILLMENT_ITEMS : contains
 PARTICIPATIONS ||--o{ EXTERNAL_PAYMENT_RECORDS : reports
```

## 4. الحالات القانونية
Group lifecycle: DRAFT, COLLECTING, CONFIRMING, ORDERED, FULFILLING, COMPLETED, CLOSED_WITH_ISSUES, CANCELLED, EXPIRED. moderation مستقل ACTIVE/SUSPENDED. الانتقالات:
| من | إلى | الفاعل والشرط |
|---|---|---|
| DRAFT | COLLECTING | owner، سياسات صالحة ومهلة مستقبلية |
| COLLECTING | CONFIRMING | owner، عرض FINAL صالح، إقرار المورد إن عام، كمية RESERVED/CONFIRMED للنسخة الحالية >= min، جولة واحدة |
| CONFIRMING | COLLECTING | owner أو انتهاء جولة مع بقاء مهلة التجميع/تمديد معلن قبل الانتهاء؛ إبطال الجولة |
| CONFIRMING | ORDERED | owner، جولة OPEN، وقت صالح، كل شروط التنفيذ، roster مؤكد صالح >= min |
| ORDERED | FULFILLING | owner يسجل بدء التسليم |
| FULFILLING | COMPLETED | كل عناصر roster RECEIVED بتأكيد أصحابها |
| ORDERED/FULFILLING | CLOSED_WITH_ISSUES | نتائج جميع العناصر نهائية ووجود مشكلة موثقة؛ لا اعتبارها نجاحًا |
| DRAFT/COLLECTING/CONFIRMING | CANCELLED | owner قبل التنفيذ، سبب، إغلاق الجولة وإلغاء الحجوزات؛ لا رد آلي للأموال |
| COLLECTING/CONFIRMING | EXPIRED | النظام وفق مهلة المرحلة؛ إغلاق الجولة والحجوزات |

الحالات النهائية لا تعاد فتحها. SUSPENDED يمنع التغييرات التجارية والانضمام والتنفيذ؛ يسمح للعضو المخول بالقراءة الخاصة والبلاغ وتسجيل نتيجة استلام طلب سابق بطريقة آمنة. لا تعديل حالة تاريخية بواسطة الإدارة؛ قرارات المراجعة audit.

Participation: PENDING_APPROVAL, INTERESTED, RESERVED, WAITLISTED, CONFIRMED, WITHDRAWN, REJECTED, EXPIRED, ORDERED, NOT_SELECTED, CANCELLED. الخاص يحتاج دعوة صالحة وموافقة؛ بعد القبول ينتقل إلى INTERESTED أو RESERVED أو WAITLISTED. INTERESTED -> RESERVED/WAITLISTED بعد قبول FINAL. RESERVED -> CONFIRMED داخل الجولة الحالية فقط. تغيير جوهري -> INTERESTED مع إلغاء قبول النسخة والجولة القديمة (تبقى الأدلة التاريخية). إعادة جولة دون تغيير عرض -> RESERVED. الانسحاب قبل التنفيذ -> WITHDRAWN؛ لا تحرير سعة بعد التنفيذ. التنفيذ يثبت CONFIRMED الصالح إلى ORDERED ويغلق غير المختارين NOT_SELECTED. الانتهاء/الإلغاء يغلق غير النهائي. إعادة انضمام WITHDRAWN قبل المهلة مسموحة بنفس الصف مع إعادة تحقق؛ REJECTED لا يعاد دون دعوة جديدة وموافقة. WAITLISTED لا يستهلك سعة. Fulfillment item: PENDING -> REPORTED_DELIVERED -> RECEIVED (المشارك وحده)، أو ISSUE_OPEN -> RECEIVED/FAILED (FAILED نتيجة موثقة لا استرداد مالي). يجوز تأكيد RECEIVED مباشرة من المشارك بعد ORDERED. لا يغير المنظم RECEIVED نيابة عنه.

Round: OPEN -> SUPERSEDED / EXPIRED / EXECUTED / CANCELLED. Payment report: REPORTED -> ACKNOWLEDGED / DISPUTED، DISPUTED -> ACKNOWLEDGED أو VOIDED مع سبب؛ refund report مستقل kind=REFUND_REPORTED؛ لا refund provider. ACKNOWLEDGED مجرد إقرار خارجي، لا إثبات بنك.

## 5. السياسات
MVP allowlist: PRIVATE+EXTERNAL_ORGANIZER+ORGANIZER أو SUPPLIER؛ PRIVATE+COD+ORGANIZER أو SUPPLIER؛ PUBLIC_LINK+COD+SUPPLIER. PRIVATE فقط للخطط الرقمية المسموح بها؛ COD لا يستخدم للرقمي دون تسليم مناسب. بعد النشر visibility/payment/fulfillment ثابتة. DEPOSIT_COD وPROTECTED وMANAGED مؤجلة ومرفوضة بالخادم؛ لا جداول مالية مستقبلية وهمية. KNOWN_OFFER يتطلب FINAL للنشر؛ SEEK_OFFER يسمح ESTIMATE أو UNKNOWN ولا يعد السعر نهائيًا. بيانات المورد من المنظم وليست توثيقًا مستقلًا.

## 6. الحسابات والقيود
min_units >0؛ max_units اختياري لكن يطبق حد أمان افتراضي 10000 وحدة للمجموعة و1000 لكل مشارك (مقترح قابل للضبط). reserved = SUM(quantity) حيث RESERVED/CONFIRMED وقبول النسخة الحالية؛ confirmed = SUM تأكيدات الجولة المفتوحة المطابقة للكمية والنسخة وغير المبطلَة. group ready مشتقة فقط. interest/waitlist/pending لا تحتسب. total = qty*(unit_price+extra_per_unit)+extra_per_participant. سعر مرجعي للوحدة اختياري؛ savings comparison على سعر الوحدة دون مصاريف مع توضيح ذلك. لا توزيع مصاريف متغير في MVP؛ كل التكلفة قبل التأكيد. حد المال 10000000000 قرش للعملية (مقترح) مع حساب bigint وتحويل آمن عند JSON كسلسلة عشرية. reference price أقل من الجماعي لا يعرض كتوفير. الإلغاء لا يساوي استردادًا.

## 7. المعاملات والتزامن
READ COMMITTED مع قفل صف group أولا لكل write حساس؛ جميع الوحدات تتبع ترتيب group ثم participation حسب id ثم round ثم records؛ لا side effects خارجية داخل المعاملة. بعد الحصول على القفل يستخدم clock_timestamp() مرة للتحقق من المهلة، لا now() المجمّد قبل الانتظار. تحقق الصلاحية والنسخة والحالة تحت القفل. idempotency للأوامر الحرجة: مفتاح client عشوائي مع hash canonical payload؛ قيد فريد؛ يعاد التحقق من هوية actor عند replay، لا إعادة آثار؛ نتيجة نجاح ضمن نفس transaction؛ تعارض hash يرفض. TTL مقترح 7 أيام، قيود الأعمال الدائمة تمنع تكرار الطلب حتى بعد انتهاء TTL. أخطاء serialization/deadlock تعاد بمحاولات محدودة. لا إعادة تنفيذ عملية خارجية آليًا.

```text
reserve(actor, group, qty, expectedOffer, key):
  BEGIN; lock group; authorize actor; validate active/collecting/time/policy
  check idempotency; validate current offer and participant approval
  read current reserved sum excluding own existing reservation
  if qty exceeds capacity: reject or explicit waitlist opt-in
  upsert one participation; write audit and deduplicated event; save result; COMMIT

execute(owner, group, round, expectedOffer, key):
  BEGIN; lock group; authorize owner; check idempotency
  validate active/confirming/time/current round/current offer/final terms/supplier acceptance
  select valid confirmed participants; assert sum >= min and <= effective max
  insert unique order snapshot and one item per participant
  freeze roster; mark others NOT_SELECTED; close round EXECUTED; set group ORDERED
  write audit/event/result; COMMIT
```

withdraw/confirm/publishOffer/openRound/suspend/expire تستخدم نفس القفل. confirm يتحقق من qty وtotal المحسوبين خادميًا وexpected round/offer؛ لا تعديل كمية أثناء CONFIRMING (انسحاب ثم إعادة فتح إن لزم). publishOffer قبل التنفيذ فقط، ينشئ نسخة جديدة ويلغي الجولة ويعيد المشاركين المتأثرين إلى INTERESTED؛ لا تعديل نسخة منشورة. waitlist MVP دعوة يدوية بحسب أقدم مشارك مناسب للسعة، لا حجز تلقائي؛ قبول الدعوة يعيد فحص السعة، دون وعد بالضمان. الموعد: collection_deadline للتجميع، confirmation_deadline للجولة، fulfillment_due_at إرشادي بعد التنفيذ. انتهاء صلاحية الجولة لا يسمح بالتنفيذ ولو لم يعمل job. expiry مشتقة للقراءة، وتثبت عند أمر أو job idempotent؛ لا writes في GET العام.

## 8. الفهارس
- groups(owner_id,created_at desc)، (lifecycle,collection_deadline)، (lifecycle,confirmation_deadline)، unique(public_slug).
- participations unique(group_id,user_id)، (group_id,state,accepted_offer_version_id)، (group_id,state,waitlisted_at,id)، (user_id,updated_at desc).
- offer_versions unique(group_id,version_no)، rounds partial unique OPEN، confirmations unique(round_id,participation_id)، (group_id,round_id,invalidated_at).
- invitations unique(token_hash)، (group_id,expires_at)، orders unique(group_id)، items unique(order_id,participation_id)، (group_id,state).
- abuse_reports(state,created_at)، audit_events(group_id,occurred_at)، product_events(event_name,occurred_at)، idempotency_records(expires_at).
- فهارس FK حسب queries واختبار EXPLAIN؛ لا فهرسة نصوص خاصة أو إنشاء فهارس مكررة للقيد unique.

## 9. الصلاحيات والإسقاطات
Public DTO: عنوان، شروط عامة، السعر المشروط، aggregate counts، مهلة، حالة ومصدر العرض؛ لا أسماء المشاركين أو هواتف أو تعليمات دفع. Private: العضو المقبول فقط يرى التفاصيل، pending يرى حالة طلبه. owner يرى الحد اللازم من المشاركين؛ لا يؤكد عنهم. actor مستخرج من session فقط. المشرف يعلق ويراجع البلاغات مع audit، لا يشتري أو يؤكد. تقليل البيانات وتحقيق الهوية وتشفير الحقول الحساسة وCSRF وrate limit في المرحلة الأمنية.

## 10. ترتيب migrations
001 identity + groups + offers + supplier refs (إضافة FK current_offer بعد إنشاء الجداول)؛ 002 invitations/participations/rounds/confirmations؛ 003 fulfillment/payment reports؛ 004 trust/audit/events/idempotency/indexes. أسماء إرشادية، لا تشترط أربعة PRs. لا نشر schema ناقص يخالف invariants. CI PostgreSQL حقيقي، migration من قاعدة فارغة وإعادة تشغيل آمن، staging منفصل؛ لا بيانات حقيقية في fixtures. rollback برمجي متوافق وforward fix؛ backup قبل تغييرات مدمرة.

## 11. اختبارات قبول ملزمة
- 20 طلبًا متزامنًا لآخر وحدة: حجز واحد فقط؛ بقية الطلبات رفض/انتظار صريح.
- join مكرر لا يزيد الكمية، execute مكرر لا ينشئ order ثانيًا؛ key مختلف payload مرفوض.
- cross-group FK يرفض حتى SQL مباشر؛ صلاحيات owner A/participant A لا تصل B.
- confirm قديم بعد تغيير السعر يرفض، وأعداد التأكيدات تعاد للصفر؛ snapshot السابق محفوظ.
- execute مقابل withdraw/suspend/expiry: نتيجة واحدة متسقة وفق ترتيب القفل؛ لا تنفيذ تحت min.
- مهلة تنتهي أثناء انتظار القفل: رفض؛ لا يعتمد الأمان على cron.
- خاص pending لا يرى بيانات التحويل، عام لا يستطيع تفعيل external أو deposit حتى بطلب مباشر.
- فشل المورد بعد التنفيذ لا يعيد فتح المجموعة؛ لا COMPLETE إذا عنصر غير مستلم؛ لا refund وهمي.
- إجماليات قرش دقيقة، لا overflow، وقائمة انتظار لا تتجاوز السعة.
- لا PII في public/OG/analytics/logs، لا صور إيصال، لا عملات متعددة.

## 12. القرارات المفتوحة والحدود
حدود الكمية والمال وTTL أعلاه defaults مقترحة وليست قرارات سوقية معتمدة. اختيار مزود الهوية والتشفير ومدة الاحتفاظ ومراجعة قانونية قبل الإطلاق العام مؤجلة إلى Security & Trust Architecture. لم يتم اختبار SQL/Drizzle أو تشغيل migrations؛ هذه مواصفات schema وليست DDL جاهزًا أو قاعدة منشأة. لا تنفيذ مالي أو فحص شريك دفع. لا تغيير للوثائق الأصلية. المرحلة التالية Security & Trust Architecture ثم Technical Design & API Contracts ثم Implementation Plan.
