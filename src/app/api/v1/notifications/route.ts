/**
 * GET /api/v1/notifications — the actor's own notifications, newest
 * first. Cursor pagination (limit ≤ 50). The page envelope also carries
 * the unread count for the bell badge. A user sees ONLY their own
 * notifications — enforced server-side in listNotifications.
 */
import { NextResponse } from "next/server";
import { NO_STORE_HEADERS, getActor, withApiErrors } from "@/infra/http";
import { parsePagination } from "@/shared/pagination";
import { listNotifications } from "@/modules/notifications/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiErrors(async (req) => {
  const searchParams = new URL(req.url).searchParams;
  const params = parsePagination(searchParams);
  const actor = await getActor(req);
  const result = await listNotifications(actor, params);
  return NextResponse.json(
    { data: result.data, page: result.page },
    { status: 200, headers: NO_STORE_HEADERS },
  );
});
