import { ApiError } from "@/shared/errors";
import { joinGroupSchema } from "@/shared/contracts";
import {
  getActor,
  getClientIp,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { checkRateLimit, RATE_LIMITS } from "@/infra/rate-limit";
import { joinGroup } from "@/modules/participation/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/groups/:id/join — join a public group (201).
 *  Private groups join via redeem/approval only (404 here). */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, joinGroupSchema);
    // Per-IP join limit (the per-account limit lives in the service).
    const ipLimit = await checkRateLimit(RATE_LIMITS.joinPerIp, getClientIp(req));
    if (!ipLimit.allowed || ipLimit.failClosed) {
      throw new ApiError("RATE_LIMITED", "Too many joins — try again later");
    }
    const result = await joinGroup(actor, id, body, key);
    return jsonData(result, 201);
  })(req);
}
