/**
 * GET /api/v1/notifications/:id — one of the actor's own notifications.
 * Another user's id is NOT_FOUND, never a leak.
 */
import { getActor, jsonData, withApiErrors } from "@/infra/http";
import { getNotification } from "@/modules/notifications/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    const { id } = await ctx.params;
    const actor = await getActor(req);
    return jsonData(await getNotification(actor, id), 200);
  })(req);
}
