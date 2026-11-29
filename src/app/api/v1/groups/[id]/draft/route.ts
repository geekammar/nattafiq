import { draftPatchSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { patchDraft } from "@/modules/groups/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/v1/groups/:id/draft — edit a draft (expectedRevision). */
export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    const key = requireIdempotencyKey(req);
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const body = await parseBody(req, draftPatchSchema);
    // See POST /groups: normalize the offer's defaulted money fields
    // from the input type to the service's z.infer (output) type.
    const { offer, ...rest } = body;
    const patched = {
      ...rest,
      ...(offer
        ? {
            offer: {
              ...offer,
              extraPerUnitMinor: offer.extraPerUnitMinor ?? "0",
              extraPerParticipantMinor: offer.extraPerParticipantMinor ?? "0",
            },
          }
        : {}),
    };
    return jsonData(await patchDraft(actor, id, patched, key));
  })(req);
}
