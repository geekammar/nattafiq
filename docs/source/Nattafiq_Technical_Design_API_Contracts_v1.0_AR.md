# نتفق — Technical Design & API Contracts v1.0
29 نوفمبر 2026 | مواصفات مقترحة للتنفيذ، لا كود منفذ أو خدمات منشأة.
المراجع: Group_Buying_Product_Strategy_v1.0_AR.md؛ Group_Buying_Product_UX_Design_v1.0_AR.md؛ Nattafiq_Domain_System_Architecture_v1.0_AR.md؛ Nattafiq_Database_State_Design_v1.0_AR.md؛ Nattafiq_Security_Trust_Architecture_v1.0_AR.md؛ Nattafiq_Brand_Kit_v1.0. اسم نتفق والهوية المعتمدة يسريان على جميع الشاشات. قواعد الأمن الأشد تتقدم عند التعارض؛ لا تعديل صامت للمراجع.

## 1. النطاق والتقنيات
Next.js App Router + Node.js runtime، TypeScript strict، pnpm lockfile، Tailwind وشادكن وLucide، Zod وReact Hook Form، Drizzle مع node-postgres Pool وNeon PostgreSQL؛ Vitest وPlaywright وPostgres فعلي في CI. تثبت إصدارات مستقرة متوافقة في bootstrap وتوثق، لا latest غير مقيد. Modular monolith، لا Redis أو worker دائم أو marketplace أو uploads أو دفع داخلي. واجهة RTL عربية وEGP. لا طلبات شبكة داخل transaction. VPS للتطوير فقط؛ البناء والاختبارات والمigrations في CI/hosting. صور placeholder محلية، روابط خارجية لا تجلب على الخادم. أي اختلاف مع brand board (مثل marketplace أو عملة SAR أو ادعاء ضمان) يخضع لاستراتيجية المنتج لا للصورة.

```mermaid
flowchart TD
 Browser --> Next[Next.js on Render]
 Next --> UI[Server Components]
 Next --> API[Route Handlers]
 UI --> APP[Application Services]
 API --> APP
 APP --> AUTH[Identity adapter]
 APP --> DOMAIN[Domain modules]
 APP --> DB[Drizzle + pg]
 DB --> NEON[(Neon)]
 AUTH --> CLERK[Clerk candidate]
```

## 2. الهوية
Clerk مرشح أول: Google + email code، لا password/SMS إلزامي. الإنتاج يحتاج إعداد OAuth الخاص بالتطبيق وخطة تدعم MFA. تحقق عملي من Arabic RTL، البريد، الاسترداد، verified email، revocation، MFA وstep-up قبل اعتماد المزود. لا اعتماد على email كهوية أو دور؛ subject موثق scoped issuer/instance، ربط unique local user عند أول فعل مخول، لا دمج تلقائي. actor من SDK server-side فقط. role إداري local allowlist provisioned خارج الواجهة، MFA فعلي في الجلسة + recent verification على admin mutation؛ لا MFA bypass. جلسة مزود الهوية بحسب قدراته مع تطبيق حدود admin 30min idle/8h absolute server-side والتحقق الإضافي؛ إن تعذر تلبية المتطلبات لا إطلاق عام. suspended account check على كل request حساس، revoke sessions لدى المزود. لا webhooks ضرورية لإنشاء user إذا تم provisioning عند الدخول؛ أي webhook مستقبلي signed/replay-safe. Redirect relative allowlist فقط، استعادة مسار الانضمام دون تسريب token؛ private token exchange عبر POST مقصود، hash، no-store، no-referrer. لا raw tokens في logs. مفاتيح auth مختلفة للبيئات.

