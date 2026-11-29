import { getGroupDetail } from "@/modules/groups/service";
import { getActor, jsonData, withApiErrors } from "@/infra/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/groups/:id — authorized detail (owner / approved member;
 *  pending applicants see only their own status). */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    const { id } = await ctx.params;
    const actor = await getActor(req);
    return jsonData(await getGroupDetail(actor, id));
  })(req);
}
