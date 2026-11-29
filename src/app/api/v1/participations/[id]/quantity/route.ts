import { quantityPatchSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { updateQuantity } from "@/modules/participation/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/v1/participations/:id/quantity — change own quantity.
 *  No silent re-confirmation: a changed quantity clears acceptance. */
export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, quantityPatchSchema);
    return jsonData(await updateQuantity(actor, id, body, key));
  })(req);
}