## 3. طبقات الكود
src/app/(public), (account), admin, api/v1؛ src/modules/{identity,groups,offers,participation,commitment,payment,fulfillment,trust,analytics}؛ src/infra/{db,auth,crypto,rate-limit}؛ src/shared/{contracts,errors,money,time}؛ src/components/{ui,groups}؛ drizzle/؛ tests/{unit,integration,e2e}؛ docs/؛ scripts/؛ .github/workflows/. UI وroutes thin؛ application command واحد لكل إجراء، domain pure rules، repositories تتلقى transaction client. لا self-HTTP من Server Components؛ نفس query/ACL/DTO في المسارين. لا استيراد server-only في client. فصل public DTO/member DTO/owner DTO/admin DTO. لا ORM rows مباشرة للمتصفح.

## 4. API conventions
Base /api/v1، JSON UTF-8، Zod strict (رفض unknown keys)، UUID، ISO8601 UTC، minor money decimal strings مع bigint على الخادم. Success {data: ...}؛ list {data: [...], page:{nextCursor:null|string}}، default 20 max 50 cursor stable (created_at,id). Errors {error:{code,message,retryable,requestId,fieldErrors?}}؛ لا stack أو PII. 201 create، 200 read/action، 204 revoke إن لم يرجع DTO. 400 validation،401 auth،403 known forbidden،404 unknown/private unauthorized،409 conflict/state/version/deadline/capacity،422 policy،429 Retry-After،503 temporary. Idempotency-Key مطلوب لكل POST/PATCH تجاري حساس، canonical body + target resource hash، actor + command + key scope، replay يعيد التحقق من ACL ويعيد نتيجة آمنة دون تكرار. expectedRevision في أوامر owner التي تعدل الاتفاق؛ offerVersionId في قبول/تأكيد/حجز، roundId في confirm/execute. لا actorId/role/amountTotal من العميل. CSRF: same-origin Origin check + آلية SDK المناسبة لكل mutation بما فيها report anonymous؛ لا mutation GET. no-store private؛ public read no-store في pilot لمنع stale policy/suspension. Slug ليس authorization.

## 5. routes وAPI matrix
الاختصارات O=مالك المجموعة، M=مشارك نفسه، A=إدارة MFA، V=زائر، U=حساب متحقق. كل endpoint يتحقق من المجموعة والحالة والمهلة والسياسة تحت القفل حين يكتب. الجداول تحدد payload الأساسي؛ response DTO مبني على الدور (group summary/participation/order/item/report)، لا أسرار. حقول optional بعلامة ?.

