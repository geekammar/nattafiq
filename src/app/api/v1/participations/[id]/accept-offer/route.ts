import { acceptOfferSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { acceptOffer } from "@/modules/participation/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/participations/:id/accept-offer — accept the current
 *  FINAL offer (capacity re-checked). */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, acceptOfferSchema);
    return jsonData(await acceptOffer(actor, id, body, key));
  })(req);
}
