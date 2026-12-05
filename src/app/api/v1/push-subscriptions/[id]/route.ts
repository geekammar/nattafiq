/**
 * DELETE /api/v1/push-subscriptions/:id — revoke (unsubscribe) one of
 * the actor's own push subscriptions. The endpoint is never tried again
 * after revocation. Idempotency-Key required (manifest) and replay-safe:
 * revoking twice returns 204 twice. Returns 204 with no body.
 */
import { NextResponse } from "next/server";
import {
  NO_STORE_HEADERS,
  getActor,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { revokePushSubscription } from "@/modules/notifications/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    await revokePushSubscription(actor, id);
    return new NextResponse(null, { status: 204, headers: NO_STORE_HEADERS });
  })(req);
}
