/**
 * Audit + product events — written inside the same transaction as the
 * business effect, never after the fact.
 *
 * Source: Domain Architecture §11, Database Design §2, Technical
 * Design §12.
 *  - audit_events is append-only at the application level. safe_before /
 *    safe_after carry SMALL, safe state excerpts only — never secrets,
 *    tokens, or unnecessary PII.
 *  - product_events carry NO PII or tokens. The actor is pseudonymous:
 *    sha256 of the internal user id (not reversible from the event
 *    alone). share_clicked is intent, not proof of delivery.
 *  - product events are deduplicated by dedupe_key (unique) — a replayed
 *    command must not emit the event twice.
 */
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

export interface AuditInput {
  groupId: string | null;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  safeBefore?: Record<string, unknown> | null;
  safeAfter?: Record<string, unknown> | null;
  reasonCode?: string | null;
  correlationId?: string | null;
}

export async function writeAudit(
  client: PoolClient,
  input: AuditInput,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events
       (group_id, actor_id, action, entity_type, entity_id,
        safe_before, safe_after, reason_code, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      input.groupId,
      input.actorId,
      input.action,
      input.entityType,
      input.entityId,
      input.safeBefore ? JSON.stringify(input.safeBefore) : null,
      input.safeAfter ? JSON.stringify(input.safeAfter) : null,
      input.reasonCode ?? null,
      input.correlationId ?? null,
    ],
  );
}

/** Pseudonymous actor for product events — sha256 of the internal id. */
export function pseudonymousActorId(internalUserId: string): string {
  return createHash("sha256").update(internalUserId, "utf8").digest("hex");
}

export interface ProductEventInput {
  groupId: string | null;
  pseudonymousActor: string | null;
  eventName: string;
  /** Stable dedupe key (e.g. `group_created:<groupId>`). Null = no dedupe. */
  dedupeKey: string | null;
  safeProperties?: Record<string, unknown>;
}

/** Insert a product event; a duplicate dedupe_key is silently ignored. */
export async function writeProductEvent(
  client: PoolClient,
  input: ProductEventInput,
): Promise<void> {
  await client.query(
    `INSERT INTO product_events
       (group_id, pseudonymous_actor, event_name, dedupe_key, safe_properties)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [
      input.groupId,
      input.pseudonymousActor,
      input.eventName,
      input.dedupeKey,
      JSON.stringify(input.safeProperties ?? {}),
    ],
  );
}
