/**
 * Auth adapter — identity comes from the provider SDK server-side only.
 *
 * Clerk is the verified provider for B00 staging (development instance;
 * see docs/ADR-002-auth-clerk.md). Without keys the ClerkAdapter FAILS
 * CLOSED — it never falls back to passwords, homemade OTP, or an
 * unauthenticated actor.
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

/** Clerk adapter — verified in B00 staging (development instance).
 *
 * Identity comes from the Clerk SDK server-side only. Without keys it
 * fails closed (AuthNotConfigured) — it never falls back to passwords,
 * homemade OTP, or an unauthenticated actor. Admin step-up
 * re-verification is enforced by Clerk at the admin boundary (see
 * requireClerkAdminStepUp); the adapter's requireAdmin additionally
 * requires real MFA on the session.
 */
export class ClerkAdapter implements AuthAdapter {
  constructor() {
    if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || !process.env.CLERK_SECRET_KEY) {
      throw new AuthNotConfigured(
        "Clerk keys are not configured — authenticated routes fail closed.",
      );
    }
  }

  async getActor(): Promise<Actor> {
    const { resolveClerkActor } = await import("./clerk");
    return resolveClerkActor();
  }

  requireVerified(actor: Actor): Actor {
    return requireVerifiedActor(actor);
  }

  requireAdmin(actor: Actor): Actor {
    return requireAdminActor(actor);
  }

  async revokeSessions(userId: string): Promise<void> {
    // userId here is the Clerk user id (auth_subject), not the internal UUID.
    const { revokeClerkSessions } = await import("./clerk");
    await revokeClerkSessions(userId);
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
    [
      // Admin allowlisted but WITHOUT MFA in this session — the
      // negative admin path (requireAdmin must reject "requires MFA").
      "fixture-admin-no-mfa",
      {
        userId: "00000000-0000-4000-8000-000000000003",
        issuer: "dev-fixture",
        authSubject: "fixture-admin",
        displayName: "مسؤول تجريبي",
        verified: true,
        suspended: false,
        isAdmin: true,
        mfaVerified: false,
        adminReverifiedAt: new Date(),
      },
    ],
    [
      // Admin with MFA but a STALE re-verification (1h ago) — the
      // negative admin path (requireAdmin must reject "step-up").
      "fixture-admin-stale",
      {
        userId: "00000000-0000-4000-8000-000000000003",
        issuer: "dev-fixture",
        authSubject: "fixture-admin",
        displayName: "مسؤول تجريبي",
        verified: true,
        suspended: false,
        isAdmin: true,
        mfaVerified: true,
        adminReverifiedAt: new Date(Date.now() - 60 * 60 * 1000),
      },
    ],
    [
      // A second buyer, for cross-user authorization tests.
      "fixture-buyer-2",
      {
        userId: "00000000-0000-4000-8000-000000000004",
        issuer: "dev-fixture",
        authSubject: "fixture-buyer-2",
        displayName: "مشترٍ تجريبي ثانٍ",
        verified: true,
        suspended: false,
        isAdmin: false,
        mfaVerified: false,
        adminReverifiedAt: null,
      },
    ],
    [
      // A second organizer, for cross-owner authorization tests.
      "fixture-organizer-2",
      {
        userId: "00000000-0000-4000-8000-000000000005",
        issuer: "dev-fixture",
        authSubject: "fixture-organizer-2",
        displayName: "منظّم تجريبي ثانٍ",
        verified: true,
        suspended: false,
        isAdmin: false,
        mfaVerified: false,
        adminReverifiedAt: null,
      },
    ],
    [
      // Suspended buyer — B02 repair workstream 4 (member-access e2e):
      // an approved member whose account is suspended must be denied
      // member access (neutral 404 on private groups, public projection
      // at most on public groups). Dev-fixture only, never production.
      "fixture-suspended-buyer",
      {
        userId: "00000000-0000-4000-8000-000000000008",
        issuer: "dev-fixture",
        authSubject: "fixture-suspended-buyer",
        displayName: "مشترٍ موقوف تجريبي",
        verified: true,
        suspended: true,
        isAdmin: false,
        mfaVerified: false,
        adminReverifiedAt: null,
      },
    ],
    [
      // Third/fourth organizers — used ONLY by the refresh e2e suite
      // (tests/e2e/b01-refresh.spec.ts) so its group creations do not
      // share the 5/24h per-account budget with b01.spec.ts.
      "fixture-organizer-3",
      {
        userId: "00000000-0000-4000-8000-000000000006",
        issuer: "dev-fixture",
        authSubject: "fixture-organizer-3",
        displayName: "منظّم تجريبي ثالث",
        verified: true,
        suspended: false,
        isAdmin: false,
        mfaVerified: false,
        adminReverifiedAt: null,
      },
    ],
    [
      "fixture-organizer-4",
      {
        userId: "00000000-0000-4000-8000-000000000007",
        issuer: "dev-fixture",
        authSubject: "fixture-organizer-4",
        displayName: "منظّم تجريبي رابع",
        verified: true,
        suspended: false,
        isAdmin: false,
        mfaVerified: false,
        adminReverifiedAt: null,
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
