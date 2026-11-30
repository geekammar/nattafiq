import { paymentInstructionsSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { setPaymentInstructions } from "@/modules/payment/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PUT /api/v1/groups/:id/payment-instructions — organizer sets the
 *  private external payment instructions (before confirmation only).
 *  Versioned + encrypted, bound to the current offer version; any
 *  change requires a new offer version. Fails closed when the key or
 *  the feature flag is missing. */
export async function PUT(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, paymentInstructionsSchema);
    return jsonData(await setPaymentInstructions(actor, id, body, key));
  })(req);
}
