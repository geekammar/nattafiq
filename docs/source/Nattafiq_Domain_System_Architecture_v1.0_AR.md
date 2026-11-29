# نتفق | Nattafiq — Domain & System Architecture v1.0
التاريخ: 28 نوفمبر 2026. الحالة: مقترح معماري للاعتماد؛ ليس تنفيذًا أو إثبات جاهزية.

## 1. المرجع والنطاق
المراجع: Group_Buying_Product_Strategy_v1.0_AR.md، Group_Buying_Product_UX_Design_v1.0_AR.md، Nattafiq_Brand_Kit_v1.0.zip. الاسم المعتمد نتفق يحل محل الاسم غير المحسوم في الوثيقتين. الاستراتيجية معتمدة؛ UX مقترح، وهذه الوثيقة تحسم مقترحات معمارية دون تعديل المراجع الأصلية. مصر، عربي RTL، ويب Mobile-first، منتج مستقل عن نكمل. MVP: عرض موجود وتجميع طلب قبل التفاوض اليدوي، خاص بتحويل خارجي أو COD، وعام COD فقط. لا حفظ أموال ولا شراء مالي مدار ولا Marketplace. زمن اليومين هدف لا ضمان.

## 2. Architecture
Modular monolith، lightweight DDD، PostgreSQL واحد، طبقة application commands/queries، domain rules مستقلة عن UI وORM، adapters للبنية التحتية. لا microservices أو event sourcing أو broker أو محفظة. تقنيات مرشحة Next.js/TypeScript/Drizzle/Neon/Render/GitHub Actions؛ تعتمد في Technical Design. الوحدات: Identity، Groups، Offers، Participation، Commitment، Payment، Fulfillment، Trust & Safety، Analytics. الاتصال داخل العملية؛ المعاملات عبر application service؛ لا HTTP داخلي. كل وحدة تمتلك قواعدها وواجهاتها، لا كتابة عشوائية في جداول الأخرى.

```mermaid
flowchart TD
 UI[Web UI] --> APP[Application commands and queries]
 APP --> G[Groups and Offers]
 APP --> P[Participation and Commitment]
 APP --> PAY[Payment policy]
 APP --> F[Fulfillment]
 APP --> I[Identity and Access]
 APP --> T[Trust and Safety]
 APP --> DB[(PostgreSQL)]
 APP --> E[Audit and Analytics]
 PAY -. Future .-> PSP[Qualified payment partner]
 F -. Future .-> SP[Supplier portal]
```

## 3. Ubiquitous language / Domain model
| الكيان | المسؤولية والحقول المفاهيمية |
|---|---|
| User | معرف ثابت وهوية موثوقة؛ الاسم وحده لا يكفي |
| Group | مالك، slug عشوائي، intent، visibility، payment policy، fulfillment policy، lifecycle، moderation، deadline، min/max units، current offer version |
| OfferVersion | نسخة غير قابلة للتعديل بعد النشر: وصف، وحدة، سعر مرجعي اختياري، سعر نهائي أو تقديري، عملة، مصاريف، مورد، شروط تسليم وإلغاء، مصدر موافقة المورد |
| SupplierReference | بيانات مورد مسجلة بواسطة المنظم، لا حساب مورد إلزامي أو توثيق تلقائي |
| Invitation | رمز عشوائي مخزن كـhash، صلاحية، إلغاء؛ لا صلاحية إدارة |
| Participation | مستخدم ومجموعة وكمية وحالة ونسخة شروط وافق عليها؛ قيد فريد group/user |
| ConfirmationRound | نسخة العرض، موعد التأكيد، حالة الجولة؛ لا أكثر من جولة نشطة |
| Confirmation | موافقة المشارك على النسخة والكمية والإجمالي داخل الجولة؛ وقت الموافقة |
| ExternalPaymentRecord | إبلاغ المشارك ومراجعة المنظم لتحويل خارجي فقط؛ ليس تحققًا بنكيًا |
| FulfillmentOrder | snapshot غير قابل للتعديل للطلب المنفذ، منفذ، وقت ومرجع خارجي اختياري؛ واحد لكل مجموعة في MVP |
| FulfillmentItem | نتيجة كل مشارك، كمية، تسليم معلن أو مستلم مؤكد أو نزاع |
| AbuseReport | بلاغ، سبب، حالة مراجعة، قرار إداري |
| AuditEvent / ProductEvent | سجل حساس منفصل عن تحليلات المنتج، دون PII في التحليلات |

