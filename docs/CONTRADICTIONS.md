# CONTRADICTIONS.md — conflicts found in the source documents, and how B00 resolves them

Every entry records the conflict, the resolution adopted, and the source
that wins. Nothing here is silently resolved. The source documents in
`docs/source/` are preserved verbatim.

## C1 — Hosting: Render vs. Vercel

- **Conflict:** Technical Design §9 and the Implementation Plan describe
  Render web services, Render Blueprint, and Render deploys. The founder's
  mission prompt (§0) explicitly overrides this: Vercel replaces Render.
- **Resolution:** Vercel everywhere. Documented in `docs/ADR-001-vercel-deployment.md`.
- **Wins:** Founder mission prompt (explicit override).

## C2 — Brand board: marketplace + SAR vs. product strategy: no marketplace, EGP

- **Conflict:** The brand board (`docs/brand-kit/assets/brand-board-nattafiq.png`)
  and some brand-kit UI copy hint at a marketplace-style storefront and use
  "ر.س" (SAR) in a savings-badge example (`docs/brand-kit/docs/UI_COMPONENTS_AR.md`
  §4: "وفر 120 ر.س"). Product Strategy §1/§7 and Technical Design §1 state
  the product is **not** a marketplace and the currency is **EGP**.
- **Resolution:** Product strategy controls scope. No marketplace UI, no
  SAR anywhere in the product. Currency is EGP only. The brand board is
  visual inspiration only (palette, tone, components).
- **Wins:** Group Buying Product Strategy; Technical Design §1.

## C3 — Logo SVG: white small text on coral fails contrast

- **Conflict:** The supplied `logo.svg` (preserved verbatim in
  `public/brand/logo.svg` and `docs/brand-kit/assets/logo.svg`) renders the
  tagline "مع بعض، أرخص" in white 28px bold text on a coral `#FF6B6B`
  pill. White on `#FF6B6B` is ≈ 2.8:1 contrast — below WCAG AA for large
  text (3:1) and well below normal text (4.5:1). Technical Design §8 and
  the brand kit's own agent rules require verified contrast.
- **Resolution:** The SVG is preserved as supplied and is **not** edited.
  In the UI, the header uses `logo-icon.svg` + ink-navy (`#17324D`) text
  for the wordmark, never white small text on coral. The full `logo.svg`
  (with the tagline pill) is not used at small sizes or as the primary
  header mark. A brand-side fix (dark text on coral, or a darker coral
  for text) is flagged for the founder/brand owner — it is not ours to
  silently redraw.
- **Wins:** Technical Design §8 (contrast verification); brand-kit agent rules §6.

## C4 — Private payment instructions: "a note" vs. a required versioned encrypted table

- **Conflict:** Database Design §2 ends with a note suggesting
  `private_payment_instructions (group_id, protected_value, updated_at)` as
  an optional idea. Technical Design §6 and Security §5/§10 **require** a
  versioned encrypted table: `group_id`, `offer_version_id` composite FK,
  `key_version`, `nonce`, `ciphertext`, `tag`, `fingerprint`, method, and
  no plaintext — with a new offer version on any change, and the mode
  disabled entirely if no verified encryption exists.
- **Resolution:** Adopt the Technical Design / Security version. Implemented
  in `src/infra/db/schema.ts` (`privatePaymentInstructions`) and
  `src/infra/crypto/payment-instructions.ts` (AES-256-GCM, AAD bound to
  group + offer version + field). `isExternalPaymentEnabled()` is false
  when the key is absent.
- **Wins:** Technical Design §6; Security §5/§10 (latest corrections supersede).

## C5 — Email OTP suggestion vs. no-homemade-OTP + Clerk candidate

- **Conflict:** Product Strategy §13 and Security §2 mention email OTP /
  magic-link as a possible identity mechanism, and Domain Architecture §9
  floats "email magic link/OTP" as a proposal. Security §2 and Technical
  Design §2 are explicit: **no homemade password/OTP system**; use a ready
  identity provider (Clerk is the candidate), verify Google + email code,
  MFA, revocation, and Arabic UX before adopting it.
- **Resolution:** No homemade OTP/password system. Clerk is a **candidate,
  not verified** — no Clerk SDK is installed in B00, and the auth adapter
  (`src/infra/auth/`) fails closed when provider keys are absent. A
  dev-only fixture adapter exists only when `NODE_ENV !== "production"` and
  `ALLOW_DEV_AUTH_FIXTURES === "true"`.
