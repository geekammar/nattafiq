import { resolvePaymentReportSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { resolvePaymentReport } from "@/modules/payment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/payment-reports/:id/resolve — organizer resolves a
 *  disputed report to ACKNOWLEDGED or VOIDED with a reason. No funds
 *  movement. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, resolvePaymentReportSchema);
    return jsonData(await resolvePaymentReport(actor, id, body, key));
  })(req);
}
