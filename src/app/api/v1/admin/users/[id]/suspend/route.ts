/**
 * POST /api/v1/admin/users/:id/suspend — suspend a user.
 * Admin only. Idempotency-Key required. Sets suspended_at (local deny
 * on every sensitive request) and revokes the target's provider
 * sessions; an admin cannot suspend themself.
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
import { adminSuspendUserSchema } from "@/shared/contracts";
import { suspendUser } from "@/modules/identity/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = newRequestId();
  try {
    requireSameOrigin(req);
    const body = await parseBody(req, adminSuspendUserSchema);
    const key = requireIdempotencyKey(req);
    const adapter = getAuthAdapter();
    const actor = await getActor(req);
    adapter.requireAdmin(actor);
    const { id } = await ctx.params;
    await suspendUser(actor, id, body, key);
    return jsonData({ userId: id, suspended: true }, 200, requestId);
  } catch (err) {
    return apiErrorResponse(err, requestId);
  }
}
