/**
 * Zod request/response contracts — strict (unknown keys rejected).
 * Source: Technical Design §4/§5, Database Design §6.
 * Money on the wire is a decimal string of integer minor units (EGP).
 * These schemas are the B00 contract layer; the B01/B02 route handlers
 * that use them are NOT IMPLEMENTED yet.
 */
import { z } from "zod";

export const uuidSchema = z.string().uuid();
export const isoDateSchema = z.string().datetime({ offset: true });
/** Non-negative integer minor units, as a decimal string. */
export const moneyMinorSchema = z
  .string()
  .regex(/^\d+$/, "money must be a non-negative integer decimal string")
  .refine(
    (v) => /^\d+$/.test(v) && BigInt(v) <= 10_000_000_000n,
    "money exceeds the per-operation cap",
  );

const plainText = (max: number) =>
  z.string().max(max).refine((v) => !/[<>]/.test(v), "HTML/markup is not allowed");

export const offerPayloadSchema = z
  .object({
    title: plainText(120).refine((v) => v.trim().length >= 1, "title is required"),
    description: plainText(2000).optional(),
    unitLabel: plainText(40),
    pricingKind: z.enum(["FINAL", "ESTIMATE", "UNKNOWN"]),
    currency: z.literal("EGP"),
    unitPriceMinor: moneyMinorSchema.optional(),
    referencePriceMinor: moneyMinorSchema.optional(),
    extraPerUnitMinor: moneyMinorSchema.default("0"),
    extraPerParticipantMinor: moneyMinorSchema.default("0"),
    supplierName: plainText(200).optional(),
    supplierReferenceUrl: z.string().url().optional(),
    supplierAcceptanceSource: plainText(500).optional(),
    supplierAcceptanceAt: isoDateSchema.optional(),
    deliveryTerms: plainText(1000).optional(),
    cancellationTerms: plainText(1000).optional(),
  })
  .strict()
  .refine(
    (o) => o.pricingKind !== "FINAL" || o.unitPriceMinor !== undefined,
    { message: "unitPriceMinor is required for a FINAL offer", path: ["unitPriceMinor"] },
  );

export const createGroupSchema = z
  .object({
    intent: z.enum(["KNOWN_OFFER", "SEEK_OFFER"]),
    visibility: z.enum(["PRIVATE", "PUBLIC_LINK"]),
    paymentPolicy: z.enum(["EXTERNAL_ORGANIZER", "COD", "DEPOSIT_COD", "PROTECTED"]),
    fulfillmentPolicy: z.enum(["ORGANIZER", "SUPPLIER", "MANAGED"]),
    productKind: z.enum(["PHYSICAL", "PERMITTED_DIGITAL", "OTHER"]),
    minUnits: z.number().int().positive().max(10_000),
    maxUnits: z.number().int().positive().max(10_000).optional(),
    collectionDeadline: isoDateSchema,
    offer: offerPayloadSchema,
  })
  .strict()
  .refine((g) => g.maxUnits === undefined || g.maxUnits >= g.minUnits, {
    message: "maxUnits must be >= minUnits",
    path: ["maxUnits"],
  });

export const joinGroupSchema = z
  .object({
    quantity: z.number().int().positive().max(1000),
    offerVersionId: uuidSchema,
    acceptedTerms: z.literal(true),
    waitlistIfFull: z.boolean().optional(),
  })
  .strict();

export const confirmParticipationSchema = z
  .object({
    roundId: uuidSchema,
    offerVersionId: uuidSchema,
    quantity: z.number().int().positive().max(1000),
    acceptedTerms: z.literal(true),
    acknowledgeExternalRisk: z.boolean().optional(),
  })
  .strict();

export const executeGroupSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    roundId: uuidSchema,
    offerVersionId: uuidSchema,
    externalReference: plainText(200).optional(),
  })
  .strict();

export const reportAbuseSchema = z
  .object({
    reasonCode: z.enum([
      "UNALLOWED_PAYMENT_REQUEST",
      "FAKE_OFFER",
      "TERMS_CHANGED",
      "NOT_DELIVERED",
      "PROHIBITED_CONTENT",
      "SPAM",
      "OTHER",
    ]),
    details: plainText(1000).optional(),
  })
  .strict();

export const paymentInstructionsSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    method: z.enum(["BANK_TRANSFER", "WALLET_TRANSFER", "CASH_HANDOVER"]),
    recipient: plainText(200),
    instructions: plainText(1000),
  })
  .strict();

/** Response DTOs (role-scoped; public DTOs never carry secrets or contacts). */
export const publicGroupDtoSchema = z
  .object({
    slug: z.string(),
    title: z.string(),
    description: z.string().optional(),
    pricingKind: z.enum(["FINAL", "ESTIMATE", "UNKNOWN"]),
    unitPriceMinor: moneyMinorSchema.nullable(),
    currency: z.literal("EGP"),
    minUnits: z.number().int(),
    maxUnits: z.number().int().nullable(),
    reservedUnits: z.number().int(),
    lifecycle: z.string(),
    collectionDeadline: isoDateSchema,
    paymentPolicy: z.string(),
    fulfillmentPolicy: z.string(),
    supplierAcceptanceSource: z.string().optional(),
  })
  .strict();

export const joinResponseSchema = z
  .object({
    participationId: uuidSchema,
    state: z.string(),
    quantity: z.number().int(),
    totalMinor: moneyMinorSchema.nullable(),
    currency: z.literal("EGP"),
    paymentRequiredNow: z.literal(false),
  })
  .strict();

export const healthResponseSchema = z
  .object({
    status: z.enum(["ok", "degraded"]),
    buildSha: z.string(),
    db: z.enum(["connected", "not_configured", "unavailable"]),
    time: z.string(),
  })
  .strict();
