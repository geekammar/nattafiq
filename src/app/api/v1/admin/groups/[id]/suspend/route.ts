/**
 * POST /api/v1/admin/groups/:id/suspend — suspend a group.
 * Admin only. Idempotency-Key required. Suspension flips moderation
 * only; it never changes the lifecycle or deletes history.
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
import { adminSuspendGroupSchema } from "@/shared/contracts";
import { suspendGroup } from "@/modules/trust/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = newRequestId();
  try {
    requireSameOrigin(req);
    const body = await parseBody(req, adminSuspendGroupSchema);
    const key = requireIdempotencyKey(req);
    const adapter = getAuthAdapter();
    const actor = await getActor(req);
    adapter.requireAdmin(actor);
    const { id } = await ctx.params;
    await suspendGroup(actor, id, body, key);
    return jsonData({ groupId: id, moderation: "SUSPENDED" }, 200, requestId);
  } catch (err) {
    return apiErrorResponse(err, requestId);
  }
}
