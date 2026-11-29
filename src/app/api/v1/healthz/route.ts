import { NextResponse } from "next/server";
import { checkDbReady, isDatabaseConfigured } from "@/infra/db/client";
import { buildSha, loadEnv } from "@/lib/env";
import { healthResponseSchema } from "@/shared/contracts";

/**
 * GET /api/v1/healthz — service health + build SHA + DB readiness.
 * No secrets, no PII. Fail-closed: in production, a missing DATABASE_URL
 * is a 503 (loadEnv() throws here when required config is absent).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = crypto.randomUUID();
  let env;
  try {
    env = loadEnv();
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL",
          message: "Server configuration is incomplete",
          retryable: false,
          requestId,
        },
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const buildShaValue = buildSha(env);
  let db: "connected" | "not_configured" | "unavailable" = "not_configured";
  if (isDatabaseConfigured()) {
    db = (await checkDbReady()) ? "connected" : "unavailable";
  }

  // Production without a database is a hard failure, not "degraded".
  if (env.NODE_ENV === "production" && db !== "connected") {
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL",
          message: "Database is unavailable",
          retryable: true,
          requestId,
        },
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const body = healthResponseSchema.parse({
    status: db === "unavailable" ? "degraded" : "ok",
    buildSha: buildShaValue,
    db,
    time: new Date().toISOString(),
  });
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
