/**
 * GET /api/v1/admin/console — founder console aggregations.
 * Admin only (requireAdmin: verified + allowlisted + real MFA +
 * re-verification ≤ 30 min). No Idempotency-Key on reads.
 */
import { NextResponse } from "next/server";
import { NO_STORE_HEADERS, getActor, withApiErrors } from "@/infra/http";
import { getAuthAdapter } from "@/infra/auth";
import { getFounderConsole } from "@/modules/analytics/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiErrors(async (req) => {
  const adapter = getAuthAdapter();
  const actor = await getActor(req);
  adapter.requireAdmin(actor);
  const result = await getFounderConsole();
  return NextResponse.json({ data: result }, { status: 200, headers: NO_STORE_HEADERS });
});
