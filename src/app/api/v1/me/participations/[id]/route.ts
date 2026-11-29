import { getMyParticipation } from "@/modules/participation/service";
import { getActor, jsonData, withApiErrors } from "@/infra/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/me/participations/:id — own participation snapshot only. */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    const { id } = await ctx.params;
    const actor = await getActor(req);
    return jsonData(await getMyParticipation(actor, id));
  })(req);
}
