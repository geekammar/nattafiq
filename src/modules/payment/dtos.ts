/**
 * Payment DTO schemas — B02 workstream B.
 *
 * These response DTOs live here (not in src/shared/contracts.ts)
 * because contracts.ts is integrator-owned: the integrator's version
 * does not define these DTOs, and workstream B must not commit
 * integrator-owned files. The coordinator merges the integrator
 * branch first; these DTOs travel with this workstream's own modules.
 */
import { z } from "zod";
import { isoDateSchema, moneyMinorSchema, uuidSchema } from "@/shared/contracts";

/** Decrypted payment instructions, participant view only. Carries the
 *  explicit disclosure: an external transfer is NOT protected or
 *  verified by Nattafiq. */
export const paymentInstructionsDtoSchema = z
  .object({
    groupId: uuidSchema,
    offerVersionId: uuidSchema,
    method: z.enum(["BANK_TRANSFER", "WALLET_TRANSFER", "CASH_HANDOVER"]),
    recipient: z.string(),
    instructions: z.string(),
    keyVersion: z.number().int(),
    fingerprint: z.string(),
    disclosure: z.string(),
    createdAt: isoDateSchema,
  })
  .strict();

/** Organizer view of the instructions state: method + fingerprint
 *  only — NEVER the decrypted recipient/instructions. */
export const paymentInstructionsMetaDtoSchema = z
  .object({
    groupId: uuidSchema,
    offerVersionId: uuidSchema,
    method: z.enum(["BANK_TRANSFER", "WALLET_TRANSFER", "CASH_HANDOVER"]),
    keyVersion: z.number().int(),
    fingerprint: z.string(),
    createdAt: isoDateSchema,
  })
  .strict();

export const paymentReportDtoSchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    participationId: uuidSchema,
    orderId: uuidSchema.nullable(),
    offerVersionId: uuidSchema,
    amountMinor: moneyMinorSchema,
    kind: z.enum(["PAYMENT_REPORTED", "REFUND_REPORTED"]),
    state: z.enum(["REPORTED", "ACKNOWLEDGED", "DISPUTED", "VOIDED"]),
    reportedBy: uuidSchema,
    acknowledgedBy: uuidSchema.nullable(),
    reportedAt: isoDateSchema,
    acknowledgedAt: isoDateSchema.nullable(),
    referenceNote: z.string().nullable(),
    disputeReasonCode: z.string().nullable(),
    resolveReason: z.string().nullable(),
    /** "Acknowledgment is not supplier/bank verification." */
    notVerificationNote: z.string(),
  })
  .strict();

export type PaymentInstructionsDto = z.infer<typeof paymentInstructionsDtoSchema>;
export type PaymentInstructionsMetaDto = z.infer<typeof paymentInstructionsMetaDtoSchema>;
export type PaymentReportDto = z.infer<typeof paymentReportDtoSchema>;
