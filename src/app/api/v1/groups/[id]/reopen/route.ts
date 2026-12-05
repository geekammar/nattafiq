import { reopenGroupSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { reopenGroup } from "@/modules/commitment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/groups/:id/reopen — reopen collection (organizer).
 *  Invalidates the open round (CONFIRMED → RESERVED, confirmations
 *  kept as invalidated history). */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, reopenGroupSchema);
    return jsonData(await reopenGroup(actor, id, body, key));
  })(req);
}
