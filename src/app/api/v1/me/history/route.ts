import { NextResponse } from "next/server";
import { parsePagination } from "@/shared/pagination";
import { myHistoryDtoSchema } from "@/modules/history/dtos";
import { getMyHistory } from "@/modules/history/service";
import { getActor, NO_STORE_HEADERS, withApiErrors } from "@/infra/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/v1/me/history — the caller's OWN agreement history across
 * groups (B02 final closure, §4). One entry per participation that
 * holds at least one confirmation or an executed-order line: own
 * confirmations across all rounds, own fulfillment item (final
 * agreed quantity / total, delivery / receipt outcome), and the
 * group-level executed order snapshot (aggregate totals; the
 * externalReference is nulled — only the owner sees it, via the
 * group history endpoint). A participant sees ONLY their own rows;
 * the query is keyed on their user id throughout. Verified account
 * required — guests have no history to inspect.
 */
export const GET = withApiErrors(async (req) => {
  const actor = await getActor(req);
  const params = parsePagination(new URL(req.url).searchParams);
  const result = await getMyHistory(actor, params);
  return NextResponse.json(myHistoryDtoSchema.parse(result), {
    headers: NO_STORE_HEADERS,
  });
});
