import { getGroupHistory } from "@/modules/history/service";
import { getActor, jsonData, withApiErrors } from "@/infra/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/v1/groups/:id/history — group agreement history (B02
 * final closure, §4). Read-only views over the immutable records:
 * all offer versions, all confirmation rounds, the executed order
 * snapshot, the caller's own confirmations; the owner additionally
 * gets per-participant agreement records.
 *  - owner / approved member: full / own-only history, any lifecycle,
 *    any moderation (suspension preserves historical access);
 *  - anyone on a published public group: the aggregate history
 *    (offers, rounds, order totals) + their own confirmations when
 *    signed in;
 *  - otherwise: neutral 404 — no existence leak, and guests NEVER
 *    access private agreements.
 * No payment instructions, private contact, or invitation tokens in
 * any shape; the order's externalReference is owner-only.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  return withApiErrors(async () => {
    const { id } = await ctx.params;
    const actor = await getActor(req);
    const history = await getGroupHistory(actor, id);
    return jsonData(history);
  })(req);
}
