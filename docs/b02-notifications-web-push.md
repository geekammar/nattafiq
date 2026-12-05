# Nattafiq — Web Push (B02 Workstream D)

**Status: PENDING — subscription storage + opt-in UI + payload rules are
implemented; delivery is NOT wired.** Nothing in B02 claims a push was
sent. This document records the design, the exact blocker, and what
unblocks delivery.

## What is implemented (B02, workstream D)

- **Subscription storage** — `push_subscriptions` table (migration 0004,
  integrator-owned): user-scoped, endpoint UNIQUE, `p256dh`/`auth` key
  material, `revoked_at` for revocation, `last_used_at` reserved for
  the future sender.
- **Endpoints** — `POST /api/v1/push-subscriptions` (opt-in enrolment,
  rate-limited 10/10min/account, Idempotency-Key required),
  `GET /api/v1/push-subscriptions` (own active subscriptions, keys
  never returned), `DELETE /api/v1/push-subscriptions/:id` (revoke,
  replay-safe: revoking twice returns 204 twice).
- **Opt-in UI** — `src/components/push-preferences.tsx` on
  `/notifications`. Explicit user action only: the component reads
  `Notification.permission` (which never prompts) on load and requests
  permission only after the user clicks "تفعيل الإشعارات الفورية".
  No permission prompt fires on initial page load.
- **Payload rules** — `src/modules/notifications/index.ts`:
  `buildSafePushPayload()` always returns the same generic title
  ("تحديث على مجموعتك") and body ("يوجد تحديث جديد. افتح التطبيق
  لعرض التفاصيل.") plus a safe deep link. No event detail, no group
  title, no user name, no amount — nothing sensitive on a lock screen.
  `isSafePushPayload()` is the gate a future sender must call before
  transmitting; unit tests assert it rejects digit-bearing or custom
  text.
- **Expired-endpoint cleanup** — `revokePushEndpoint()` in
  `src/modules/notifications/service.ts`: a 410/404 from the push
  service marks the subscription revoked. `classifyPushDeliveryStatus()`
  maps 2xx → delivered, 404/410 → revoke, 429/5xx → retryable
  (bounded by `PUSH_MAX_ATTEMPTS = 3`), anything else → failed.
- **Config gate** — `getPushConfigStatus()` reads `VAPID_PUBLIC_KEY` /
  `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` and reports `configured: false`
  with the reason while any is missing. The push-subscriptions GET
  response exposes the **public** key only when configured (public keys
  are public by design); the private key never leaves the server.

## Why delivery is PENDING (exact reason)

1. **No VAPID keys exist in any environment.** No `VAPID_*` variables
   are set locally, on Vercel, or in CI. Without keys, no push service
   accepts a message.
2. **No push sender is wired.** The `web-push` dependency was
   deliberately NOT added (the task forbids adding it without use).
   Adding a sender without keys would be dead code; adding keys without
   a sender would be a dangling secret.
3. **No push-capable service worker exists yet.** Workstream C's
   service worker (`public/sw.js`, merged in via b02/complete-mvp)
   handles caching/offline only — it has no `push` event handler, so
   a `pushManager.subscribe` registration would still have no
   receiver for push messages. The opt-in component attempts
   `navigator.serviceWorker.ready` only after an explicit click and
   only when delivery is configured, so it degrades honestly today.
4. **No push service is reachable from the sandbox** to verify
   end-to-end delivery, so even a wired sender could not be verified
   here.

## Deadline reminders and scheduling (verified constraint)

- **Vercel Hobby has no cron / scheduled functions without a paid
  plan.** This is the known platform constraint from the B02 briefing
  (§1c/§5); no scheduled delivery mechanism was assumed or built.
- Consequence: **deadline reminders are delivered in-app only**
  (`CONFIRMATION_DEADLINE_SOON` is a notification record like any
  other, created when a triggering event occurs — e.g. a round is
  opened with a short deadline — not by a scheduler). They are sent
  via push only when a triggering event occurs AND delivery is
  configured. No claim of scheduled push delivery is made anywhere.

## What unblocks delivery (founder / integrator steps)

1. Generate VAPID keys (see below) and store them as Vercel Secret
   variables (Preview scope first, like `CONTACT_ENCRYPTION_KEY_V1`):
   `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
   (e.g. `mailto:founder@nattafiq.example`). Record names/types/scopes
   only in the Drive env-var registry — never values.
2. Add the `web-push` + `@types/web-push` dependencies and implement
   the sender in `src/modules/notifications/service.ts` behind
   `getPushConfigStatus()`: send only `buildSafePushPayload()`,
   classify every result with `classifyPushDeliveryStatus()`,
   revoke on 410/404, retry at most `PUSH_MAX_ATTEMPTS` times.
3. Verify end-to-end from staging (a real browser subscription +
   a triggered event), never from the sandbox.

## Generating VAPID keys (tests / local only — never commit keys)

No `web-push` dependency is installed, so keys are generated with
Node's built-in crypto (P-256 ECDH). Run locally, copy the output
into the provider secret store, then discard the terminal output:

```bash
node -e "
const c = require('node:crypto');
const ecdh = c.createECDH('prime256v1');
ecdh.generateKeys();
const pub = ecdh.getPublicKey();
const priv = ecdh.getPrivateKey();
const b64url = (b) => b.toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
console.log('VAPID_PUBLIC_KEY=' + b64url(pub));
console.log('VAPID_PRIVATE_KEY=' + b64url(priv));
"
```

The public key is the 65-byte uncompressed point (starts with `04`,
base64url, ~87 chars); the private key is 32 bytes (~43 chars).