Group هو aggregate root لسلامة السعة والانتقالات. Participation ككيان تابع منطقيًا مع صف مستقل؛ لا تحميل كل المشاركين في الذاكرة. OfferVersion وConfirmation وFulfillmentOrder تثبت الاتفاق تاريخيًا. SupplierReference ليس كيان مورد موثق. العلاقات:
```mermaid
erDiagram
 USER ||--o{ GROUP : organizes
 USER ||--o{ PARTICIPATION : joins
 GROUP ||--o{ PARTICIPATION : contains
 GROUP ||--o{ OFFER_VERSION : publishes
 GROUP ||--o{ INVITATION : issues
 GROUP ||--o{ CONFIRMATION_ROUND : opens
 OFFER_VERSION ||--o{ CONFIRMATION_ROUND : locks
 PARTICIPATION ||--o{ CONFIRMATION : makes
 CONFIRMATION_ROUND ||--o{ CONFIRMATION : collects
 PARTICIPATION ||--o{ EXTERNAL_PAYMENT_RECORD : reports
 GROUP ||--o| FULFILLMENT_ORDER : executes
 FULFILLMENT_ORDER ||--o{ FULFILLMENT_ITEM : includes
 PARTICIPATION ||--o| FULFILLMENT_ITEM : receives
 GROUP ||--o{ ABUSE_REPORT : receives
```

## 4. محرك السياسات
محاور مستقلة: intent KNOWN_OFFER / SEEK_OFFER؛ visibility PRIVATE / PUBLIC_LINK؛ payment EXTERNAL_ORGANIZER / COD / DEPOSIT_COD / PROTECTED؛ fulfillment ORGANIZER / SUPPLIER / MANAGED؛ نوع المحتوى PHYSICAL / PERMITTED_DIGITAL / OTHER. الأخير تصنيف لا يغيّر المحرك. التركيبات المسموحة server-side allowlist:
| Visibility | Payment | Fulfillment | الإطلاق |
|---|---|---|---|
| PRIVATE | EXTERNAL_ORGANIZER | ORGANIZER أو SUPPLIER | MVP |
| PRIVATE | COD | ORGANIZER أو SUPPLIER (تحصيل متفق عليه) | MVP |
| PUBLIC_LINK | COD | SUPPLIER | MVP |
| PRIVATE/PUBLIC_LINK | DEPOSIT_COD | SUPPLIER | مستقبلًا فقط |
| PRIVATE/PUBLIC_LINK | PROTECTED | SUPPLIER أو ORGANIZER مصرح به أو MANAGED | مستقبلًا فقط |
PUBLIC_LINK ليس Marketplace، لا تحويل للمنظم أو نشر تعليمات تحويل مسبقة. PRIVATE غير مفهرسة، دعوة + موافقة؛ لا تكشف الشروط الحساسة قبل التفويض. اشتراكات مسموح بها فقط داخل الخاصة، لا كلمات مرور أو بيع وصول مخالف. لا دعم COD لمنتج رقمي إن لم يكن له تسليم فعلي مناسب. لا تغيير visibility/payment/fulfillment بعد نشر المجموعة في MVP؛ إلغاء وإنشاء مجموعة جديدة قبل التنفيذ إن لزم. Feature flags تعطيل المستقبل fail-closed على الخادم وليس UI فقط. Policy interface صغيرة: validatePublication, validateJoin, validateExecution, allowedActions؛ adapter مالي مستقبلي غير منفذ. لا إنشاء حسابات مالية أو ledger وهمي.

