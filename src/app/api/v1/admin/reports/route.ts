/**
 * GET /api/v1/admin/reports — admin abuse-report queue.
 * Admin only (requireAdmin: verified + allowlisted + real MFA +
 * re-verification ≤ 30 min). Cursor pagination, optional ?state=
 * filter. No Idempotency-Key on reads.
 */
import { NextResponse } from "next/server";
import {
  NO_STORE_HEADERS,
  getActor,
  withApiErrors,
} from "@/infra/http";
import { getAuthAdapter } from "@/infra/auth";
import { parsePagination } from "@/shared/pagination";
import { listReports } from "@/modules/trust/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REPORT_STATES = ["OPEN", "REVIEWING", "RESOLVED", "DISMISSED"];

export const GET = withApiErrors(async (req) => {
  const searchParams = new URL(req.url).searchParams;
  const params = parsePagination(searchParams);
  const rawState = searchParams.get("state");
  const state =
    rawState !== null && REPORT_STATES.includes(rawState) ? rawState : undefined;
  const adapter = getAuthAdapter();
  const actor = await getActor(req);
  adapter.requireAdmin(actor);
  const result = await listReports(actor, params, state);
  return NextResponse.json(
    { data: result.data, page: result.page },
    { status: 200, headers: NO_STORE_HEADERS },
  );
});
