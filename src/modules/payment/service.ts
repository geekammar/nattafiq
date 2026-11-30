/**
 * Payment service — B02 workstream B (external payments).
 *
 * Owns: private external payment instructions (versioned + encrypted,
 * bound to the accepted offer version), participant payment reports
 * (report → acknowledge → dispute → resolve), and their reads.
 *
 * Hard rules (Security §5, Technical Design §5/§6):
 *  - Public groups are COD only — no upfront transfers to organizers,
 *    no platform-held money, ever. Private external transfer only
 *    where the policy allowlist explicitly permits it.
 *  - Instructions are encrypted (AES-256-GCM, PAYMENT_INSTRUCTIONS_KEY_V1)
 *    and FAIL CLOSED when the key or the feature flag is missing:
 *    isExternalPaymentEnabled() must be true or the mode is disabled —
 *    never plaintext.
 *  - The instructions table has ONE ciphertext column set per row, so
 *    the recipient + instructions are encrypted together as a single
 *    JSON payload under the field name "payment-instructions"; the AAD
 *    binds the ciphertext to one group + one offer version + that field.
 *    The method enum is stored in plaintext (it is not sensitive).
 *  - Instructions are set BEFORE confirmation only, and any change
 *    requires a new offer version: a row already existing for the
 *    current offer version rejects a second PUT.
 *  - A payment report is NOT bank verification, and an acknowledgment
 *    is NEVER supplier/bank verification — both say so in the DTO and
 *    the UI.
 *  - Dispute is participant-only (the manifest; Technical Design §5
 *    says participant-or-organizer — the integrator records the
 *    contradiction; this service follows the manifest).
 *  - external_payment_records carries dispute_reason_code and
 *    resolve_reason (migration 0005) alongside the audit trail
 *    (audit_events.reason_code / safe_after), so dispute and resolution
 *    reasons stay queryable without reading audit.
 *    and product-event safe properties. See the workstream-B report.
 *  - All sensitive mutations run under withGroupLock (group row
 *    SELECT ... FOR UPDATE first), check idempotency in-transaction,
 *    authorize from the session (never the body), and write audit +
 *    product events inside the same transaction. No network calls
 *    inside a transaction.
 *  - Suspension: commercial writes are blocked, but reporting (a
 *    payment report, a dispute) is preserved — see
 *    commercialWritesAllowed() in src/shared/transitions.ts.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { z } from "zod";
import {
  type acknowledgePaymentReportSchema,
  type createPaymentReportSchema,
  type disputePaymentReportSchema,
  type paymentInstructionsSchema,
  type resolvePaymentReportSchema,
} from "@/shared/contracts";
import {
  fulfillmentOrderDtoSchema,
  type FulfillmentOrderDto,
} from "@/modules/fulfillment/dtos";
import {
  paymentInstructionsDtoSchema,
  paymentInstructionsMetaDtoSchema,
  paymentReportDtoSchema,
  type PaymentInstructionsDto,
  type PaymentInstructionsMetaDto,
  type PaymentReportDto,
} from "./dtos";
import { ApiError } from "@/shared/errors";
import { minorToString } from "@/shared/money";
import { canTransitionPaymentReport } from "@/shared/transitions";
import { getPool } from "@/infra/db/client";
import {
  canonicalBodyHash,
  checkIdempotency,
  recordIdempotency,
} from "@/infra/idempotency";
import { pseudonymousActorId, writeAudit, writeProductEvent } from "@/infra/audit";
import { checkRateLimit, RATE_LIMITS } from "@/infra/rate-limit";
import {
  decryptPaymentField,
  encryptPaymentField,
  isExternalPaymentEnabled,
} from "@/infra/crypto/payment-instructions";
import { requireVerifiedActor, type Actor } from "@/infra/auth/adapter";
import { reservationDeepLink } from "@/modules/notifications/index";
import { createNotificationInTx } from "@/modules/notifications/service";
import {
  assertGroupWritable,
  checkRevision,
  expireGroupIfDue,
  fetchGroupRow,
  requireOwner,
  withGroupLockChecked,
  type GroupRow,
} from "@/modules/groups/service";

type SetInstructionsBody = z.infer<typeof paymentInstructionsSchema>;
type CreateReportBody = z.infer<typeof createPaymentReportSchema>;
type AcknowledgeBody = z.infer<typeof acknowledgePaymentReportSchema>;
type DisputeBody = z.infer<typeof disputePaymentReportSchema>;
type ResolveBody = z.infer<typeof resolvePaymentReportSchema>;

export const PAYMENT_INSTRUCTIONS_FIELD = "payment-instructions";

/** Explicit disclosure shown with every decrypted instructions DTO. */
export const EXTERNAL_TRANSFER_DISCLOSURE =
  "تنبيه: هذا تحويل خارجي غير محميّ ولا موثّق من نتفق. نتفق لا تحتفظ بأموالك ولا تتحقق من التحويل لدى البنك أو المورد. لا تحوّل إلا بعد التأكد من المنظم، واحتفظ بإثبات التحويل.";

