import { startFulfillmentSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { startFulfillment } from "@/modules/fulfillment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/orders/:id/start-fulfillment — organizer records the
 *  start of delivery (ORDERED → FULFILLING). */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, startFulfillmentSchema);
    return jsonData(await startFulfillment(actor, id, body, key));
  })(req);
}
