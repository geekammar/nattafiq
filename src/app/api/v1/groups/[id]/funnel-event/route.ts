/**
 * POST /api/v1/groups/:id/funnel-event — record one frictionless-auth
 * funnel event (group_viewed, join_intent, auth_started,
 * auth_completed). No auth, no Idempotency-Key (C21, following the
 * C14 share-intent precedent): the event is deduplicated per event +
 * group + pseudonymous actor + UTC day, so a flood cannot inflate the
 * funnel. Analytics ONLY — never proof of a completed step, and it
 * changes no business state. The last funnel step,
 * reservation completion, is NOT recorded here: it is the existing
 * server-side `reservation_created` product event from the join
 * transaction.
 */
import {
  apiErrorResponse,
  getActor,
  jsonData,
  newRequestId,
  parseBody,
  requireSameOrigin,
} from "@/infra/http";
import { funnelEventSchema } from "@/shared/contracts";
import { recordFunnelEvent } from "@/modules/analytics/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = newRequestId();
  try {
    requireSameOrigin(req);
    const body = await parseBody(req, funnelEventSchema);
    const actor = await getActor(req);
    const { id } = await ctx.params;
    await recordFunnelEvent(id, body.event, actor);
    // { recorded: true } is an analytics acknowledgement, not proof
    // that the funnel step happened for a real user.
    return jsonData({ recorded: true, event: body.event }, 200, requestId);
  } catch (err) {
    return apiErrorResponse(err, requestId);
  }
}