- **Wins:** Security §2; Technical Design §2.

## C6 — "No paid resources before approval" vs. mission authorizing isolated provisioning

- **Conflict:** The Implementation Plan (§4, §8) says no paid resources or
  deployment before approval. The founder's mission prompt (§1) authorizes
  creation of isolated GitHub/Vercel/Neon resources in accounts they
  explicitly connect.
- **Resolution:** Both stand, at different levels. Authorization exists,
  but **access is the blocker in B00**: no GitHub/Vercel/Neon account or
  connector is available to this agent (Vercel team scope returns 403; no
  Neon/Clerk connector exists). No resource was created, no plan was
  purchased, and no charge was incurred. Provisioning remains a founder
  action (connect accounts / approve) — see `docs/reports/B00-foundation.md`.
- **Wins:** Mission prompt (authorization) + Implementation Plan (no spend
  without approval) — no contradiction in practice while access is absent.

## C7 — `sessions` table per-provider vs. Clerk adapter

- **Conflict:** Database Design §2 lists a `sessions` table "per the chosen
  identity provider" with details deferred. Technical Design §2 says
  sessions live with the identity provider (HttpOnly Secure cookies,
  rotation, revocation at the provider), and the app keeps only local
  admin-session metadata.
- **Resolution:** No `sessions` table in B00. The schema has
  `admin_allowlist` + `admin_sessions` (local metadata: `mfa_verified_at`,
  `reverified_at`, `expires_at`) per Technical Design §6. Provider
  sessions are the provider's responsibility; revocation is checked via
  the adapter.
- **Wins:** Technical Design §2/§6.

## C8 — Money / rate-limit / TTL defaults are proposals, not approved decisions

- **Conflict/uncertainty:** Database Design §6 proposes a 10,000,000,000
  piasters per-operation money cap, 1000 units/member and 10000 units/group
  caps, and a 7-day idempotency TTL; Security §8 proposes rate limits
  (5 groups/24h/account, 15 joins/10min/account, 5 reports/hour/account,
  etc.) and retention periods (logs 30d, idempotency 7d, product events 90d,
  audit 180d after close). Every one of these is labelled in its own
  document as a **proposal / default, not an approved market or legal
  decision**.
- **Resolution:** Implemented exactly as the proposed defaults, and
  labelled as such in code comments and in `docs/API_CONTRACTS.md`.
  Constants live in one place (`src/shared/policy.ts`,
  `src/infra/rate-limit.ts`, `src/shared/money.ts`) so the founder can
  change them with a single, reviewed decision. No figure is presented as
  verified or legally approved.
- **Wins:** The documents themselves (they say "proposed defaults").

## C9 — Strategy says brand name "not decided"; later docs adopt "نتفق"

- **Conflict:** Product Strategy §1 says "الاسم التجاري غير محسوم" (brand
  name not decided). Domain Architecture §1 and all later docs adopt
  "نتفق" as the approved name, and the brand kit is built on it.
- **Resolution:** Use نتفق / Nattafiq throughout. The strategy note is
  superseded by the later adoption.
- **Wins:** Domain Architecture §1; Brand Kit v1.0.

## C10 — Strategy suggests Render in §11; Technical Design mermaid still says Render

