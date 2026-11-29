import { promoteParticipationSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { promoteParticipation } from "@/modules/participation/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/participations/:id/promote — promote a waitlisted
 *  participation FIFO (expectedRevision on the group). Whole quantity
 *  only; the participant confirms itself in the B02 round. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, promoteParticipationSchema);
    return jsonData(await promoteParticipation(actor, id, body, key));
  })(req);
}
