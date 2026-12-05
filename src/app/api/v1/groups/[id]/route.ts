import { getGroupViewById } from "@/modules/groups/access";
import { getMyParticipationForGroup } from "@/modules/participation/service";
import { ApiError } from "@/shared/errors";
import { groupViewDtoSchema } from "@/shared/contracts";
import { getActor, jsonData, withApiErrors } from "@/infra/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/v1/groups/:id — role-scoped group view, resolved by the
 * SAME shared access module as the /g/[slug] page (B02 repair,
 * workstream 4), so the page and the API can never disagree:
 *  - owner / approved member: authorized detail + role + own
 *    participation (null when they hold none);
 *  - pending applicant: only their own status (minimal shape);
 *  - anyone else on a published public group: the public projection
 *    (+ own participation when signed in);
 *  - otherwise: neutral 404 — no existence leak.
 * No payment instructions, member identities, or private contact in
 * any shape; payment instructions live behind their own endpoint.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const view = await getGroupViewById(id, actor, getMyParticipationForGroup);
    if (view.kind === "not-found") throw new ApiError("NOT_FOUND", "Group not found");
    if (view.kind === "pending") return jsonData(groupViewDtoSchema.parse(view.detail));
    return jsonData(groupViewDtoSchema.parse(view.group));
  })(req);
}
