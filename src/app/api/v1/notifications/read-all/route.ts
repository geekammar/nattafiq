/**
 * POST /api/v1/notifications/read-all — mark all of the actor's own
 * unread notifications as read. Returns { marked }. Idempotency-Key
 * required (house rule for POSTs).
 */
import {
  getActor,
  jsonData,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { markAllNotificationsRead } from "@/modules/notifications/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return withApiErrors(async () => {
    requireSameOrigin(req);
    requireIdempotencyKey(req);
    const actor = await getActor(req);
    return jsonData(await markAllNotificationsRead(actor), 200);
  })(req);
}
