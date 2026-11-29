/**
 * Clerk-backed actor resolution (server-side only, Node runtime).
 *
 * - Identity comes from Clerk's session (`auth()` + `currentUser()`).
 * - The Clerk user id is mapped to an internal `users` row keyed by
 *   (issuer = "clerk", auth_subject = Clerk user id). The row is created
 *   on first sign-in, inside a transaction, and never keyed by email:
 *   email is never the identity basis.
 * - `verified` means the primary email address is verified by Clerk
 *   (Google sign-in implies a verified email).
 * - `mfaVerified` is true only when this session completed a second
 *   factor (session claim `plv === "second_factor"`) AND the user has
 *   MFA enabled on their Clerk account.
 * - Admin membership is a local allowlist (ADMIN_ALLOWLIST, comma
 *   separated Clerk user ids, provisioned out-of-band). Empty allowlist
 *   means nobody is admin — fail closed.
 * - No Clerk keys => AuthNotConfigured (fail closed). This module is
 *   never imported by the middleware (edge) — only by Node pages.
 */
import { auth, clerkClient, currentUser } from "@clerk/nextjs/server";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { ApiError } from "@/shared/errors";
import { getPool } from "@/infra/db/client";
import { users } from "@/infra/db/schema";
import {
  AuthNotConfigured,
  type Actor,
} from "./adapter";

const CLERK_ISSUER = "clerk";

function clerkKeysConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY,
  );
}

function adminAllowlist(): Set<string> {
  return new Set(
    (process.env.ADMIN_ALLOWLIST ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

function primaryEmailVerified(user: NonNullable<Awaited<ReturnType<typeof currentUser>>>): boolean {
  const primary = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId);
  return primary?.verification?.status === "verified";
}

/** Resolve the current actor from the Clerk session. Visitors get a null userId. */
export async function resolveClerkActor(): Promise<Actor> {
  if (!clerkKeysConfigured()) {
    throw new AuthNotConfigured("Clerk keys are not configured — authenticated routes fail closed.");
  }
  const { userId, sessionClaims } = await auth();
  const visitor: Actor = {
    userId: null,
    issuer: CLERK_ISSUER,
    authSubject: "visitor",
    displayName: null,
    verified: false,
    suspended: false,
    isAdmin: false,
    mfaVerified: false,
    adminReverifiedAt: null,
  };
  if (!userId) return visitor;

  const clerkUser = await currentUser();
  if (!clerkUser) return visitor;

  const verified = primaryEmailVerified(clerkUser);
  const mfaVerified =
    clerkUser.twoFactorEnabled === true &&
    (sessionClaims as { plv?: string } | null)?.plv === "second_factor";

  // Map (or provision) the internal user row. Email is never the key.
  const pool = getPool();
  const db = drizzle(pool);
  const displayName =
    clerkUser.fullName ??
    clerkUser.emailAddresses.find((e) => e.id === clerkUser.primaryEmailAddressId)
      ?.emailAddress ??
    "مستخدم نتفق";
  const rows = await db
    .insert(users)
    .values({
      issuer: CLERK_ISSUER,
      authSubject: clerkUser.id,
      displayName,
    })
    .onConflictDoNothing()
    .returning({ id: users.id });
  let internalId = rows[0]?.id ?? null;
  let suspended = false;
  if (!internalId) {
    const existing = await db
      .select({ id: users.id, suspendedAt: users.suspendedAt })
      .from(users)
      .where(and(eq(users.issuer, CLERK_ISSUER), eq(users.authSubject, clerkUser.id)))
      .limit(1);
    internalId = existing[0]?.id ?? null;
    suspended = Boolean(existing[0]?.suspendedAt);
  }

  return {
    userId: internalId,
    issuer: CLERK_ISSUER,
    authSubject: clerkUser.id,
    displayName,
    verified,
    suspended,
    isAdmin: adminAllowlist().has(clerkUser.id),
    mfaVerified,
    // Step-up freshness is enforced by Clerk's reverification check at
    // the admin boundary (see requireClerkAdminStepUp); the actor alone
    // never claims a fresh re-verification.
    adminReverifiedAt: null,
  };
}

/**
 * Enforce Clerk step-up re-verification for admin actions. Succeeds only
 * when the session was re-verified recently (Clerk's default 10-minute
 * window). Throws/redirects otherwise — never returns false.
 */
export async function requireClerkAdminStepUp(): Promise<void> {
  if (!clerkKeysConfigured()) {
    throw new AuthNotConfigured("Clerk keys are not configured — authenticated routes fail closed.");
  }
  const { protect } = auth;
  await protect((has) => has({ reverification: "strict" }));
}

/** Revoke every Clerk session of a user (sign out everywhere). */
export async function revokeClerkSessions(clerkUserId: string): Promise<void> {
  if (!clerkKeysConfigured()) {
    throw new AuthNotConfigured("Clerk keys are not configured.");
  }
  const client = await clerkClient();
  const sessions = await client.sessions.getSessionList({ userId: clerkUserId });
  for (const session of sessions.data) {
    await client.sessions.revokeSession(session.id);
  }
}

/** Require a verified, non-suspended actor (throws ApiError otherwise). */
export function requireVerifiedClerkActor(actor: Actor): Actor {
  if (!actor.userId || !actor.verified) {
    throw new ApiError("UNAUTHORIZED", "A verified account is required");
  }
  if (actor.suspended) {
    throw new ApiError("FORBIDDEN", "This account is suspended");
  }
  return actor;
}
