/**
 * POST /api/v1/admin/reports/:id/review — review an abuse report.
 * Admin only. Idempotency-Key required. Body is parsed first (safe),
 * then requireAdmin, then the service re-checks admin access.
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
import { adminReviewReportSchema } from "@/shared/contracts";
import { reviewReport } from "@/modules/trust/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = newRequestId();
  try {
    requireSameOrigin(req);
    const body = await parseBody(req, adminReviewReportSchema);
    const key = requireIdempotencyKey(req);
    const adapter = getAuthAdapter();
    const actor = await getActor(req);
    adapter.requireAdmin(actor);
    const { id } = await ctx.params;
    const result = await reviewReport(actor, id, body, key);
    return jsonData(result, 200, requestId);
  } catch (err) {
    return apiErrorResponse(err, requestId);
  }
}
