/**
 * Transaction helpers — group-first locking, DB time after the lock.
 *
 * Source: Database Design §7, Technical Design §6, Domain Architecture §7.
 * Rules:
 *  - Every sensitive write locks the group row FIRST (SELECT ... FOR UPDATE),
 *    then reads dependent rows in fixed order: group -> participation (by id)
 *    -> round -> records.
 *  - After the lock, time comes from clock_timestamp() (not now(), which is
 *    frozen at transaction start) — a deadline that passes while waiting
 *    for the lock must still reject.
 *  - No network calls inside a transaction.
 *  - Serialization / deadlock errors (40001 / 40P01) are retried at most
 *    3 times, with a small backoff.
 */
import type { PoolClient } from "pg";
import { getPool } from "./client";

export interface LockedGroup {
  id: string;
  /** DB time read AFTER the lock was acquired. */
  now: Date;
  lifecycle: string;
  moderation: string;
  revision: number;
}

const RETRYABLE_CODES = new Set(["40001", "40P01"]);
const MAX_ATTEMPTS = 3;

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const pool = getPool();
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const code = (err as { code?: string }).code;
      if (code && RETRYABLE_CODES.has(code) && attempt < MAX_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
  // Unreachable: the loop either returns or throws.
  throw new Error("withTransaction exhausted retries without a result");
}

/**
 * Lock a group row first, then read DB time. The returned `now` is the
 * time to use for every deadline check in this transaction.
 */
export async function lockGroup(
  client: PoolClient,
  groupId: string,
): Promise<LockedGroup> {
  const groupRes = await client.query<{ id: string; lifecycle: string; moderation: string; revision: number }>(
    `SELECT id, lifecycle, moderation, revision FROM groups WHERE id = $1 FOR UPDATE`,
    [groupId],
  );
  if (groupRes.rowCount === 0) {
    throw Object.assign(new Error("group not found"), { code: "NOT_FOUND" });
  }
  const timeRes = await client.query<{ now: Date }>(`SELECT clock_timestamp() AS now`);
  const row = groupRes.rows[0];
  return { id: row.id, lifecycle: row.lifecycle, moderation: row.moderation, revision: row.revision, now: timeRes.rows[0].now };
}

/** Run `fn` inside a transaction with the group locked first. */
export async function withGroupLock<T>(
  groupId: string,
  fn: (client: PoolClient, group: LockedGroup) => Promise<T>,
): Promise<T> {
  return withTransaction(async (client) => {
    const group = await lockGroup(client, groupId);
    return fn(client, group);
  });
}