## 5. Group lifecycle
```mermaid
stateDiagram-v2
 [*] --> DRAFT
 DRAFT --> COLLECTING: publish
 COLLECTING --> CONFIRMING: final offer and minimum reserved
 CONFIRMING --> COLLECTING: reopen / supersede round
 CONFIRMING --> ORDERED: final confirmed threshold + explicit execute
 COLLECTING --> EXPIRED: deadline
 CONFIRMING --> EXPIRED: deadline without recovery
 DRAFT --> CANCELLED
 COLLECTING --> CANCELLED
 CONFIRMING --> CANCELLED
 ORDERED --> FULFILLING
 FULFILLING --> COMPLETED: all confirmed received
 FULFILLING --> CLOSED_WITH_ISSUES: resolved outcomes with failures
 ORDERED --> CLOSED_WITH_ISSUES: supplier failure documented
```
COLLECTING يجمع اهتمامًا لطلب يبحث عن عرض أو حجزًا لعرض موجود. لا READY مخزنة: جاهزية التنفيذ مشتقة من التأكيدات والشروط والمهلة. لا انتقال تلقائي للشراء. بعد ORDERED لا reopen أو cancel العادي؛ توثيق نتائج وتعثر. COMPLETED يتطلب تأكيد المشاركين لكل وحدات الطلب؛ إن تعذر إثبات مستقل، تمييز self-reported عن independently verified. CLOSED_WITH_ISSUES لا يحتسب نجاحًا كاملًا. moderation مستقل ACTIVE/SUSPENDED؛ التعليق يمنع الانضمام والتعديل والتنفيذ ويخفي الصفحة العامة، مع السماح الآمن للمشارك بمتابعة حجزه/بلاغه والدعم بتسوية النتائج دون محو التاريخ. الإلغاء قبل التنفيذ لا يضمن استرداد التحويلات الخارجية. لا حذف صلب لمجموعة منشورة.

## 6. Participation and commitment
PENDING_APPROVAL (خاص) أو INTERESTED (طلب بلا عرض) أو RESERVED (عرض موجود) أو WAITLISTED → RESERVED عند توافر السعة وقبول عرض؛ RESERVED → CONFIRMED بموافقة صريحة على round الحالية؛ CONFIRMED → RESERVED عند إبطال الجولة؛ حالات WITHDRAWN/REJECTED/EXPIRED قبل التنفيذ. الانضمام الخاص يوافق عليه المنظم قبل احتساب الحجز؛ الاهتمام لا يدخل في عداد الحجز أو التأكيد. عند عرض نهائي للمجموعة الباحثة عن عرض يجب طلب موافقة على السعر والشروط قبل تحويل الاهتمام لحجز. عند التنفيذ يتحول المشاركون المؤكدون إلى roster ثابت ويغلق الباقون؛ نتائج الاستلام في fulfillment منفصلة. يمكن للمشارك الانسحاب قبل التنفيذ، بعده يطلب إلغاء/يسجل مشكلة ولا تحرر سعة الطلب تلقائيًا. المنظم لا يؤكد نيابة عن المشاركين. أي تغيير جوهري قبل التنفيذ ينشئ نسخة عرض جديدة ويبطل الجولة السابقة؛ يعاد تأكيد الحجز قبل التنفيذ. إذا تغيرت شروط مادية فالحجوزات القديمة تبقى نوايا غير مؤكدة وتحتاج موافقة، ولا تدخل حد الحجز الصالح للنسخة الجديدة.

