/**
 * Persistent rate limiting — PostgreSQL buckets, never memory-only.
 * Source: Security §8. Limits are PROPOSED DEFAULTS (see
 * docs/CONTRADICTIONS.md C8) and live here so they can be changed by a
 * single reviewed decision.
 *
 * Behaviour: check-and-increment inside one transaction. If the DB
 * limiter fails, sensitive writes FAIL CLOSED (allowed=false with
 * failClosed=true) — a broken limiter must not become an open door.
 */
import type { PoolClient } from "pg";
import { getPool } from "./db/client";

export interface RateLimitRule {
  /** e.g. "groups:create" — part of the bucket key. */
  name: string;
  limit: number;
  windowMs: number;
}

export const RATE_LIMITS = {
  groupCreatePerAccount: { name: "groups:create:account", limit: 5, windowMs: 24 * 60 * 60 * 1000 },
  joinPerAccount: { name: "join:account", limit: 15, windowMs: 10 * 60 * 1000 },
  joinPerIp: { name: "join:ip", limit: 60, windowMs: 10 * 60 * 1000 },
  reportPerAccount: { name: "report:account", limit: 5, windowMs: 60 * 60 * 1000 },
  reportPerIp: { name: "report:ip", limit: 20, windowMs: 60 * 60 * 1000 },
  inviteAttemptPerAccount: { name: "invite:account", limit: 10, windowMs: 10 * 60 * 1000 },
  // --- B02 rules (integrator, 2026-11-30; workstream A adds roundOpen/reopen).
  // Budgets are deliberately generous per account: a participant confirms /
  // reports / receives at most once per round, order, or item, so a tight
  // budget would only punish retries and e2e journeys, not abuse. The binding
  // e2e constraint stays group creation (5/24h per organizer) — the B02 e2e
  // job (e2e-c) must spread groups across fixture organizers the same way
  // e2e-a/e2e-b do. All rules are per-account; no per-IP rule is added for
  // these because every localhost e2e request shares one IP and a per-IP
  // budget would cap the whole suite.
  confirmPerAccount: { name: "confirm:account", limit: 30, windowMs: 10 * 60 * 1000 },
  roundOpenPerAccount: { name: "confirmation-round:account", limit: 10, windowMs: 60 * 60 * 1000 },
  reopenPerAccount: { name: "reopen:account", limit: 10, windowMs: 60 * 60 * 1000 },
  executePerAccount: { name: "execute:account", limit: 10, windowMs: 10 * 60 * 1000 },
  paymentReportPerAccount: { name: "payment-report:account", limit: 20, windowMs: 10 * 60 * 1000 },
  paymentActionPerAccount: { name: "payment-action:account", limit: 30, windowMs: 10 * 60 * 1000 },
  fulfillmentActionPerAccount: { name: "fulfillment-action:account", limit: 30, windowMs: 10 * 60 * 1000 },
  notificationReadPerAccount: { name: "notification-read:account", limit: 60, windowMs: 10 * 60 * 1000 },
  pushSubscriptionPerAccount: { name: "push-subscription:account", limit: 10, windowMs: 10 * 60 * 1000 },
} as const satisfies Record<string, RateLimitRule>;

export interface RateLimitResult {
  allowed: boolean;
  /** Milliseconds until the window resets (for Retry-After). */
  retryAfterMs: number;
  /** True when the limiter itself failed and the caller must fail closed. */
  failClosed: boolean;
}

/**
 * Atomically check-and-increment one bucket. `scope` is the account id
 * or IP (already trusted-proxy-resolved by the caller). Uses its own
 * transaction; callers that already hold a transaction should pass their
 * client and let the outer transaction own the commit.
 */
export async function checkRateLimit(
  rule: RateLimitRule,
  scope: string,
  client?: PoolClient,
): Promise<RateLimitResult> {
  const key = `${rule.name}:${scope}`;
  const run = async (c: PoolClient): Promise<RateLimitResult> => {
    const now = new Date();
    const windowStart = new Date(now.getTime() - rule.windowMs);
    const res = await c.query<{ count: number; window_start: Date }>(
      `INSERT INTO rate_limit_buckets (key, window_start, count, updated_at)
       VALUES ($1, $2, 1, $2)
       ON CONFLICT (key) DO UPDATE
         SET count = CASE WHEN rate_limit_buckets.window_start < $3
                          THEN 1 ELSE rate_limit_buckets.count + 1 END,
             window_start = CASE WHEN rate_limit_buckets.window_start < $3
                                 THEN $2 ELSE rate_limit_buckets.window_start END,
             updated_at = $2
       RETURNING count, window_start`,
      [key, now, windowStart],
    );
    const row = res.rows[0];
    const allowed = row.count <= rule.limit;
    const retryAfterMs = Math.max(
      0,
      row.window_start.getTime() + rule.windowMs - now.getTime(),
    );
    return { allowed, retryAfterMs, failClosed: false };
  };

  if (client) {
    try {
      return await run(client);
    } catch {
      return { allowed: false, retryAfterMs: 0, failClosed: true };
    }
  }

  const pool = getPool();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await run(c);
    await c.query("COMMIT");
    return result;
  } catch {
    await c.query("ROLLBACK").catch(() => undefined);
    return { allowed: false, retryAfterMs: 0, failClosed: true };
  } finally {
    c.release();
  }
}