export const ACKNOWLEDGMENT_NOT_VERIFICATION_NOTE =
  "الإقرار ليس تحققًا من البنك أو المورد — هو فقط تأكيد من المنظم أنه رأى بلاغك، وليس تأكيدًا لاستلام المال.";

const PAYMENT_REPORT_COLUMNS =
  "id, group_id, participation_id, order_id, offer_version_id, amount_minor, kind, state, reported_by, acknowledged_by, reported_at, acknowledged_at, reference_note, dispute_reason_code, resolve_reason";

interface PaymentReportRow {
  id: string;
  group_id: string;
  participation_id: string;
  order_id: string | null;
  offer_version_id: string;
  amount_minor: bigint | string;
  kind: string;
  state: string;
  reported_by: string;
  acknowledged_by: string | null;
  reported_at: Date;
  acknowledged_at: Date | null;
  reference_note: string | null;
  dispute_reason_code: string | null;
  resolve_reason: string | null;
}

interface InstructionsRow {
  id: string;
  group_id: string;
  offer_version_id: string;
  key_version: number;
  nonce: string;
  ciphertext: string;
  tag: string;
  fingerprint: string;
  method: string;
  created_by: string;
  created_at: Date;
}

interface OrderRow {
  id: string;
  group_id: string;
  offer_version_id: string;
  round_id: string;
  executed_by: string;
  external_reference: string | null;
  quantity_total: number;
  total_minor: bigint | string;
  currency: string;
  executed_at: Date;
}

const ORDERED_GROUP_LIFECYCLES = ["ORDERED", "FULFILLING", "COMPLETED", "CLOSED_WITH_ISSUES"];

function paymentReportDto(row: PaymentReportRow): PaymentReportDto {
  return paymentReportDtoSchema.parse({
    id: row.id,
    groupId: row.group_id,
    participationId: row.participation_id,
    orderId: row.order_id,
    offerVersionId: row.offer_version_id,
    amountMinor: minorToString(BigInt(row.amount_minor)),
    kind: row.kind,
    state: row.state,
    reportedBy: row.reported_by,
    acknowledgedBy: row.acknowledged_by,
    reportedAt: row.reported_at.toISOString(),
    acknowledgedAt: row.acknowledged_at?.toISOString() ?? null,
    referenceNote: row.reference_note,
    disputeReasonCode: row.dispute_reason_code,
    resolveReason: row.resolve_reason,
    notVerificationNote: ACKNOWLEDGMENT_NOT_VERIFICATION_NOTE,
  });
}

function instructionsMetaDto(row: InstructionsRow): PaymentInstructionsMetaDto {
  return paymentInstructionsMetaDtoSchema.parse({
    groupId: row.group_id,
    offerVersionId: row.offer_version_id,
    method: row.method,
    keyVersion: row.key_version,
    fingerprint: row.fingerprint,
    createdAt: row.created_at.toISOString(),
  });
}

async function fetchReportRow(
  client: PoolClient,
  reportId: string,
  forUpdate = false,
): Promise<PaymentReportRow | null> {
  const res = await client.query<PaymentReportRow>(
    `SELECT ${PAYMENT_REPORT_COLUMNS} FROM external_payment_records WHERE id = $1${forUpdate ? " FOR UPDATE" : ""}`,
    [reportId],
  );
  return res.rows[0] ?? null;
}

