import { reportIssueSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { reportIssue } from "@/modules/fulfillment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/items/:id/report-issue — the participant reports an
 *  issue on their OWN item. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, reportIssueSchema);
    return jsonData(await reportIssue(actor, id, body, key));
  })(req);
}