## 7. Invariants والمعاملات
- جميع أوامر تغيير السعة والحالة والمهلة والنسخة تقفل صف group أولًا داخل transaction (SELECT FOR UPDATE)، ثم تقرأ الصفوف التابعة بترتيب ثابت. أو بديل مثبت بالاختبار في Technical Design. لا check-then-write خارج المعاملة.
- quantity عدد صحيح موجب؛ min>0 وmax>=min عند تحديده؛ حد أمان خادمي للكمية. مجموع RESERVED+CONFIRMED الصالح لا يتجاوز max. عدد الأشخاص منفصل عن الوحدات؛ pending/interest/waitlist لا تحجز سعة.
- قيد UNIQUE(group_id,user_id)، وUNIQUE(round_id,participation_id)، وUNIQUE(fulfillment_order.group_id). إعادة المحاولة لا تضيف كمية أو طلبًا. أوامر publish/join/confirm/execute ذات idempotency key مرتبطة بالهوية والعملية وبصمة الطلب، وإعادة استخدام مفتاح بطلب مختلف يرفض. تصميم TTL مفصل لاحقًا.
- السعر بوحدات العملة الصغرى (EGP قرش)، integer أو bigint آمن، لا float. MVP عملة واحدة للمجموعة EGP، كل تكلفة معلومة قبل التأكيد. مقترح MVP: تكلفة إضافية ثابتة لكل وحدة أو لكل مشارك؛ قسمة تكلفة مشتركة متغيرة تؤجل أو تثبت بعد التفاوض وتوزع بدقة مع توثيق الباقي. سعر مرجعي اختياري، التوفير المتوقع فقط، لا أرقام سالبة مضللة.
- execute داخل transaction يتحقق من owner، ACTIVE، CONFIRMING، deadline، current offer version، تأكيد المورد المصرح به، إجمالي confirmed صالح >= min، ثم يحفظ roster والكمية والتكلفة ويغير الحالة. التأكيدات بعد الموعد ممنوعة حتى إن لم ينفذ job. وقت DB UTC؛ Cairo للعرض.
- قائمة انتظار FIFO حسب وقت التسجيل؛ لا ترقية تلقائية لعرض متغير. مقترح: دعوة مؤقتة للمتقدم المناسب للسعة، حجز مؤقت تحت القفل مع انتهاء؛ في MVP يمكن تبسيطها إلى دعوة يدوية دون حجز سعة مع إعادة تحقق عند القبول وتوضيح أنها ليست ضمانًا. لا تجاوز للسعة.
- نهاية فترة التجميع والتأكيد والتسليم منفصلة؛ التمديد قبل التنفيذ مسجل ومعلن ولا يغير الشروط المالية خفية. lazy expiry عند القراءة/الكتابة + job اختياري؛ لا اعتماد الأمان على job.

## 8. رحلة الدفع
MVP لا money movement، لا provider calls، لا wallet. COD: الدفع خارج النظام عند التسليم، يسجل participant-reported أو organizer-reported فقط دون ادعاء تحقق. EXTERNAL_ORGANIZER: بيانات التحويل للأعضاء المقبولين فقط بعد تثبيت الشروط والتأكيد؛ قبل إظهارها تحذير وموافقة؛ payment report ثم organizer acknowledgement أو disputed. لا صور إيصالات في MVP. إلغاء لا يغير المال تلقائيًا؛ حالة refund reported خارجية إن لزم، غير مضمونة. لا حساب موظف. المستقبل: PaymentIntent وprovider transaction وrefund وsettlement وwebhook idempotency ومطابقة محاسبية بعد اختيار شريك مؤهل؛ deposit جزء من السعر، رد كامل عند عدم اكتمال/إلغاء المورد، انسحاب بعد الالتزام وفق القانون والضرر؛ لا مصادرة كمصدر ربح. لا افتراض Split Payments = escrow. شروط الحماية ومراجعة قانونية وتشغيلية بوابة تفعيل.