async function reportGroupId(reportId: string): Promise<string> {
  const pool = getPool();
  const res = await pool.query<{ group_id: string }>(
    `SELECT group_id FROM external_payment_records WHERE id = $1`,
    [reportId],
  );
  if (!res.rows[0]) throw new ApiError("NOT_FOUND", "Payment report not found");
  return res.rows[0].group_id;
}

async function participationGroupId(participationId: string): Promise<string> {
  const pool = getPool();
  const res = await pool.query<{ group_id: string }>(
    `SELECT group_id FROM participations WHERE id = $1`,
    [participationId],
  );
  if (!res.rows[0]) throw new ApiError("NOT_FOUND", "Participation not found");
  return res.rows[0].group_id;
}

async function fetchOrderForGroup(
  client: PoolClient,
  groupId: string,
): Promise<OrderRow | null> {
  const res = await client.query<OrderRow>(
    `SELECT id, group_id, offer_version_id, round_id, executed_by, external_reference,
            quantity_total, total_minor, currency, executed_at
       FROM fulfillment_orders WHERE group_id = $1`,
    [groupId],
  );
  return res.rows[0] ?? null;
}

function requirePrivateExternalGroup(group: GroupRow): void {
  if (group.visibility !== "PRIVATE" || group.payment_policy !== "EXTERNAL_ORGANIZER") {
    throw new ApiError(
      "POLICY_DISABLED",
      "External organizer transfers are only available for private groups with that policy",
    );
  }
}

/** Fail closed: the mode is disabled unless the flag is on AND the
 *  encryption key is configured. Never fall back to plaintext. */
function requireExternalPaymentEnabled(): void {
  if (!isExternalPaymentEnabled()) {
    throw new ApiError(
      "POLICY_DISABLED",
      "Private external payment is not enabled on this environment",
    );
  }
}

/* ------------------------------------------- set payment instructions */

export async function setPaymentInstructions(
  actor: Actor,
  groupId: string,
  body: SetInstructionsBody,
  key: string,
): Promise<PaymentInstructionsMetaDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Group not found");
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `groups.paymentInstructions:${groupId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const rowRes = await client.query<InstructionsRow>(
        `SELECT id, group_id, offer_version_id, key_version, nonce, ciphertext, tag,
                fingerprint, method, created_by, created_at
           FROM private_payment_instructions WHERE id = $1`,
        [idem.resultResourceId],
      );
      const row = rowRes.rows[0];
      if (row) return instructionsMetaDto(row);
    }
    checkRevision(group, body.expectedRevision);
    assertGroupWritable(group, locked.now);
    // Before confirmation only: the group must still be collecting.
    if (group.lifecycle !== "COLLECTING") {
      throw new ApiError(
        "INVALID_STATE",
        "Payment instructions can only be set before confirmation",
      );
    }
    requirePrivateExternalGroup(group);
    requireExternalPaymentEnabled();
    const offerVersionId = group.current_offer_version_id;
    if (!offerVersionId) {
      throw new ApiError("INVALID_STATE", "Group has no offer");
    }
    // Any change requires a new offer version: a row already exists
    // for the current offer version, so a second PUT is rejected.
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM private_payment_instructions
        WHERE group_id = $1 AND offer_version_id = $2`,
      [groupId, offerVersionId],
    );
    if (existing.rows.length > 0) {
      throw new ApiError(
        "CONFLICT",
        "Payment instructions already exist for this offer version — publish a new offer version to change them",
      );
    }
    // Encrypt recipient + instructions as ONE payload. The table has a
    // single ciphertext column set per row; the AAD binds the payload
    // to this group + offer version + field.
    const payload = JSON.stringify({ recipient: body.recipient, instructions: body.instructions });
    const encrypted = encryptPaymentField(
      payload,
      groupId,
      offerVersionId,
      PAYMENT_INSTRUCTIONS_FIELD,
    );
    const id = randomUUID();
    await client.query(
      `INSERT INTO private_payment_instructions
         (id, group_id, offer_version_id, key_version, nonce, ciphertext, tag,
          fingerprint, method, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        id,
        groupId,
        offerVersionId,
        encrypted.keyVersion,
        encrypted.nonce,
        encrypted.ciphertext,
        encrypted.tag,
        encrypted.fingerprint,
        body.method,
        actorId,
        locked.now,
      ],
    );
    await client.query(
      `UPDATE groups SET revision = revision + 1, updated_at = $2 WHERE id = $1`,
      [groupId, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "payment_instructions_set",
      entityType: "group",
      entityId: groupId,
      safeAfter: {
        offerVersionId,
        method: body.method,
        keyVersion: encrypted.keyVersion,
        fingerprint: encrypted.fingerprint,
        revision: group.revision + 1,
      },
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "payment_instructions_set",
      dedupeKey: `payment_instructions_set:${groupId}:${offerVersionId}`,
      safeProperties: { method: body.method, keyVersion: encrypted.keyVersion },
    });
    await recordIdempotency(client, {
      actorId,
      command: `groups.paymentInstructions:${groupId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: id,
    });
    const row = (
      await client.query<InstructionsRow>(
        `SELECT id, group_id, offer_version_id, key_version, nonce, ciphertext, tag,
                fingerprint, method, created_by, created_at
           FROM private_payment_instructions WHERE id = $1`,
        [id],
      )
    ).rows[0] as InstructionsRow;
    return instructionsMetaDto(row);
  });
}

