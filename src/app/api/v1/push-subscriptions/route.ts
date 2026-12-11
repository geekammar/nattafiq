/**
 * /api/v1/push-subscriptions — Web Push subscription storage (opt-in).
 *
 * POST creates (or re-activates) one of the actor's subscriptions;
 * GET lists the actor's own active subscriptions (keys never returned).
 * Delivery itself is PENDING — no VAPID keys are configured and no
 * sender is wired (see getPushConfigStatus / docs/b02-notifications-web-push.md).
 * Storing a subscription is never a claim that a push was sent.
 */
import { createPushSubscriptionSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import {
  createPushSubscription,
  getPushConfigStatus,
  listPushSubscriptions,
} from "@/modules/notifications/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    requireIdempotencyKey(req);
    const actor = await getActor(req);
    const body = await parseBody(req, createPushSubscriptionSchema);
    const created = await createPushSubscription(actor, body);
    // The response reports storage only, plus the honest delivery state.
    return jsonData({ ...created, pushDelivery: getPushConfigStatus() }, 201);
  })(req);
}

export async function GET(req: Request) {
  return withApiErrors(async () => {
    const actor = await getActor(req);
    const subscriptions = await listPushSubscriptions(actor);
    const status = getPushConfigStatus();
    // The VAPID public key is public by design (it identifies the
    // application server to the push service); it is exposed only when
    // delivery is configured, and never alongside the private key.
    return jsonData(
      {
        subscriptions,
        pushDelivery: status,
        vapidPublicKey: status.configured ? process.env.VAPID_PUBLIC_KEY! : null,
      },
      200,
    );
  })(req);
}
