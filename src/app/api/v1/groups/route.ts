import { createGroupSchema } from "@/shared/contracts";
import {
  getActor,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { createGroup } from "@/modules/groups/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/groups — create a group in DRAFT (201). */
export const POST = withApiErrors(async (req) => {
  requireSameOrigin(req);
  const key = requireIdempotencyKey(req);
  const actor = await getActor(req);
  const body = await parseBody(req, createGroupSchema);
  // parseBody returns the schema's input type, where the offer's
  // extraPerUnitMinor / extraPerParticipantMinor are still optional
  // (Zod applies the "0" defaults at runtime). Normalize so the body
  // matches the service's z.infer (output) type.
  const result = await createGroup(
    actor,
    {
      ...body,
      offer: {
        ...body.offer,
        extraPerUnitMinor: body.offer.extraPerUnitMinor ?? "0",
        extraPerParticipantMinor: body.offer.extraPerParticipantMinor ?? "0",
      },
    },
    key,
  );
  return jsonData(result, 201);
});
