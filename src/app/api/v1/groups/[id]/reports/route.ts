/**
 * POST /api/v1/groups/:id/reports — submit an abuse report.
 * Anonymous allowed (reporter_id NULL); authenticated reporters are
 * recorded. Idempotency-Key required. 201 on creation.
 */
import {
  apiErrorResponse,
  getActor,
  getClientIp,
  jsonData,
  newRequestId,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
} from "@/infra/http";
import { reportAbuseSchema } from "@/shared/contracts";
import { submitReport } from "@/modules/trust/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = newRequestId();
  try {
    requireSameOrigin(req);
    const body = await parseBody(req, reportAbuseSchema);
    const key = requireIdempotencyKey(req);
    const actor = await getActor(req);
    const { id } = await ctx.params;
    const result = await submitReport({
      groupId: id,
      body,
      key,
      actor,
      clientIp: getClientIp(req),
    });
    return jsonData(result, 201, requestId);
  } catch (err) {
    return apiErrorResponse(err, requestId);
  }
}
