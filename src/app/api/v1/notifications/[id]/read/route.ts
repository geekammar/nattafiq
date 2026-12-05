/**
 * POST /api/v1/notifications/:id/read — mark one of the actor's own
 * notifications as read. Idempotent: reading an already-read
 * notification returns it unchanged. Idempotency-Key required (house
 * rule for POSTs); the client helper sends one automatically.
 */
import {
  getActor,
  jsonData,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { markNotificationRead } from "@/modules/notifications/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    return jsonData(await markNotificationRead(actor, id), 200);
  })(req);
}
