/**
 * Identity module — B00: pure actor helpers only.
 * The provider adapter lives in src/infra/auth.
 */
import type { Actor } from "@/infra/auth/adapter";

export function isSuspendedActor(actor: Actor): boolean {
  return actor.suspended;
}

/** Issuer-scoped identity key: the same subject from another issuer is
 *  a different user. Never key identity on email alone. */
export function identityKey(issuer: string, authSubject: string): string {
  return `${issuer}:${authSubject}`;
}
