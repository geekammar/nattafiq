import { receiveItemSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { receiveItem } from "@/modules/fulfillment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/items/:id/receive — the participant confirms their
 *  OWN receipt after ORDERED. Allowed even while the group is
 *  suspended. Organizers and admins must NEVER confirm receipt on
 *  behalf of buyers (enforced server-side). */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, receiveItemSchema);
    return jsonData(await receiveItem(actor, id, body, key));
  })(req);
}
