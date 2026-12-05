import { disputePaymentReportSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { disputePaymentReport } from "@/modules/payment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/payment-reports/:id/dispute — the reporting
 *  participant disputes their own report (manifest: participant
 *  only). Disputed state, audited. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, disputePaymentReportSchema);
    return jsonData(await disputePaymentReport(actor, id, body, key));
  })(req);
}
