import { reportDeliverySchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { reportDelivery } from "@/modules/fulfillment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/items/:id/report-delivery — organizer reports delivery
 *  of an item. A report is NOT proof of receipt. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, reportDeliverySchema);
    return jsonData(await reportDelivery(actor, id, body, key));
  })(req);
}
