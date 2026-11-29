/**
 * API route helpers — one place for the cross-cutting HTTP contract.
 *
 * Source: Technical Design §4, Security §2/§8.
 *  - Success envelope: { data }. Errors: { error: { code, message,
 *    retryable, requestId, fieldErrors? } }. No stack traces, no PII.
 *  - `Cache-Control: no-store` on every API response (the pilot forbids
 *    stale policy/suspension reads; the slug is never authorization).
 *  - CSRF: same-origin `Origin` check on every mutation. A request with
 *    an Origin header from another origin is rejected (403). Requests
 *    without an Origin header (curl, server-to-server) are not
 *    browser-CSRF vectors and are allowed through to auth checks.
 *  - `Idempotency-Key` is required on sensitive POST/PATCH/PUT — see
 *    src/infra/idempotency.ts.
 *  - Client IP (for rate limiting) comes from the trusted proxy headers
 *    Vercel sets (`x-forwarded-for`, first entry). The IP itself is
 *    never stored — only hashed scopes (see anonymousActorId).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  ApiError,
  errorEnvelope,
  type ErrorCode,
} from "@/shared/errors";
import { AuthNotConfigured, getAuthAdapter } from "@/infra/auth";
import type { Actor } from "@/infra/auth/adapter";
import { validateIdempotencyKey } from "@/infra/idempotency";

export const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export function newRequestId(): string {
  return crypto.randomUUID();
}

export function jsonData<T>(data: T, status = 200, requestId?: string): NextResponse {
  return NextResponse.json(
    { data },
    { status, headers: { ...NO_STORE_HEADERS, ...(requestId ? { "x-request-id": requestId } : {}) } },
  );
}

export function apiErrorResponse(err: unknown, requestId: string): NextResponse {
  if (err instanceof ApiError) {
    return NextResponse.json(errorEnvelope(err, requestId), {
      status: err.status,
      headers: {
        ...NO_STORE_HEADERS,
        ...(err.code === "RATE_LIMITED" ? { "Retry-After": "60" } : {}),
      },
    });
  }
  if (err instanceof AuthNotConfigured) {
    const apiErr = new ApiError("INTERNAL", "Authentication is not configured");
    return NextResponse.json(errorEnvelope(apiErr, requestId), {
      status: 503,
      headers: NO_STORE_HEADERS,
    });
  }
  // Unknown error: log the message server-side only, never the stack or
  // the error itself to the client.
  console.error("[api] unhandled error:", err instanceof Error ? err.message : "unknown");
  const apiErr = new ApiError("INTERNAL", "An unexpected error occurred");
  return NextResponse.json(errorEnvelope(apiErr, requestId), {
    status: 500,
    headers: NO_STORE_HEADERS,
  });
}

/** Map a Zod failure to the VALIDATION envelope (fieldErrors, no PII). */
export function zodErrorToApiError(err: z.ZodError): ApiError {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const path = issue.path.length > 0 ? issue.path.join(".") : "_";
    (fieldErrors[path] ??= []).push(issue.message);
  }
  return new ApiError("VALIDATION", "Request validation failed", { fieldErrors });
}

/** Parse + strictly validate a JSON request body. */
export async function parseBody<T>(
  req: Request,
  schema: z.ZodType<T>,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError("VALIDATION", "Request body must be valid JSON");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw zodErrorToApiError(parsed.error);
  return parsed.data;
}

/** Same-origin check for mutations: reject a foreign Origin header. */
export function requireSameOrigin(req: Request): void {
  const origin = req.headers.get("origin");
  if (!origin) return;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new ApiError("FORBIDDEN", "Invalid Origin header");
  }
  const requestUrl = new URL(req.url);
  if (originUrl.origin !== requestUrl.origin) {
    throw new ApiError("FORBIDDEN", "Cross-origin requests are not allowed");
  }
}

/** Require + validate the Idempotency-Key header. */
export function requireIdempotencyKey(req: Request): string {
  return validateIdempotencyKey(req.headers.get("Idempotency-Key"));
}

/** Resolve the actor from the request (visitor when unsigned). */
export async function getActor(req: Request): Promise<Actor> {
  return getAuthAdapter().getActor(req);
}

/** Client IP from the trusted proxy chain (Vercel). Never stored raw. */
export function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip") ?? "unknown";
}

/** Wrap a route handler with the standard error envelope. */
export function withApiErrors(
  handler: (req: Request, requestId: string) => Promise<NextResponse>,
): (req: Request) => Promise<NextResponse> {
  return async (req: Request) => {
    const requestId = newRequestId();
    try {
      return await handler(req, requestId);
    } catch (err) {
      return apiErrorResponse(err, requestId);
    }
  };
}

export type { ErrorCode };
