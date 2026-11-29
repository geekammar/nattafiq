/**
 * Idempotency — actor + command + key scope, canonical-body hash.
 *
 * Source: Database Design §7, Technical Design §4/§6.
 *  - An Idempotency-Key header is REQUIRED for every sensitive business
 *    POST/PATCH/PUT. Keys are 8–128 characters, client-chosen.
 *  - The request hash is SHA-256 of a canonical (key-sorted) JSON
 *    serialization of the request body (plus the target resource id,
 *    which the caller folds into `command` or the body — see below).
 *  - A replay re-checks ACL (the handler does that before calling
 *    checkIdempotency) and returns the STORED result — code + resource
 *    id — without repeating effects. The handler rebuilds the response
 *    DTO from the stored resource id, so a replay returns the same
 *    shape as the original success.
 *  - A key reused with a different payload is rejected (409 CONFLICT).
 *  - TTL is 7 days (a PROPOSED DEFAULT — see docs/CONTRADICTIONS.md
 *    C8); permanent business constraints still prevent duplicate
 *    effects after expiry.
 *  - Anonymous callers (abuse reports) use a server-generated
 *    pseudonymous actor id: `anon:<sha256(ip + ":" + groupId)>` — the
 *    hash is the scope only; the IP itself is never stored.
 *
 * Ordering (Database Design §7 pseudocode): lock the group first,
 * authorize the actor, validate, THEN check idempotency — all inside
 * the same transaction, so the check and the effect commit atomically.
 * Commands with no group (e.g. POST /groups) run the check in their
 * own transaction.
 */
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { ApiError } from "@/shared/errors";

export const IDEMPOTENCY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_KEY_MIN_LENGTH = 8;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

export function validateIdempotencyKey(key: string | null): string {
  if (!key || key.length < IDEMPOTENCY_KEY_MIN_LENGTH || key.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new ApiError(
      "VALIDATION",
      "Idempotency-Key header is required (8–128 characters)",
    );
  }
  return key;
}

/** Deterministic JSON: object keys sorted recursively. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const parts = keys.map(
    (k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`,
  );
  return `{${parts.join(",")}}`;
}

/** SHA-256 hex of the canonical request body. */
export function canonicalBodyHash(body: unknown): string {
  return createHash("sha256").update(canonicalJson(body), "utf8").digest("hex");
}

/** Pseudonymous actor scope for anonymous callers. The IP is hashed,
 *  never stored; the scope binds the key to one group. */
export function anonymousActorId(ip: string, groupId: string): string {
  const hash = createHash("sha256")
    .update(`${ip}:${groupId}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `anon:${hash}`;
}

export interface IdempotencyInput {
  actorId: string;
  /** e.g. "groups.join" — the command, not the URL (routes change). */
  command: string;
  key: string;
  requestHash: string;
}

export type IdempotencyCheck =
  | { kind: "new" }
  | {
      kind: "replay";
      resultCode: string;
      resultResourceId: string | null;
    };

/**
 * Look up an existing idempotency record inside the caller's transaction.
 * Throws CONFLICT when the key was used with a different payload.
 */
export async function checkIdempotency(
  client: PoolClient,
  input: IdempotencyInput,
): Promise<IdempotencyCheck> {
  const res = await client.query<{
    request_hash: string;
    result_code: string;
    result_resource_id: string | null;
    expires_at: Date;
  }>(
    `SELECT request_hash, result_code, result_resource_id, expires_at
       FROM idempotency_records
      WHERE actor_id = $1 AND command = $2 AND key = $3`,
    [input.actorId, input.command, input.key],
  );
  const row = res.rows[0];
  if (!row) return { kind: "new" };
  if (row.request_hash !== input.requestHash) {
    throw new ApiError(
      "CONFLICT",
      "Idempotency-Key was already used with a different payload",
    );
  }
  // An expired record is treated as new: the caller re-executes, and the
  // INSERT below upserts the fresh result. Business constraints (unique
  // participation, unique order, state machine) still block duplicates.
  if (row.expires_at.getTime() <= Date.now()) return { kind: "new" };
  return {
    kind: "replay",
    resultCode: row.result_code,
    resultResourceId: row.result_resource_id,
  };
}

/** Store the result of a completed command, in the same transaction. */
export async function recordIdempotency(
  client: PoolClient,
  input: IdempotencyInput & {
    resultCode: string;
    resultResourceId?: string | null;
  },
): Promise<void> {
  const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);
  await client.query(
    `INSERT INTO idempotency_records
       (actor_id, command, key, request_hash, result_code, result_resource_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (actor_id, command, key) DO UPDATE
       SET request_hash = EXCLUDED.request_hash,
           result_code = EXCLUDED.result_code,
           result_resource_id = EXCLUDED.result_resource_id,
           expires_at = EXCLUDED.expires_at`,
    [
      input.actorId,
      input.command,
      input.key,
      input.requestHash,
      input.resultCode,
      input.resultResourceId ?? null,
      expiresAt,
    ],
  );
}