- **Conflict:** Product Strategy §11 ("Next.js + TypeScript + PostgreSQL/Neon
  + Drizzle + Render") and the Technical Design §1 mermaid diagram
  ("Next.js on Render") still name Render.
- **Resolution:** Covered by C1 / ADR-001. Vercel replaces Render in all
  implementation, CI, and runbook text. Source docs are not edited.
- **Wins:** Founder mission prompt §0.

## C11 — UX design says brand colours "not decided"; brand kit decides them

- **Conflict:** UX Design §1 says "الهوية التجارية والألوان النهائية غير
  محسومة" while the Brand Kit v1.0 (same date) fixes the palette
  (primary `#0B5ED7`, accent coral `#FF6B6B`, etc.).
- **Resolution:** Use the Brand Kit v1.0 tokens as supplied
  (`docs/brand-kit/code/design-tokens.json`), implemented in
  `src/app/globals.css` via Tailwind v4 `@theme`.
- **Wins:** Brand Kit v1.0 (later, more specific).

## C13 — Admin trust endpoints: manifest says B02, the B01 reviewer mission assigns them to B01

- **Conflict:** `docs/API_CONTRACTS.md` and
  `src/shared/endpoint-manifest.ts` (derived from Technical Design §5)
  label the five admin endpoints — `GET /admin/reports`,
  `POST /admin/reports/:id/review`, `POST /admin/groups/:id/suspend`,
  `POST /admin/groups/:id/resume`, `POST /admin/users/:id/suspend` —
  as **B02**. The B01 reviewer mission (§6, "Trust and founder
  operations") explicitly assigns the administrative report queue,
  group suspension/resumption, and user suspension controls to **B01**,
  with both negative and positive admin authorization paths tested.
- **Resolution:** Follow the mission. The five endpoints are implemented
  in B01; their `batch` labels in the manifest and in
  `docs/API_CONTRACTS.md` change from B02 to B01. The source documents
  are not edited — Technical Design §5 remains the origin of the
  endpoint definitions; only the batch assignment is overridden by the
  later reviewer decision.
- **Wins:** B01 reviewer mission (§6) over the original batch plan.

## C14 — Share-intent is an analytics event with no endpoint in Technical Design §5

- **Conflict/uncertainty:** Product Strategy §10 and UX §11 list
  `share_clicked` as a product event, and the B01 mission (§6) requires
  share-intent events, but Technical Design §5 defines no endpoint for
  recording it. The manifest must not invent incompatible endpoints.
- **Resolution:** B01 adds one additive analytics endpoint,
  `POST /api/v1/groups/:id/share-intent` (`{ channel }`), recorded as a
  deduplicated `share_clicked` product event. It changes no existing
  contract, accepts no business state, and is marked in the manifest as
  additive (not derived from Technical Design §5). Share intent is
  explicitly **not** proof of delivery.
- **Wins:** Product Strategy §10 (event list) + B01 mission §6; no
  existing contract is altered.

## C12 — Clerk Core 3 removed `<SignedIn>` / `<SignedOut>`

- **Conflict:** The Clerk verification (docs + installed types at the
  time) described the standard v6/v7 API including `<SignedIn>` and
  `<SignedOut>` control components. The installed `@clerk/nextjs`
  7.10.10 is Clerk Core 3 (released 2026-03-03), which **removed**
  `<SignedIn>`, `<SignedOut>` and `<Protect>`; rendering them throws
  `Clerk: <SignedOut> is not available in @clerk/nextjs Core 3` at
  prerender time. The first Vercel preview build of the Clerk code
  (commit `7d4699f`) failed on `/_not-found` for exactly this reason.
- **Resolution:** Use `<Show when="signed-in" | "signed-out">` (and
  `<Show when={...}>` for role/permission checks) everywhere; the header
  was fixed in commit `977081b` and verified with a keyed local build
  (all 9 routes prerender). Recorded in `docs/ADR-002-auth-clerk.md`.
- **Wins:** Installed package source
  (`node_modules/@clerk/nextjs/dist/esm/removedControlComponents.js`)
  and the Vercel build log of deployment `GQirvJKAR2gxzUyb68nGWzCi1wJz`.

## C15 — Payment-report dispute actor: manifest says participant only, Technical Design §5 says participant or organizer

- **Conflict:** The endpoint manifest
  (`src/shared/endpoint-manifest.ts`, derived from Technical Design §5)
  labels `POST /payment-reports/:id/dispute` as actor **M** (participant)
  only, while the Technical Design §5 table itself lists the actor as
  **M/O** (participant or organizer) and its §5 text says a disputed
  state is audited without restricting the actor.
- **Resolution:** Follow the manifest (participant only) unless the
  reviewer decides otherwise. Rationale: a dispute is a challenge by the
  party who reported or paid; the organizer already has the
  acknowledge/resolve controls, so giving the organizer a dispute action
  as well adds a second path to the same state with no defined
  difference in effect. The Zod contract
  (`disputePaymentReportSchema`: `{ reasonCode }`) is actor-neutral, so
  widening the actor later needs no contract change — only an ACL change
  in the route. No source document is edited.
- **Wins:** The manifest (executable source of truth for
  `docs/API_CONTRACTS.md`) until the reviewer rules otherwise; flagged
  here so the decision is explicit, not silent.

## C16 — Notification, invitation-list, and founder-console endpoints are B02 contract additions not present in Technical Design §5

- **Conflict/uncertainty:** Technical Design §5 defines no endpoints for
  notifications (`GET /notifications`, `GET /notifications/:id`,
  `POST /notifications/:id/read`, `POST /notifications/read-all`,
  `POST /push-subscriptions`, `DELETE /push-subscriptions/:id`), no
  `GET /groups/:id/invitations` list endpoint, and no
  `GET /admin/console` founder-console endpoint. The B02 mission (§5/§6)
  requires all three areas, and the B02 briefing (§1c/§1d/§1e) confirms
  none of them exists in the manifest or the source docs.
- **Resolution:** Add them as additive B02 contract entries in
  `src/shared/endpoint-manifest.ts` and `docs/API_CONTRACTS.md`, marked
  NOT_IMPLEMENTED, following the C14 precedent (additive endpoint,
  documented as such; no existing contract altered). Supporting schema:
  migration 0004 adds `notifications` and `push_subscriptions`
  (user-scoped, dedupe-key unique, endpoint unique); invitation listing
  needs no schema change (read-only over existing `invitations`); the
  founder console needs no schema change (queries over existing tables +
  `product_events`). The list endpoint returns invitation metadata only
  — never tokens (stored as SHA-256 hashes, returned once at creation).
  Source docs are not edited.
- **Wins:** B02 mission §5/§6 + B02 briefing §1c/§1d/§1e; C14 precedent
  for additive endpoints.

## C20 — Membership-revocation endpoint is a B02c contract addition not present in Technical Design §5

- **Conflict/uncertainty:** Technical Design §5 defines no endpoint for
  revoking an approved member's membership (`POST
  /groups/:id/members/:userId/revoke`). The focused security review
  (2026-12-05) found membership suspension does not exist
  (`membership_status` is PENDING/APPROVED/REVOKED only) and the B02c
  closure mission §5 requires an explicit, authorized membership
  management operation where required, with a post-execution guard.
- **Resolution:** Add it as an additive B02 contract entry in
  `src/shared/endpoint-manifest.ts` and `docs/API_CONTRACTS.md`,
  following the C14/C16 precedent (additive endpoint, documented as
  such; no existing contract altered). No schema change: it operates
  on the existing `group_memberships` / `participations` /
  `confirmations` / `audit_events` / `notifications` tables. The
  decision NOT to add a membership SUSPENDED state is recorded in
  `docs/ADR-005-membership-policy.md`, not here: revocation +
  re-admission already covers temporary removal. Source docs are not
  edited.
- **Wins:** B02c closure mission §5; C14/C16 precedent for additive
  endpoints.

## C17 — PWA vs. "no native app" is not a conflict

- **Conflict (apparent only):** The MVP guardrails (AGENTS.md, Product
  Strategy) forbid native mobile apps, while the founder-approved PWA
  decision (2026-11-29) makes Nattafiq a mobile-first Progressive Web
  App with installation, a manifest, and a service worker.
- **Resolution:** No conflict. A PWA is a web app with optional
  installation, not a native app: links, offers, auth, and joining work
  without installation; there is no app-store binary, no native shell,
  and no native-only capability. The "no native mobile app" guardrail
  stands unchanged; the PWA decision is recorded as an approved addition
  to the MVP launch scope, not as an exception to the guardrail.
- **Wins:** Founder PWA decision (2026-11-29 ~23:28 EET); the "no native
  app" guardrail as written.

## C18 — GET /groups/:id now serves guests the public projection; public groups stay viewable past COLLECTING

- **Conflict:** Technical Design §5 restricts `GET /groups/:id` to
  actor O/M (authorized detail; pending sees only their status) and
  `GET /groups/public/:slug` to "public active only". The B02
  integrated repair (founder-authorized 2026-12-02 ~00:26 EET, "fix
  defects first") changes both: `GET /api/v1/groups/:id` now returns
  the role-scoped view — guests on a published public group get the
  public projection instead of 401 — and published public groups stay
  viewable across COLLECTING, CONFIRMING, ORDERED, FULFILLING and
  terminal states, showing title + status (expired/cancelled display
  their status) instead of becoming dead links. The same rules drive
  the `/g/[slug]` page via the shared module
  `src/modules/groups/access.ts`, so page and API cannot disagree.
- **Resolution:** The change is intentional per the founder's
  requirements (live B01 acceptance defect 4: an approved private
  member could not open the group page; public groups leaving
  collecting became dead links) and was accepted by coordinator
  decision at integration: cancelled groups showing title + status
  instead of 404 is intentional, not a leak — no payment
  instructions, member identities, or private contact appear in any
  view, and unknown slugs / private groups for strangers / drafts
  for non-owners / suspended groups still return the same neutral
  404. `getGroupDetail` (used by the organizer dashboard and
  reservation pages) keeps its historic semantics: full detail for
  owner / approved member, minimal shape for pending, NOT_FOUND
  otherwise. Documented in `docs/API_CONTRACTS.md` ("Group read
  access") and `src/shared/endpoint-manifest.ts` (GET /groups/:id).
  Source docs are not edited.
- **Wins:** Founder-authorized integrated repair (2026-12-02); live
  acceptance defect 4; coordinator integration decision.



- **Conflict:** The focused security review (2026-12-05) recorded a
  MEDIUM FAIL: there is no read path for historical agreements — only
  the current offer is returned, `GET /groups/:id/offers` is
  POST-only, and `getConfirmationStatus` returns only the open round.
  Technical Design §5 defines no history endpoint, so adding one is
  an additive contract change.
- **Resolution:** Add two additive B02 endpoints following the C14/C16
  precedent (additive endpoint, documented as such; no existing
  contract altered): `GET /groups/:id/history` (role-scoped like
  `GET /groups/:id` — owner gets per-participant records, approved
  member gets only their own confirmations, anyone on a published
  public group gets the aggregate history, otherwise neutral 404) and
  `GET /me/history` (the caller's own agreement records only, cursor
  paginated). No migration was needed: the records already exist and
  are immutable by design — offer_versions (0003 trigger),
  confirmation_rounds + confirmations (never deleted, invalidated_at
  stamps superseded rows), fulfillment_orders + fulfillment_items
  (frozen snapshots at execution). The same workstream fixes the
  misleading zero reservation counts on ORDERED / terminal groups:
  group detail, public DTO, and my-groups summaries now fall back to
  the executed order's frozen quantity_total (and item count) once a
  group is executed, because live RESERVED/CONFIRMED counts read 0
  after participations move to ORDERED / NOT_SELECTED. No payment
  instructions, private contact, or invitation tokens appear in any
  history DTO; the order's externalReference is owner-only. Source
  docs are not edited.
- **Wins:** Founder-authorized B02 final closure (2026-12-05), §4;
  focused security review MEDIUM FAIL 2; live-acceptance requirement
  for accurate historical quantities on ordered/completed groups.

## C21 — Frictionless-auth funnel events have no endpoint in Technical Design §5

- **Conflict/uncertainty:** The founder-approved frictionless-auth
  decision requires privacy-preserving funnel events (group view, join
  intent, auth start, auth completion, reservation completion), but
  Technical Design §5 defines no endpoint for recording them. The
  manifest must not invent incompatible endpoints.
- **Resolution:** B02 final closure (§8) adds one additive analytics
  endpoint, `POST /groups/:id/funnel-event`, following the C14
  precedent (additive endpoint, documented as such; no existing
  contract altered). It records only the first four events, for public
  ACTIVE groups only (unknown / private / suspended groups are a
  neutral NOT_FOUND, like share-intent), with no quantity, identity,
  token or personal data — the actor is stored pseudonymously — and
  deduplicated per event + group + actor + UTC day. Reservation
  completion needs no new endpoint: it is the existing server-side
  `reservation_created` product event emitted inside the join
  transaction (`src/modules/participation/service.ts`), so the funnel's
  last step can never be faked, duplicated, or lost by a client that
  closes the tab mid-join; unknown-price interest maps to the existing
  `interest_created` event. Funnel counts are surfaced in the founder
  summary (`getFounderSummary`, counts only, no per-user data).
  Documented in `docs/API_CONTRACTS.md` and
  `src/shared/endpoint-manifest.ts`.
- **Wins:** Founder-approved frictionless-auth decision; B02 closure
  §8; C14 precedent for additive analytics endpoints.