| Method/path (بعد /api/v1) | Actor | Body/query أو نتيجة خاصة | شروط |
|---|---|---|---|
| POST /groups | U | intent,visibility,paymentPolicy,fulfillmentPolicy,productKind,minUnits,maxUnits?,collectionDeadline,offer | DRAFT؛ allowlist |
| GET /groups/public/:slug | V | public DTO | public active only |
| GET /groups/:id | O/M | authorized detail | pending يرى حالته فقط |
| GET /me/groups | U | cursor | owned/joined summaries |
| GET /groups/:id/participants | O | cursor,state? | roster minimal |
| GET /me/participations/:id | M | own snapshot | لا بيانات الآخرين |
| PATCH /groups/:id/draft | O | expectedRevision, draft fields | DRAFT only |
| POST /groups/:id/publish | O | expectedRevision | valid offer/policy/deadline |
| POST /groups/:id/offers | O | expectedRevision, offer | immutable version؛ invalidate old round/acceptance؛ before execution |
| POST /groups/:id/cancel | O | expectedRevision,reason | before ORDERED |
| POST /groups/:id/invitations | O | expiresAt? | private؛ token returned once |
| POST /invitations/redeem | U | token,quantity | pending approval؛ no access |
| POST /invitations/:id/revoke | O | {} | revoke only invitation |
| POST /groups/:id/join | U | quantity,offerVersionId,acceptedTerms,waitlistIfFull? | public؛ private via redeem/approval only؛ unknown offer => INTERESTED |
| POST /participations/:id/approve | O | expectedRevision | pending; capacity check |
| POST /participations/:id/reject | O | reasonCode | pending |
| PATCH /participations/:id/quantity | M | quantity,offerVersionId | before final confirmation؛ no silent reconfirm |
| POST /participations/:id/accept-offer | M | offerVersionId,acceptedTerms | current FINAL; recheck capacity |
| POST /participations/:id/withdraw | M | {} | before execution |
| POST /participations/:id/promote | O | expectedRevision | FIFO eligible whole quantity; reserve under lock; participant must confirm itself |
| POST /groups/:id/confirmation-rounds | O | expectedRevision,offerVersionId,deadline | FINAL/min/current/acceptance source; freeze terms |
| POST /participations/:id/confirm | M | roundId,offerVersionId,quantity,acceptedTerms,acknowledgeExternalRisk? | exact current snapshot; return server total |
| POST /groups/:id/reopen | O | expectedRevision,collectionDeadline? | invalidate round, valid announced deadline |
| POST /groups/:id/execute | O | expectedRevision,roundId,offerVersionId,externalReference? | record external order once; valid confirmed roster >=min; no actual purchase call |
| POST /orders/:id/start-fulfillment | O | {} | ORDERED |
| POST /items/:id/report-delivery | O | {} | report not proof |
| POST /items/:id/receive | M | {} | own receipt after ORDERED; allowed under suspension |
| POST /items/:id/report-issue | M | issueCode,details? | own item |
| POST /items/:id/resolve-issue | M | outcome RECEIVED/FAILED,reason? | recorded participant outcome; no forced receipt |
| PUT /groups/:id/payment-instructions | O | expectedRevision,method,recipient,instructions | private external only; versioned/encrypted; before confirmation; any change requires offer version |
| GET /participations/:id/payment-instructions | M | decrypted authorized DTO | private external only; ORDERED selected; no-store |
| POST /participations/:id/payment-reports | M | amountMinor,kind,referenceNote? | external record after order; amount bound; no bank verification |
| POST /payment-reports/:id/acknowledge | O | {} | authorized organizer recipient; no supplier bank verification |
| POST /payment-reports/:id/dispute | M/O | reasonCode | disputed state; audit |
| POST /groups/:id/reports | V/U | reasonCode,details? | public or authorized private; anonymous rate limited; suspended public accessible via neutral report entry |
| GET /admin/reports | A | cursor,state | minimal queue |
| POST /admin/reports/:id/review | A | resolution,reason | audit, no PII export |
| POST /admin/groups/:id/suspend | A | reason | group lock; recent MFA |
| POST /admin/groups/:id/resume | A | reason | does not extend deadline |
| POST /admin/users/:id/suspend | A | reason | revoke sessions; local deny |
| GET /healthz | service | status, buildSha | no secrets, cheap DB readiness, 503 if unavailable |

PUT also requires idempotency. For all mutations actor from session, not body. Anonymous report key scoped to server-generated anonymous identity + group; rate limit. Payment acknowledgement COD by owner only records report, not proof of supplier receipt; never mark verified. Admin report review handles OPEN/REVIEWING/RESOLVED/DISMISSED. Payment disputed resolution ACKNOWLEDGED/VOIDED requires reason and appropriate role; add explicit POST /payment-reports/:id/resolve with no funds movement. Group completion derived transactionally after item outcomes, all terminal and issue => CLOSED_WITH_ISSUES; all received => COMPLETED. No generic status PATCH.

Offer payload: title (1–120), description (<=2000 plain text), unitLabel (<=40), pricingKind FINAL/ESTIMATE/UNKNOWN, currency EGP, unitPriceMinor? (required FINAL), referencePriceMinor?, extraPerUnitMinor and extraPerParticipantMinor default "0", supplier reference name/url and acceptance source/time when applicable, deliveryTerms,cancellationTerms (<=1000 each). No raw HTML, no server fetch, no user image URL rendering. Money limits as Database Design; nonnegative; integer qty max 1000 per member / 10000 group; amounts computed server-side. Final terms snapshot includes supplier and payment instruction version fingerprint, no secrets in public offer.

