/**
 * Fulfillment DTO schemas — B02 workstream B.
 *
 * These response DTOs live here (not in src/shared/contracts.ts)
 * because contracts.ts is integrator-owned: the integrator's version
 * does not define these DTOs, and workstream B must not commit
 * integrator-owned files. The coordinator merges the integrator
 * branch first; these DTOs travel with this workstream's own modules.
 */
import { z } from "zod";
import { isoDateSchema, moneyMinorSchema, uuidSchema } from "@/shared/contracts";

export const fulfillmentItemDtoSchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    orderId: uuidSchema,
    participationId: uuidSchema,
    quantity: z.number().int(),
    totalMinor: moneyMinorSchema,
    state: z.enum(["PENDING", "REPORTED_DELIVERED", "RECEIVED", "ISSUE_OPEN", "FAILED"]),
    reportedAt: isoDateSchema.nullable(),
    receivedAt: isoDateSchema.nullable(),
    issueCode: z.string().nullable(),
    issueDetails: z.string().nullable(),
    resolvedAt: isoDateSchema.nullable(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  })
  .strict();

export const fulfillmentOrderDtoSchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    offerVersionId: uuidSchema,
    roundId: uuidSchema,
    executedBy: uuidSchema,
    externalReference: z.string().nullable(),
    quantityTotal: z.number().int(),
    totalMinor: moneyMinorSchema,
    currency: z.literal("EGP"),
    executedAt: isoDateSchema,
  })
  .strict();

export type FulfillmentItemDto = z.infer<typeof fulfillmentItemDtoSchema>;
export type FulfillmentOrderDto = z.infer<typeof fulfillmentOrderDtoSchema>;
