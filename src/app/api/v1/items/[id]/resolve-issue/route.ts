import { resolveIssueSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { resolveIssue } from "@/modules/fulfillment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/items/:id/resolve-issue — the participant records
 *  their OWN item outcome (RECEIVED / FAILED). No forced receipt. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, resolveIssueSchema);
    return jsonData(await resolveIssue(actor, id, body, key));
  })(req);
}
