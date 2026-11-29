/**
 * Auth adapter selection.
 *
 * Clerk is the verified provider for B00 staging (development instance):
 * the production adapter is ClerkAdapter, which fails closed when its
 * keys are absent. The dev fixture adapter is available ONLY when
 * NODE_ENV !== "production" AND ALLOW_DEV_AUTH_FIXTURES is "true" — it
 * is test-only and must never be reachable in production.
 */
import {
  AuthNotConfigured,
  ClerkAdapter,
  DevFixtureAdapter,
  type AuthAdapter,
} from "./adapter";

export function getAuthAdapter(): AuthAdapter {
  if (
    process.env.NODE_ENV !== "production" &&
    process.env.ALLOW_DEV_AUTH_FIXTURES === "true"
  ) {
    return new DevFixtureAdapter();
  }
  // ClerkAdapter throws AuthNotConfigured when its keys are absent —
  // fail closed rather than inventing an identity.
  return new ClerkAdapter();
}

export { AuthNotConfigured };
export type { AuthAdapter };
