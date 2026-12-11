import { acknowledgePaymentReportSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { acknowledgePaymentReport } from "@/modules/payment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/payment-reports/:id/acknowledge — organizer
 *  acknowledges a payment report. Acknowledgment is NEVER
 *  supplier/bank verification. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, acknowledgePaymentReportSchema);
    return jsonData(await acknowledgePaymentReport(actor, id, body, key));
  })(req);
}
