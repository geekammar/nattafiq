import { ApiError } from "@/shared/errors";
import { redeemInvitationSchema } from "@/shared/contracts";
import {
  getActor,
  getClientIp,
  jsonData,
  parseBody,
  requireIdempotencyKey,
  requireSameOrigin,
  withApiErrors,
} from "@/infra/http";
import { checkRateLimit } from "@/infra/rate-limit";
import { redeemInvitation } from "@/modules/groups/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Per-IP invitation-attempt limit (mirrors the per-account rule in
 *  the service; there is no invite:ip rule in RATE_LIMITS). */
const INVITE_IP_RULE = { name: "invite:ip", limit: 10, windowMs: 10 * 60 * 1000 };

/** POST /api/v1/invitations/redeem — redeem a token (201). Creates
 *  PENDING_APPROVAL — no access before owner approval. */
export const POST = withApiErrors(async (req) => {
  requireSameOrigin(req);
  const key = requireIdempotencyKey(req);
  const actor = await getActor(req);
  const body = await parseBody(req, redeemInvitationSchema);
  const ipLimit = await checkRateLimit(INVITE_IP_RULE, getClientIp(req));
  if (!ipLimit.allowed || ipLimit.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many invitation attempts — try again later");
  }
  return jsonData(await redeemInvitation(actor, body, key), 201);
});
