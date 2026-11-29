/**
 * POST /api/v1/groups/:id/share-intent — record a share intent.
 * No auth, no Idempotency-Key (C14): the event is deduplicated per
 * group + channel + UTC day, so a flood cannot inflate the count.
 * Share intent is analytics ONLY — never proof of delivery.
 */
import {
  apiErrorResponse,
  getActor,
  jsonData,
  newRequestId,
  parseBody,
  requireSameOrigin,
} from "@/infra/http";
import { shareIntentSchema } from "@/shared/contracts";
import { recordShareIntent } from "@/modules/analytics/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = newRequestId();
  try {
    requireSameOrigin(req);
    const body = await parseBody(req, shareIntentSchema);
    const actor = await getActor(req);
    const { id } = await ctx.params;
    await recordShareIntent(id, body.channel, actor);
    // { recorded: true } is an analytics acknowledgement, not proof
    // that anyone received or opened the share.
    return jsonData({ recorded: true, channel: body.channel }, 200, requestId);
  } catch (err) {
    return apiErrorResponse(err, requestId);
  }
}
