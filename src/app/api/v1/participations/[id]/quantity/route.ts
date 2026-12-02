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

/** PATCH /api/v1/participations/:id/quantity — explicit quantity amendment
 *  (ADR-004): the body must carry the current offerVersionId AND
 *  amendmentConsent: true. With consent, a RESERVED participation keeps
 *  its acceptance on the current offer at the amended quantity and the
 *  server-recalculated total; without consent the amendment is refused. */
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
