import { createInvitationSchema } from "@/shared/contracts";
import {
  NO_STORE_HEADERS,
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { NextResponse } from "next/server";
import { parsePagination } from "@/shared/pagination";
import { createInvitation } from "@/modules/groups/service";
import { listGroupInvitations } from "@/modules/notifications/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/groups/:id/invitations — organizer only. Metadata only:
 *  id / created_at / expires_at / revoked_at / status. The token hash
 *  is never selected and never returned. */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    const { id } = await ctx.params;
    const params = parsePagination(new URL(req.url).searchParams);
    const actor = await getActor(req);
    const result = await listGroupInvitations(actor, id, params);
    return NextResponse.json(
      { data: result.data, page: result.page },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  })(req);
}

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
