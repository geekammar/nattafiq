/**
 * Auth adapter selection.
 *
 * Clerk is a CANDIDATE, not verified: until the founder approves the
 * provider (and its keys + SDK are wired and verified for Google/email
 * sign-in, MFA, step-up re-verification, revocation and Arabic UX), the
 * production adapter fails closed. The dev fixture adapter is available
 * ONLY when NODE_ENV !== "production" AND ALLOW_DEV_AUTH_FIXTURES is
 * "true" — it is test-only and must never be reachable in production.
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
  if (process.env.NODE_ENV === "production") {
    // Fail closed: no test fixtures, and Clerk is not yet wired.
    throw new AuthNotConfigured(
      "No auth provider is configured for production. Clerk is a candidate, not verified.",
    );
  }
  // Development/test without fixtures: still fail closed rather than
  // inventing an identity.
  return new ClerkAdapter();
}

export { AuthNotConfigured };
export type { AuthAdapter };
