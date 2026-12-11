import { openConfirmationRoundSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { openConfirmationRound } from "@/modules/commitment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/groups/:id/confirmation-rounds — open a confirmation
 *  round (organizer). Requires a FINAL offer, the minimum reached, and
 *  a valid deadline; freezes the exact offer version + terms. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, openConfirmationRoundSchema);
    return jsonData(await openConfirmationRound(actor, id, body, key), 201);
  })(req);
}
