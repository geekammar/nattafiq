import {
  getActor,
  jsonData,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { withdrawParticipation } from "@/modules/participation/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/participations/:id/withdraw — withdraw own participation
 *  before execution. No request body. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    return jsonData(await withdrawParticipation(actor, id, key));
  })(req);
}
