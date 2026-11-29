/**
 * Cursor pagination — stable cursor (created_at, id).
 * Source: Technical Design §4: default page 20, max 50, stable cursor.
 *
 * The cursor is base64url JSON: { "t": "<ISO created_at>", "id": "<uuid>" }.
 * A bad cursor is a validation error, never a silent reset.
 */
import { ApiError } from "./errors";

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

export interface PageCursor {
  createdAt: string;
  id: string;
}

export interface PageParams {
  limit: number;
  cursor: PageCursor | null;
}

export function parsePagination(
  searchParams: URLSearchParams,
): PageParams {
  const rawLimit = searchParams.get("limit");
  let limit = DEFAULT_PAGE_SIZE;
  if (rawLimit !== null) {
    const parsed = Number.parseInt(rawLimit, 10);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new ApiError("VALIDATION", "limit must be a positive integer");
    }
    limit = Math.min(parsed, MAX_PAGE_SIZE);
  }
  const rawCursor = searchParams.get("cursor");
  if (rawCursor === null) return { limit, cursor: null };
  return { limit, cursor: decodeCursor(rawCursor) };
}

export function encodeCursor(row: { createdAt: Date; id: string }): string {
  const payload = JSON.stringify({
    t: row.createdAt.toISOString(),
    id: row.id,
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

export function decodeCursor(raw: string): PageCursor {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    );
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as { t?: unknown }).t !== "string" ||
      typeof (parsed as { id?: unknown }).id !== "string" ||
      Number.isNaN(Date.parse((parsed as { t: string }).t))
    ) {
      throw new Error("bad cursor shape");
    }
    return {
      createdAt: (parsed as { t: string }).t,
      id: (parsed as { id: string }).id,
    };
  } catch {
    throw new ApiError("VALIDATION", "cursor is invalid");
  }
}

/** Build the list envelope. `nextCursor` is null on the last page. */
export function pageEnvelope<T>(
  data: T[],
  nextCursor: string | null,
): { data: T[]; page: { nextCursor: string | null } } {
  return { data, page: { nextCursor } };
}

/**
 * Given a page of rows fetched with limit + 1, split off the extra row
 * and compute the next cursor. Rows must carry createdAt (Date) + id.
 */
export function paginateRows<T extends { createdAt: Date; id: string }>(
  rows: T[],
  limit: number,
): { items: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { items: rows, nextCursor: null };
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return { items, nextCursor: encodeCursor(last) };
}
