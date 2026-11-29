import { NextResponse } from "next/server";
import { parsePagination } from "@/shared/pagination";
import { getActor, NO_STORE_HEADERS, withApiErrors } from "@/infra/http";
import { listMyGroups } from "@/modules/groups/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/me/groups — owned/joined group summaries (cursor). */
export const GET = withApiErrors(async (req) => {
  const actor = await getActor(req);
  const params = parsePagination(new URL(req.url).searchParams);
  const result = await listMyGroups(actor, params);
  return NextResponse.json(result, { headers: NO_STORE_HEADERS });
});