Example join: {"quantity":2,"offerVersionId":"<uuid>","acceptedTerms":true}; 201 {"data":{"participationId":"<uuid>","state":"RESERVED","quantity":2,"totalMinor":"60000","currency":"EGP","paymentRequiredNow":false}}. If capacity unavailable return 409 unless waitlistIfFull explicitly true; no implicit partial fill. Unknown estimate total null or explicitly estimated. Private applicant receives neutral pending state; not offer details until approval.

## 6. DB integration and corrections
Use pg transaction-capable Pool (not stateless HTTP queries for interactive locks), TLS certificate verification with correct CA/hostname; verify actual connection in acceptance. pool small per instance (initial max 5), bounded statement/lock timeout, retry transient deadlock/serialization bounded. group lock first then ordered participant/round; clock_timestamp after lock; no separate count then write outside transaction. idempotency record + audit + writes atomic. Composite FKs and unique constraints per Database Design. Required schema amendments before implementation: issuer-scoped auth subject, local suspended status and admin allowlist/session metadata, persistent rate_limit_buckets, versioned private_payment_instructions with offer_version_id/fingerprint/key_version/nonce/ciphertext/tag and composite FK; audit stores fingerprint not plaintext. For instruction update create new offer version atomically, no modification old ciphertext. Use AES-256-GCM with unique random nonce/AAD group+version+field, versioned key outside DB. If no encryption verified disable external organizer mode; do not silently store plaintext. Keep private approval membership separate from reservation state (approved_at/revoked_at or dedicated membership) so withdrawal/interest does not accidentally grant/revoke access. Freeze confirmed snapshot and payment risk acknowledgement. These are proposed explicit corrections to previous schema; do not implement conflicting versions. No payment-related tables for future phases.

## 7. time, waitlist, safety
No cron necessary for correctness: reads derive effective expired state; commands reject after deadline under lock and persist expiration in a separate successful transaction where needed; never roll back expiry while reporting conflict as if persisted. Bounded reconciliation script optional in CI/authorized scheduled job; no public cron secret in URL. Collection deadline applies before opening round; round deadline applies execution; all UTC. Waitlist is FIFO among eligible whole requests, owner promotes with audit, no hidden partial allocation, no automatic paid commitment; no slot guarantee until transaction. Notification MVP manual share/reminder message copied or share sheet; in-app status authoritative; no promise of push/email delivery for group events. Auth emails provided by IdP. Public offers COD only supplier, final acceptance source organizer-reported not verified. Private external only after order recorded; order registration is not actual automated purchase. Future flags default off server-side, no client override; kill switches publish/join/execute; allow old receipts/reports. No password-sharing. No payment links in public group text; moderation and reporting residual risk.

## 8. UI implementation
Use supplied logo SVG, tokens and Tajawal via licensed package/provider configured by developer; no font files bundled in this document. Verify Arabic rendering/logo geometry and contrast; coral decorative or dark text on coral, not white small text unless contrast verified. Source of truth strategy/UX overrides mockup marketplace. routes /, /create, /g/[slug], /invite/[token], /my-groups, /my-groups/[id], /my-reservations/[id], /sign-in, /admin, /admin/reports, /privacy, /terms. Use logical CSS properties, dir=rtl, lang=ar, LTR isolated numeric/URL fragments. Mobile 360–430 and desktop responsive, keyboard navigation, focus, screenreader status; 44px touch targets. Errors preserve form state; disable duplicate clicks but server handles replay; skeletons and retry, empty states, stale offer prompts reaccept not auto. Public share Web Share API fallback copy, WhatsApp/TG URL with encoded public slug only; private share neutral invite; no management token. noindex public pilot and private; OG neutral for private/suspended. Public DTO only in OG; no third party trackers on invites.