/** Organizer view of the instructions state for the current offer:
 *  method + fingerprint only — NEVER the decrypted values. Null when
 *  no instructions exist for the current offer version. */
export async function getPaymentInstructionsMeta(
  actor: Actor,
  groupId: string,
): Promise<PaymentInstructionsMetaDto | null> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupRow(client, groupId);
    if (!group || group.owner_id !== verified.userId) {
      throw new ApiError("NOT_FOUND", "Group not found");
    }
    if (!group.current_offer_version_id) return null;
    const res = await client.query<InstructionsRow>(
      `SELECT id, group_id, offer_version_id, key_version, nonce, ciphertext, tag,
              fingerprint, method, created_by, created_at
         FROM private_payment_instructions
        WHERE group_id = $1 AND offer_version_id = $2
        ORDER BY created_at DESC LIMIT 1`,
      [groupId, group.current_offer_version_id],
    );
    const row = res.rows[0];
    return row ? instructionsMetaDto(row) : null;
  } finally {
    client.release();
  }
}

/* --------------------------------- participant instructions (decrypted) */

export async function getPaymentInstructionsForParticipation(
  actor: Actor,
  participationId: string,
): Promise<PaymentInstructionsDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const client = await pool.connect();
  try {
    const partRes = await client.query<{
      id: string;
      group_id: string;
      user_id: string;
      state: string;
    }>(
      `SELECT id, group_id, user_id, state FROM participations WHERE id = $1`,
      [participationId],
    );
    const part = partRes.rows[0];
    if (!part || part.user_id !== actorId) {
      throw new ApiError("NOT_FOUND", "Participation not found");
    }
    const group = await fetchGroupRow(client, part.group_id);
    if (!group) throw new ApiError("NOT_FOUND", "Participation not found");
    requirePrivateExternalGroup(group);
    // Only ORDERED selected members, after execution.
    if (part.state !== "ORDERED" || !ORDERED_GROUP_LIFECYCLES.includes(group.lifecycle)) {
      throw new ApiError(
        "INVALID_STATE",
        "Payment instructions are available only after the order is recorded",
      );
    }
    const membership = await client.query<{ status: string }>(
      `SELECT status FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
      [group.id, actorId],
    );
    if (membership.rows[0]?.status !== "APPROVED") {
      throw new ApiError("NOT_FOUND", "Participation not found");
    }
    const order = await fetchOrderForGroup(client, group.id);
    if (!order) {
      throw new ApiError("INVALID_STATE", "No order has been recorded for this group");
    }
    const rowRes = await client.query<InstructionsRow>(
      `SELECT id, group_id, offer_version_id, key_version, nonce, ciphertext, tag,
              fingerprint, method, created_by, created_at
         FROM private_payment_instructions
        WHERE group_id = $1 AND offer_version_id = $2
        ORDER BY created_at DESC LIMIT 1`,
      [group.id, order.offer_version_id],
    );
    const row = rowRes.rows[0];
    if (!row) {
      throw new ApiError("NOT_FOUND", "No payment instructions for this order");
    }
    // Fail closed on read too: without the key, no decryption.
    requireExternalPaymentEnabled();
    let plaintext: string;
    try {
      plaintext = decryptPaymentField(
        {
          nonce: row.nonce,
          ciphertext: row.ciphertext,
          tag: row.tag,
          fingerprint: row.fingerprint,
          keyVersion: row.key_version,
        },
        row.group_id,
        row.offer_version_id,
        PAYMENT_INSTRUCTIONS_FIELD,
      );
    } catch {
      throw new ApiError(
        "POLICY_DISABLED",
        "Payment instructions cannot be decrypted on this environment",
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(plaintext) as unknown;
    } catch {
      throw new ApiError("INTERNAL", "Stored payment instructions are unreadable");
    }
    const obj = parsed as { recipient?: unknown; instructions?: unknown };
    if (typeof obj.recipient !== "string" || typeof obj.instructions !== "string") {
      throw new ApiError("INTERNAL", "Stored payment instructions are unreadable");
    }
    return paymentInstructionsDtoSchema.parse({
      groupId: row.group_id,
      offerVersionId: row.offer_version_id,
      method: row.method,
      recipient: obj.recipient,
      instructions: obj.instructions,
      keyVersion: row.key_version,
      fingerprint: row.fingerprint,
      disclosure: EXTERNAL_TRANSFER_DISCLOSURE,
      createdAt: row.created_at.toISOString(),
    });
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------ payment reports */

export async function createPaymentReport(
  actor: Actor,
  participationId: string,
  body: CreateReportBody,
  key: string,
): Promise<PaymentReportDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const rate = await checkRateLimit(RATE_LIMITS.paymentReportPerAccount, actorId);
  if (!rate.allowed || rate.failClosed) {
    throw new ApiError("RATE_LIMITED", "Too many payment reports — try again later");
  }
  const groupId = await participationGroupId(participationId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Participation not found");
    requirePrivateExternalGroup(group);
    const partRes = await client.query<{
      id: string;
      group_id: string;
      user_id: string;
      state: string;
    }>(
      `SELECT id, group_id, user_id, state FROM participations WHERE id = $1 FOR UPDATE`,
      [participationId],
    );
    const part = partRes.rows[0];
    if (!part || part.user_id !== actorId) {
      throw new ApiError("NOT_FOUND", "Participation not found");
    }
    const idem = await checkIdempotency(client, {
      actorId,
      command: `participations.paymentReports:${participationId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchReportRow(client, idem.resultResourceId);
      if (replayed) return paymentReportDto(replayed);
    }
    // Reporting is preserved even while the group is suspended — no
    // assertGroupWritable here (see transitions.ts). The order must
    // exist and the participation must be ORDERED.
    if (part.state !== "ORDERED" || !ORDERED_GROUP_LIFECYCLES.includes(group.lifecycle)) {
      throw new ApiError(
        "INVALID_STATE",
        "Payments can only be reported after the order is recorded",
      );
    }
    const order = await fetchOrderForGroup(client, groupId);
    if (!order) {
      throw new ApiError("INVALID_STATE", "No order has been recorded for this group");
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO external_payment_records
         (id, group_id, participation_id, order_id, offer_version_id, amount_minor,
          kind, state, reported_by, reported_at, reference_note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'REPORTED', $8, $9, $10)`,
      [
        id,
        groupId,
        participationId,
        order.id,
        order.offer_version_id,
        BigInt(body.amountMinor).toString(),
        body.kind,
        actorId,
        locked.now,
        body.referenceNote ?? null,
      ],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "payment_reported",
      entityType: "payment_report",
      entityId: id,
      safeAfter: {
        participationId,
        kind: body.kind,
        amountMinor: body.amountMinor,
        state: "REPORTED",
      },
    });
    await writeProductEvent(client, {
      groupId,
      pseudonymousActor: pseudonymousActorId(actorId),
      eventName: "payment_reported",
      dedupeKey: `payment_reported:${id}`,
      safeProperties: { kind: body.kind },
    });
    await recordIdempotency(client, {
      actorId,
      command: `participations.paymentReports:${participationId}`,
      key,
      requestHash,
      resultCode: "201",
      resultResourceId: id,
    });
    const row = (await fetchReportRow(client, id)) as PaymentReportRow;
    return paymentReportDto(row);
  });
}

export async function acknowledgePaymentReport(
  actor: Actor,
  reportId: string,
  _body: AcknowledgeBody,
  key: string,
): Promise<PaymentReportDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const groupId = await reportGroupId(reportId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash({});
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Payment report not found");
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `paymentReports.acknowledge:${reportId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchReportRow(client, idem.resultResourceId);
      if (replayed) return paymentReportDto(replayed);
    }
    assertGroupWritable(group, locked.now);
    const report = await fetchReportRow(client, reportId, true);
    if (!report) throw new ApiError("NOT_FOUND", "Payment report not found");
    if (!canTransitionPaymentReport(report.state as "REPORTED" | "ACKNOWLEDGED" | "DISPUTED" | "VOIDED", "ACKNOWLEDGED")) {
      throw new ApiError("INVALID_STATE", "Only a reported payment can be acknowledged");
    }
    await client.query(
      `UPDATE external_payment_records
          SET state = 'ACKNOWLEDGED', acknowledged_by = $2, acknowledged_at = $3
        WHERE id = $1`,
      [report.id, actorId, locked.now],
    );
    await writeAudit(client, {
      groupId,
      actorId,
      action: "payment_report_acknowledged",
      entityType: "payment_report",
      entityId: report.id,
      safeBefore: { state: report.state },
      safeAfter: { state: "ACKNOWLEDGED", notVerification: true },
    });
    // Outbox (same transaction): the reporting member gets one
    // PAYMENT_ACKNOWLEDGED notification, keyed per user + report.
    await createNotificationInTx(client, {
      userId: report.reported_by,
      eventType: "PAYMENT_ACKNOWLEDGED",
      entityId: report.id,
      groupId,
      participationId: report.participation_id,
      deepLink: reservationDeepLink(report.participation_id),
    });
    await recordIdempotency(client, {
      actorId,
      command: `paymentReports.acknowledge:${reportId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: report.id,
    });
    const updated = (await fetchReportRow(client, report.id)) as PaymentReportRow;
    return paymentReportDto(updated);
  });
}

/** Participant-only dispute (the manifest). The reporter disputes
 *  their own report; the organizer cannot dispute on their behalf. */
export async function disputePaymentReport(
  actor: Actor,
  reportId: string,
  body: DisputeBody,
  key: string,
): Promise<PaymentReportDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const groupId = await reportGroupId(reportId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client) => {
    const report = await fetchReportRow(client, reportId, true);
    if (!report || report.reported_by !== actorId) {
      throw new ApiError("NOT_FOUND", "Payment report not found");
    }
    const idem = await checkIdempotency(client, {
      actorId,
      command: `paymentReports.dispute:${reportId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchReportRow(client, idem.resultResourceId);
      if (replayed) return paymentReportDto(replayed);
    }
    // Disputing is reporting — preserved even while suspended.
    if (!canTransitionPaymentReport(report.state as "REPORTED" | "ACKNOWLEDGED" | "DISPUTED" | "VOIDED", "DISPUTED")) {
      throw new ApiError("INVALID_STATE", "Only a reported payment can be disputed");
    }
    await client.query(
      `UPDATE external_payment_records SET state = 'DISPUTED', dispute_reason_code = $2 WHERE id = $1`,
      [report.id, body.reasonCode],
    );
    // The reason code is stored on the row (migration 0005) AND in the
    // audit trail, so the dispute stays queryable without reading audit.
    await writeAudit(client, {
      groupId,
      actorId,
      action: "payment_report_disputed",
      entityType: "payment_report",
      entityId: report.id,
      reasonCode: body.reasonCode,
      safeBefore: { state: report.state },
      safeAfter: { state: "DISPUTED", reasonCode: body.reasonCode },
    });
    await recordIdempotency(client, {
      actorId,
      command: `paymentReports.dispute:${reportId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: report.id,
    });
    const updated = (await fetchReportRow(client, report.id)) as PaymentReportRow;
    return paymentReportDto(updated);
  });
}

export async function resolvePaymentReport(
  actor: Actor,
  reportId: string,
  body: ResolveBody,
  key: string,
): Promise<PaymentReportDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const groupId = await reportGroupId(reportId);
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = await fetchGroupRow(client, groupId);
    if (!group) throw new ApiError("NOT_FOUND", "Payment report not found");
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `paymentReports.resolve:${reportId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const replayed = await fetchReportRow(client, idem.resultResourceId);
      if (replayed) return paymentReportDto(replayed);
    }
    assertGroupWritable(group, locked.now);
    const report = await fetchReportRow(client, reportId, true);
    if (!report) throw new ApiError("NOT_FOUND", "Payment report not found");
    if (
      !canTransitionPaymentReport(report.state as "REPORTED" | "ACKNOWLEDGED" | "DISPUTED" | "VOIDED", body.outcome)
    ) {
      throw new ApiError("INVALID_STATE", "Only a disputed payment report can be resolved");
    }
    // No funds movement — resolution only records the outcome.
    if (body.outcome === "ACKNOWLEDGED") {
      await client.query(
        `UPDATE external_payment_records
            SET state = 'ACKNOWLEDGED', acknowledged_by = $2, acknowledged_at = $3, resolve_reason = $4
          WHERE id = $1`,
        [report.id, actorId, locked.now, body.reason],
      );
    } else {
      await client.query(
        `UPDATE external_payment_records SET state = 'VOIDED', resolve_reason = $2 WHERE id = $1`,
        [report.id, body.reason],
      );
    }
    // The free-text reason is stored on the row (migration 0005) AND in
    // the audit trail, so the resolution stays queryable without audit.
    await writeAudit(client, {
      groupId,
      actorId,
      action: "payment_report_resolved",
      entityType: "payment_report",
      entityId: report.id,
      safeBefore: { state: report.state },
      safeAfter: { state: body.outcome, reason: body.reason },
    });
    await recordIdempotency(client, {
      actorId,
      command: `paymentReports.resolve:${reportId}`,
      key,
      requestHash,
      resultCode: "200",
      resultResourceId: report.id,
    });
    const updated = (await fetchReportRow(client, report.id)) as PaymentReportRow;
    return paymentReportDto(updated);
  });
}

/* ------------------------------------------------------------- lists */

export async function listPaymentReportsForGroup(
  actor: Actor,
  groupId: string,
): Promise<PaymentReportDto[]> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupRow(client, groupId);
    if (!group || group.owner_id !== verified.userId) {
      throw new ApiError("NOT_FOUND", "Group not found");
    }
    const res = await client.query<PaymentReportRow>(
      `SELECT ${PAYMENT_REPORT_COLUMNS} FROM external_payment_records
        WHERE group_id = $1 ORDER BY reported_at ASC, id ASC`,
      [groupId],
    );
    return res.rows.map(paymentReportDto);
  } finally {
    client.release();
  }
}

export async function listPaymentReportsForParticipation(
  actor: Actor,
  participationId: string,
): Promise<PaymentReportDto[]> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  const pool = getPool();
  const client = await pool.connect();
  try {
    const part = await client.query<{ user_id: string }>(
      `SELECT user_id FROM participations WHERE id = $1`,
      [participationId],
    );
    if (!part.rows[0] || part.rows[0].user_id !== actorId) {
      throw new ApiError("NOT_FOUND", "Participation not found");
    }
    const res = await client.query<PaymentReportRow>(
      `SELECT ${PAYMENT_REPORT_COLUMNS} FROM external_payment_records
        WHERE participation_id = $1 ORDER BY reported_at ASC, id ASC`,
      [participationId],
    );
    return res.rows.map(paymentReportDto);
  } finally {
    client.release();
  }
}

/** Fulfillment order DTO for the organizer dashboard (start-fulfillment
 *  needs the order id + the group's current lifecycle). Null when no
 *  order has been recorded yet. */
export async function getFulfillmentOrderForGroup(
  actor: Actor,
  groupId: string,
): Promise<FulfillmentOrderDto | null> {
  const verified = requireVerifiedActor(actor);
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupRow(client, groupId);
    if (!group || group.owner_id !== verified.userId) {
      throw new ApiError("NOT_FOUND", "Group not found");
    }
    const order = await fetchOrderForGroup(client, groupId);
    if (!order) return null;
    return fulfillmentOrderDtoSchema.parse({
      id: order.id,
      groupId: order.group_id,
      offerVersionId: order.offer_version_id,
      roundId: order.round_id,
      executedBy: order.executed_by,
      externalReference: order.external_reference,
      quantityTotal: order.quantity_total,
      totalMinor: minorToString(BigInt(order.total_minor)),
      currency: "EGP",
      executedAt: order.executed_at.toISOString(),
    });
  } finally {
    client.release();
  }
}