## 9. Authorization / Trust
| الإجراء | زائر | مشارك | منظم المجموعة | مشرف المنصة |
|---|---|---|---|---|
| قراءة عامة منشورة | نعم | نعم | نعم | نعم |
| قراءة خاصة كاملة | لا | عضو مقبول فقط | نعم | دعم مخول ومدقق |
| طلب انضمام | جلسة مطلوبة | نفسه | يمكنه الانضمام كمشارك | لا بالنيابة |
| تعديل/إلغاء حجز | لا | نفسه قبل التنفيذ | لا بالنيابة؛ رفض pending فقط | لا |
| تأكيد نهائي/استلام | لا | نفسه | نفسه كمشارك فقط | لا |
| تثبيت عرض/تنفيذ | لا | لا | نعم بشروط | لا افتراضيًا |
| مراجعة تحويل خارجي | لا | إبلاغ نفسه | إقرار فقط | دعم مدقق |
| الإبلاغ | نعم مع rate limit | نعم | نعم | نعم |
| تعليق مجموعة | لا | لا | لا | صلاحية محددة وسبب |

الهوية: مزود تحقق واسترداد آمن يختار لاحقًا؛ مقترح email magic link/OTP إذا توفرت خدمة موثوقة؛ لا الاسم أو رقم غير متحقق منه كأساس أمان. لا رموز إدارة في رابط المشاركة. جلسات HttpOnly Secure SameSite، حماية CSRF، validation، rate limits، عدم تعداد الموارد، تحقق صلاحيات لكل command/query. public projections allowlist فقط، لا أرقام اتصال أو بيانات دفع أو أسماء المشاركين افتراضيًا. private invite hash وTTL وإلغاء، لا PII في URL/OG/logs. محتوى المستخدم escaped، روابط http/https فقط، لا fetch عشوائي من الخادم؛ لا رفع ملفات في P0. بلاغ وتعليق، مراجعة يدوية، لا ادعاء تحقق المورد: organizer_reported مقابل platform_reviewed (الأخير مؤجل حتى إجراء فعلي). قبول المورد العام شرط تنفيذ، يوثق المنظم مصدره ووقته؛ ليس تحققًا مستقلًا. سياسة احتفاظ البيانات وحقوق المستخدم تحتاج تحديدًا قبل الإطلاق العام.

## 10. Application contracts (مفاهيمية)
Commands: CreateGroup, PublishGroup, RequestJoin, ApproveJoin, ReserveQuantity, Withdraw, PublishOfferVersion, OpenConfirmationRound, ConfirmParticipation, ReopenCollection, InviteWaitlist, ExecuteGroup, ReportExternalPayment, AcknowledgeExternalPayment, ReportFulfillment, ConfirmReceipt, CloseGroup, CancelGroup, SubmitAbuseReport, SuspendGroup. Queries: GetPublicGroup, GetPrivateGroup, GetMyParticipation, GetOrganizerDashboard, ListMyGroups, ListAbuseReports. كل command يتلقى actor من session لا body، resource ID، expected version إن لزم، idempotency key للأوامر الحرجة، DTO validated. أخطاء مستقرة FORBIDDEN/NOT_FOUND/INVALID_STATE/STALE_OFFER/CAPACITY_FULL/DEADLINE_PASSED/POLICY_DISABLED. لا API REST منفصلة إلزامية؛ اختيار route handlers/server actions في التصميم التقني. لا يعاد PII في public DTO.

## 11. الأحداث والقياس
Audit داخل نفس transaction للأفعال الحساسة: actor, entity, action, old/new state (مقتطف آمن), offer version, reason, UTC, correlation ID. append-only على مستوى التطبيق. Product events: group_created/published/viewed, share_clicked, interest_created, reservation_created/cancelled, threshold_reached, confirmation_opened, participant_confirmed, purchase_reported, delivery_confirmed, group_completed, group_closed_with_issues, abuse_reported. لا event broker في MVP. dedupe للأحداث الناتجة عن commands. share_clicked ليس إثبات إرسال. North Star عمليات مكتملة بتأكيدات المشاركين، تمييز ادعاء المنظم والتحقق المستقل؛ لا PII في analytics. Dashboard exception-first مشتق من queries لا حالات يدوية مكررة.

