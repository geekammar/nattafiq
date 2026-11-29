/**
 * Server-component actor resolution for B01 pages.
 *
 * Server Components import service functions directly (no self-HTTP), so
 * the actor must be resolved from the incoming request. `next/headers`
 * exposes the request headers — including the dev-only `x-dev-fixture`
 * header the fixture adapter reads — so fixture auth works on page
 * loads exactly as it does on API routes. In production the Clerk
 * adapter resolves the session from its own cookies and ignores the
 * synthetic request entirely.
 *
 * Returns null when auth is not configured (fail closed: pages render a
 * "sign-in unavailable" state instead of inventing an identity).
 */
import { headers } from "next/headers";
import { AuthNotConfigured, getAuthAdapter } from "@/infra/auth";
import type { Actor } from "@/infra/auth/adapter";

export async function getPageActor(): Promise<Actor | null> {
  const h = await headers();
  const fixture = h.get("x-dev-fixture");
  const req = new Request("http://localhost/page", {
    headers: fixture ? { "x-dev-fixture": fixture } : {},
  });
  try {
    return await getAuthAdapter().getActor(req);
  } catch (err) {
    if (err instanceof AuthNotConfigured) return null;
    throw err;
  }
}
