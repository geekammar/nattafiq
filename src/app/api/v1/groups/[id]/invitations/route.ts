import { createInvitationSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { createInvitation } from "@/modules/groups/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/groups/:id/invitations — create a private invitation
 *  (201). The token is returned ONCE, here only. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, createInvitationSchema);
    return jsonData(await createInvitation(actor, id, body, key), 201);
  })(req);
}