## 12. هيكل مجلدات مقترح
```text
src/app/                 # routes + UI
src/modules/identity/
src/modules/groups/
src/modules/offers/
src/modules/participation/
src/modules/commitment/
src/modules/payment/
src/modules/fulfillment/
src/modules/trust/
src/modules/analytics/
src/shared/              # money, time, errors, IDs
src/infra/db/            # schema, transactions, repositories
src/infra/auth/
tests/unit/
tests/integration/
tests/e2e/
```
الوحدات الصغيرة يمكن أن تبدأ بملفات قليلة لا طبقات فارغة لكل مجلد. domain pure قدر الإمكان؛ لا business logic في React أو route. التطبيق ينسق transaction، policy checks وaudit. لا abstractions غير مستخدمة إلا حدود السياسات اللازمة. Brand kit هو المرجع البصري، مع مراجعة التباين والأصول قبل الإطلاق.

## 13. اختبار القبول المعماري
- سباق على آخر وحدة: نجاح واحد فقط، الآخر انتظار أو رفض؛ اختبار PostgreSQL حقيقي.
- طلب متكرر بنفس المفتاح لا يكرر حجزًا أو تنفيذًا؛ مفتاح بمحتوى مختلف يرفض.
- private invite لا يتيح بيانات خاصة لغير المقبول أو إدارة؛ organizer A لا يصل B؛ participant A لا يغير B؛ المشرف محدود.
- عام + external/deposit/protected يرفض خادميًا؛ تعطيل المستقبل لا يعتمد UI.
- سعر أو نسخة قديمة ترفض التأكيد؛ تغيير الشروط يبطل الموافقات؛ اهتمام ليس حجزًا.
- تنفيذ تحت الحد الأدنى/بعد الموعد/مع تعليق/بدون إقرار المورد يرفض؛ سباق execute/withdraw نتيجته متسقة.
- لا بيانات دفع في العامة/OG/analytics؛ بلاغ وتعليق يحفظ التاريخ.
- فشل المورد بعد التنفيذ لا يصبح نجاحًا؛ لا تأكيد تسليم نيابة عن المشارك؛ لا رد مالي وهمي.
- e2e خاص، عام COD، طلب يبحث عن عرض، إلغاء، انتهاء، انتظار، تغيير عرض، RTL 360px. CI lint/typecheck/unit/DB/e2e ثم نشر تجريبي؛ لا إطلاق إذا فشل أمان أساسي.

## 14. ترتيب التنفيذ والقرارات
اليوم 1: foundation/identity + group/offer + join/share (يمكن التوازي بعد تثبيت العقود). اليوم 2: confirm/execute/fulfillment + trust/admin + acceptance/deploy. حد أدنى إطلاق محدود لمجموعات حقيقية منخفضة المخاطر. إذا ضاق الوقت: لا صور ولا Marketplace ولا تنبيهات آلية ولا انتظار متقدم؛ مسار SEEK_OFFER يمكن تأجيل واجهته الكاملة مع إبقاء intent والتفاوض اليدوي، بتصريح منتجي. لا حذف حماية الصلاحيات والتزامن والنسخ. لا دفع مالي حقيقي.
القرارات المفتوحة: مزود الهوية والتكلفة والتسليم، نموذج إدخال بيانات التحويل الخاص، TTL/حدود الحجز، سياسة الخصوصية والاحتفاظ، اختيار إثبات قبول المورد العملي، مراجعة قانونية قبل الدفع المالي، deployment details. لم يُجرَ فحص قانوني/مزود مالي/بحث سوق أو تنفيذ كود. الخطوة التالية Database & State Design: DDL/constraints/indexes/transition matrix/transaction pseudocode، ثم Security & Technical Design وعقود API، ثم Implementation Plan. هذه الوثيقة مقترح يتطلب اعتماد المالك، لا تعطي الوكلاء إذن بناء الميزات المستقبلية.
