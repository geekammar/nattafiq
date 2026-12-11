import { createPaymentReportSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { createPaymentReport } from "@/modules/payment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/participations/:id/payment-reports — participant
 *  reports an external payment (after the order is recorded). State
 *  starts REPORTED. This is NOT bank verification. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, createPaymentReportSchema);
    return jsonData(await createPaymentReport(actor, id, body, key), 201);
  })(req);
}
