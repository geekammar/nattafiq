/**
 * POST /api/v1/admin/groups/:id/resume — resume a suspended group.
 * Admin only. Idempotency-Key required. Resuming restores ACTIVE and
 * does NOT extend any deadline.
 */
import {
  apiErrorResponse,
  getActor,
  jsonData,
  newRequestId,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
} from "@/infra/http";
import { getAuthAdapter } from "@/infra/auth";
import { adminResumeGroupSchema } from "@/shared/contracts";
import { resumeGroup } from "@/modules/trust/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = newRequestId();
  try {
    requireSameOrigin(req);
    const body = await parseBody(req, adminResumeGroupSchema);
    const key = requireIdempotencyKey(req);
    const adapter = getAuthAdapter();
    const actor = await getActor(req);
    adapter.requireAdmin(actor);
    const { id } = await ctx.params;
    await resumeGroup(actor, id, body, key);
    return jsonData({ groupId: id, moderation: "ACTIVE" }, 200, requestId);
  } catch (err) {
    return apiErrorResponse(err, requestId);
  }
}
