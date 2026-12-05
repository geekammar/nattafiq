import { revokeMembershipSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { revokeMembership } from "@/modules/participation/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/groups/:id/members/:userId/revoke — organizer only.
 *  Revokes a member's membership (B02c §5, ADR-005). A live
 *  participation is cancelled with it; revocation is refused while
 *  the member is part of an executed order or holds a live payment
 *  obligation / open dispute. The reason is required and audited. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string; userId: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id, userId } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, revokeMembershipSchema);
    return jsonData(await revokeMembership(actor, id, userId, body, key));
  })(req);
}
