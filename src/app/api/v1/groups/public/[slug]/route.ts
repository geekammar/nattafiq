import { ApiError } from "@/shared/errors";
import { getPublicGroupBySlug } from "@/modules/groups/service";
import { jsonData, withApiErrors } from "@/infra/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/groups/public/:slug — public group DTO (404 otherwise). */
export async function GET(
  _req: Request,
  ctx: { params: Promise<{ slug: string }> },
) {
  return withApiErrors(async () => {
    const { slug } = await ctx.params;
    const group = await getPublicGroupBySlug(slug);
    if (!group) throw new ApiError("NOT_FOUND", "Group not found");
    return jsonData(group);
  })(_req);
}
