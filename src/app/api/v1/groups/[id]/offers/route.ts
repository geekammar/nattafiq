import { newOfferSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { publishOffer } from "@/modules/offers/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/groups/:id/offers — publish a new immutable offer
 *  version (201). Old acceptances are reset to INTERESTED. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, newOfferSchema);
    // See POST /groups: normalize the offer's defaulted money fields
    // from the input type to the service's z.infer (output) type.
    const normalized = {
      ...body,
      offer: {
        ...body.offer,
        extraPerUnitMinor: body.offer.extraPerUnitMinor ?? "0",
        extraPerParticipantMinor: body.offer.extraPerParticipantMinor ?? "0",
      },
    };
    return jsonData(await publishOffer(actor, id, normalized, key), 201);
  })(req);
}