## 9. Infrastructure and deployment
Independent repo proposed geekammar/nattafiq (not created). main + feature PRs. One staging Render web service + one production service; distinct Neon DB projects/roles and Clerk instances/secrets. Local/CI disposable Postgres; no production credentials in PR jobs. Render staging auto-deploy After CI Checks Pass; production manual promotion of exact accepted main SHA (auto-deploy off) to avoid bypass staging. Render native Node build pnpm install --frozen-lockfile && pnpm build; start pnpm start with PORT and host binding; pin Node/pnpm. CI migration job with environment approval and exact SHA, backup/restore evidence and advisory lock, expand-compatible migrations only, no migrate on startup or build, no destructive down migration. Runtime role no DDL, migration URL in protected CI only. If paid preDeploy is considered, verify availability; default protected CI migration keeps secrets separate. CI promotion checks migration success before release, use deploy specific commit supported by Render or verify artifact and abort drift. Staging CI migration must complete before its auto-deploy gate, configure main workflow accordingly; no production secrets in staging. Health verifies SHA via build metadata and DB readiness. Rollback previous accepted artifact only if schema compatible; otherwise forward fix or controlled restore with explicit approval. No use existing Nokmel DB/service. Budget approval before paid resources; no actual cost quote verified.

## 10. Env and operations
APP_URL, DATABASE_URL (runtime), MIGRATION_DATABASE_URL (CI only), NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY, PAYMENT_INSTRUCTIONS_KEY_V1 (server only), DEPLOY_SHA (build), feature flags/limits, LOG_LEVEL. .env.example placeholders only; startup fail closed on required config, no fallback to staging. HTTPS/HSTS, CSP compatible with IdP, frame-ancestors none, nosniff, no-referrer for invites, Origin validation. Structured logs requestId/route/status/latency and safe error codes; redact headers/URLs containing invite tokens, no bodies. rate limits shared DB, account/IP trusted proxy, 429 Retry-After; fail closed sensitive writes. Backup and restore rehearsal on separate DB. Privacy/terms and support channel before pilot; legal review pending. Incident runbook per security doc.

## 11. CI and tests
PR/main: frozen install, lint, typecheck, unit tests, real Postgres migrations on clean and previous schema, integration incl concurrent join/execute/withdraw/suspend, idempotency and offer versions, authz matrix and private DTO/OG, build, Playwright desktop and mobile viewports, dependency/secrets scan. No skipped core tests or test-only auth bypass production. CI uses isolated auth test fixtures/provider test instance; staging actual login/recovery/MFA required. Browser E2E: public known offer COD, private invite and approval, demand aggregation unknown to final, stale acceptance, waitlist, receipt, report and suspension. Verify mobile browser viewport; real-device spot check separately, no claim real device tested. Accessibility keyboard/focus/contrast, responsive screenshots. Release gates: all required checks green, exact SHA health, no critical auth/payment/consistency blockers, manual test with known supplier and low-value group; no broad public launch if moderation or legal/identity requirements unmet.

## 12. Analytics
Server-side events deduped where business transition: group_created/published, join_requested/reserved/waitlisted, offer_accepted, confirmation_completed, order_recorded, item_received, group_completed, report_created. Client share_clicked indicates intent not actual share delivery; no PII/tokens, no fabricated conversion. Metric successful group = all selected members confirm receipt, not merely filled group. Admin counts and queue; no financial custody metrics. Data retention per Security Design, review legal constraints.

## 13. Acceptance / unresolved decisions
Clerk pricing and production MFA availability, domain/trademark, Render/Neon account budget, supplier acceptance real-world and terms/privacy legal review unresolved. Verify SDK versions, provider setup, DB TLS, deployment exact SHA, encryption, retention, tests before launch. Proposed limits, auth choice and deployment policy are technical recommendations not verified resources. This document is implementation-level endpoint matrix and contract conventions, not generated OpenAPI or executable code; derive Zod schemas and contract tests in implementation. No resources created, no repository/deploy performed. Next: MVP Implementation Plan with parallel ownership, integration sequence, release gate, minimal pilot cutline.

## 14. Vendor references checked
- https://clerk.com/docs/guides/secure/reverification
- https://clerk.com/docs/guides/development/custom-flows/authentication/multi-factor-authentication
- https://clerk.com/docs/guides/configure/auth-strategies/social-connections/google
- https://render.com/docs/deploys
- https://render.com/docs/blueprint-spec
