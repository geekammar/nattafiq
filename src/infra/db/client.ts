/**
 * PostgreSQL client — transaction-capable `pg` Pool, Node runtime only.
 * Never use the edge runtime for transactional writes.
 *
 * Source: Technical Design §6. Pool: max 5 per instance (initial),
 * statement_timeout 5s, lock_timeout 3s. TLS: certificate verification
 * is ON whenever the URL requires it (sslmode=require); verification is
 * never disabled for a non-local database.
 */
import { Pool, type PoolClient } from "pg";

let pool: Pool | null = null;

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

export function getPool(): Pool {
  if (pool) return pool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured");
  }
  const isLocal =
    connectionString.includes("localhost") || connectionString.includes("127.0.0.1");
  pool = new Pool({
    connectionString,
    max: 5,
    statement_timeout: 5000,
    lock_timeout: 3000,
    // TLS with verification for any non-local database. Local dev/test
    // (localhost) does not need TLS.
    ssl: isLocal ? false : { rejectUnauthorized: true },
  });
  pool.on("error", (err) => {
    // Never log connection strings or credentials — only the error message.
    console.error("[db] idle pool error:", err.message);
  });
  return pool;
}

/** Cheap readiness probe used by /api/v1/healthz (2s timeout). */
export async function checkDbReady(timeoutMs = 2000): Promise<boolean> {
  let client: PoolClient | null = null;
  try {
    client = await getPool().connect();
    // pg has no typed per-query timeout, so race the query against a timer.
    const probe = client.query("SELECT 1");
    const timer = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("db probe timed out")), timeoutMs),
    );
    await Promise.race([probe, timer]);
    return true;
  } catch {
    return false;
  } finally {
    client?.release();
  }
}

/** Test/CLI helper — close the pool so a process can exit cleanly. */
export async function closePool(): Promise<void> {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
}
