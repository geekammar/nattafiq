/**
 * Auth adapter — identity comes from the provider SDK server-side only.
 *
 * Source: Technical Design §2, Security §2.
 * Clerk is a CANDIDATE, not a verified choice: no Clerk SDK is installed
 * in B00 and no Clerk keys exist. The ClerkAdapter therefore FAILS CLOSED
 * when the keys are absent — it never falls back to passwords, homemade
 * OTP, or an unauthenticated actor.
 *
 * A DevFixtureAdapter exists ONLY when NODE_ENV !== "production" AND
 * ALLOW_DEV_AUTH_FIXTURES === "true". It serves synthetic test users and
 * is labelled test-only everywhere it appears.
 */
import { ApiError } from "@/shared/errors";

export interface Actor {
  /** Local user id (UUID) once provisioned; null for a visitor. */
  userId: string | null;
  issuer: string;
  authSubject: string;
  displayName: string | null;
  verified: boolean;
  suspended: boolean;
  isAdmin: boolean;
  /** True when the current session has real MFA verified. */
  mfaVerified: boolean;
  /** When the admin last re-verified (step-up). Null when never. */
  adminReverifiedAt: Date | null;
}

export interface AuthAdapter {
  /** Resolve the actor from the request. Visitors get a null userId. */
  getActor(req: Request): Promise<Actor>;
  /** Require a verified, non-suspended account. */
  requireVerified(actor: Actor): Actor;
  /** Require admin with real MFA + recent re-verification (30 min). */
  requireAdmin(actor: Actor): Actor;
  /** Ask the provider to revoke the actor's sessions. */
  revokeSessions(userId: string): Promise<void>;
}

export class AuthNotConfigured extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthNotConfigured";
  }
}

const ADMIN_REVERIFICATION_MAX_AGE_MS = 30 * 60 * 1000;

export function requireVerifiedActor(actor: Actor): Actor {
  if (!actor.userId || !actor.verified) {
    throw new ApiError("UNAUTHORIZED", "A verified account is required");
  }
  if (actor.suspended) {
    throw new ApiError("FORBIDDEN", "This account is suspended");
  }
  return actor;
}

export function requireAdminActor(actor: Actor): Actor {
  requireVerifiedActor(actor);
  if (!actor.isAdmin) {
    throw new ApiError("FORBIDDEN", "Admin access is required");
  }
  if (!actor.mfaVerified) {
    throw new ApiError("FORBIDDEN", "Admin access requires MFA");
  }
  if (
    !actor.adminReverifiedAt ||
    Date.now() - actor.adminReverifiedAt.getTime() > ADMIN_REVERIFICATION_MAX_AGE_MS
  ) {
    throw new ApiError("FORBIDDEN", "Admin re-verification is required (step-up)");
  }
  return actor;
}

/** Clerk candidate adapter — NOT VERIFIED in B00. Fails closed. */
export class ClerkAdapter implements AuthAdapter {
  constructor() {
    if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || !process.env.CLERK_SECRET_KEY) {
      throw new AuthNotConfigured(
        "Clerk keys are not configured. Clerk is a candidate, not verified — " +
          "no sign-in is possible until the founder approves the provider and its keys are provisioned.",
      );
    }
    // The Clerk SDK (@clerk/nextjs) is deliberately NOT installed in B00.
    // Installing it — and wiring Google/email sign-in, MFA, revocation and
    // Arabic UX verification — is a B01 task gated on founder approval.
    throw new AuthNotConfigured(
      "Clerk SDK is not installed in B00 (pending founder approval of the provider).",
    );
  }

  async getActor(): Promise<Actor> {
    throw new AuthNotConfigured("Clerk adapter is not operational in B00");
  }

  requireVerified(actor: Actor): Actor {
    return requireVerifiedActor(actor);
  }

  requireAdmin(actor: Actor): Actor {
    return requireAdminActor(actor);
  }

  async revokeSessions(): Promise<void> {
    throw new AuthNotConfigured("Clerk adapter is not operational in B00");
  }
}

/** Test-only fixture adapter. Synthetic users only. */
export class DevFixtureAdapter implements AuthAdapter {
  private readonly fixtures = new Map<string, Actor>([
    [
      "fixture-organizer",
      {
        userId: "00000000-0000-4000-8000-000000000001",
        issuer: "dev-fixture",
        authSubject: "fixture-organizer",
        displayName: "منظّم تجريبي",
        verified: true,
        suspended: false,
        isAdmin: false,
        mfaVerified: false,
        adminReverifiedAt: null,
      },
    ],
    [
      "fixture-buyer",
      {
        userId: "00000000-0000-4000-8000-000000000002",
        issuer: "dev-fixture",
        authSubject: "fixture-buyer",
        displayName: "مشترٍ تجريبي",
        verified: true,
        suspended: false,
        isAdmin: false,
        mfaVerified: false,
        adminReverifiedAt: null,
      },
    ],
    [
      "fixture-admin",
      {
        userId: "00000000-0000-4000-8000-000000000003",
        issuer: "dev-fixture",
        authSubject: "fixture-admin",
        displayName: "مسؤول تجريبي",
        verified: true,
        suspended: false,
        isAdmin: true,
        mfaVerified: true,
        adminReverifiedAt: new Date(),
      },
    ],
  ]);

  async getActor(req: Request): Promise<Actor> {
    const fixture = req.headers.get("x-dev-fixture");
    const actor = fixture ? this.fixtures.get(fixture) : undefined;
    if (!actor) {
      return {
        userId: null,
        issuer: "dev-fixture",
        authSubject: "visitor",
        displayName: null,
        verified: false,
        suspended: false,
        isAdmin: false,
        mfaVerified: false,
        adminReverifiedAt: null,
      };
    }
    return actor;
  }

  requireVerified(actor: Actor): Actor {
    return requireVerifiedActor(actor);
  }

  requireAdmin(actor: Actor): Actor {
    return requireAdminActor(actor);
  }

  async revokeSessions(): Promise<void> {
    // Fixtures have no provider sessions to revoke.
  }
}
