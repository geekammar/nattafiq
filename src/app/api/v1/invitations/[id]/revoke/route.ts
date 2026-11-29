import { NextResponse } from "next/server";
import {
  getActor,
  NO_STORE_HEADERS,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { revokeInvitation } from "@/modules/groups/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/invitations/:id/revoke — revoke an invitation (204).
 *  New redeems are blocked; approved memberships are untouched. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    await revokeInvitation(actor, id, key);
    return new NextResponse(null, { status: 204, headers: NO_STORE_HEADERS });
  })(req);
}
