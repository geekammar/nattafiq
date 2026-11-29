import { NextResponse } from "next/server";
import { parsePagination } from "@/shared/pagination";
import { getActor, NO_STORE_HEADERS, withApiErrors } from "@/infra/http";
import { listParticipants } from "@/modules/participation/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/groups/:id/participants — owner roster (cursor).
 *  Optional ?state= filter. */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const searchParams = new URL(req.url).searchParams;
    const params = parsePagination(searchParams);
    const state = searchParams.get("state") ?? undefined;
    const result = await listParticipants(actor, id, params, state);
    return NextResponse.json(result, { headers: NO_STORE_HEADERS });
  })(req);
}
