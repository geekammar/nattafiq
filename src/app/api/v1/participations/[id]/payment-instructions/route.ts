import {
  getActor,
  jsonData,
  withApiErrors,
} from "@/infra/http";
import { getPaymentInstructionsForParticipation } from "@/modules/payment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/participations/:id/payment-instructions — the
 *  participant's own decrypted instructions, private external groups
 *  only, ORDERED selected members, after execution. no-store (the
 *  jsonData helper always sends Cache-Control: no-store). Carries the
 *  explicit disclosure that external transfers are NOT protected or
 *  verified by Nattafiq. */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    const { id } = await ctx.params;
    const actor = await getActor(req);
    return jsonData(await getPaymentInstructionsForParticipation(actor, id));
  })(req);
}
