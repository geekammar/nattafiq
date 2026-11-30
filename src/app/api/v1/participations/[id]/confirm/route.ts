import { confirmParticipationSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { confirmParticipation } from "@/modules/commitment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/participations/:id/confirm — confirm own quantity +
 *  agreement in the current round, against the exact current snapshot.
 *  The server returns the computed total. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, confirmParticipationSchema);
    return jsonData(await confirmParticipation(actor, id, body, key));
  })(req);
}
