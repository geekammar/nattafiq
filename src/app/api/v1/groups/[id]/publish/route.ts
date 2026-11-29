import { publishGroupSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { publishGroup } from "@/modules/groups/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/groups/:id/publish — publish a draft (expectedRevision). */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, publishGroupSchema);
    return jsonData(await publishGroup(actor, id, body, key));
  })(req);
}
