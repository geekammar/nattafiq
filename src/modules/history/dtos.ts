/**
 * Historical agreement read-model DTOs — B02 final closure, §4.
 *
 * These response DTOs live here (not in src/shared/contracts.ts)
 * because contracts.ts is integrator-owned; this workstream must not
 * commit integrator-owned files. The pattern follows
 * src/modules/fulfillment/dtos.ts (B02 workstream B).
 *
 * What this module is: READ-ONLY views over the immutable agreement
 * records that already exist — offer_versions (immutable by the 0003
 * trigger), confirmation_rounds + confirmations (never deleted, only
 * stamped invalidated_at), fulfillment_orders + fulfillment_items
 * (frozen snapshots at execution). No new table, no new column, no
 * migration: the focused security review's FAIL was "history is
 * unavailable to anyone — missing, not access-controlled", not
 * "history is not stored".
 *
 * Privacy rules baked into the shapes (enforced again in service.ts):
 *  - No payment instructions anywhere in these DTOs — the encrypted
 *    instructions live only behind their own authorized endpoint.
 *  - No private contact, no invitation tokens, no member identities
 *    beyond what the organizer roster already exposes (displayName).
 *  - The executed order's externalReference is owner-only: it is
 *    nulled for every other audience.
 *  - Per-participant records (confirmations, fulfillment items) are
 *    visible to the organizer only; a participant sees ONLY their own
 *    rows, through myConfirmations / their /me/history entry.
 */
import { z } from "zod";
import {
  confirmationDtoSchema,
  confirmationRoundDtoSchema,
  isoDateSchema,
  moneyMinorSchema,
  offerDtoSchema,
  uuidSchema,
} from "@/shared/contracts";
import { fulfillmentItemDtoSchema } from "@/modules/fulfillment/dtos";

/** The executed order, as a frozen snapshot. The authoritative totals
 *  live in the numeric columns (quantityTotal / totalMinor); the JSON
 *  snapshots are the agreed terms as they stood at execution, copied
 *  verbatim from fulfillment_orders.supplier_snapshot /
 *  terms_snapshot (written by executeGroup, never edited after). */
export const orderSupplierSnapshotSchema = z
  .object({
    name: z.string().nullable(),
    publicReferenceUrl: z.string().nullable(),
    supplierAcceptanceSource: z.string().nullable(),
  })
  .strict();

export const orderTermsSnapshotSchema = z
  .object({
    title: z.string(),
    versionNo: z.number().int(),
    unitPriceMinor: moneyMinorSchema.nullable(),
    extraPerUnitMinor: moneyMinorSchema,
    extraPerParticipantMinor: moneyMinorSchema,
    deliveryTerms: z.string().nullable(),
    cancellationTerms: z.string().nullable(),
  })
  .strict();

export const executedOrderSnapshotDtoSchema = z
  .object({
    id: uuidSchema,
    groupId: uuidSchema,
    offerVersionId: uuidSchema,
    roundId: uuidSchema,
    /** Owner-only: the organizer's external order reference. Nulled
     *  for members and public viewers. */
    externalReference: z.string().nullable(),
    quantityTotal: z.number().int(),
    totalMinor: moneyMinorSchema,
    currency: z.literal("EGP"),
    itemCount: z.number().int(),
    supplierSnapshot: orderSupplierSnapshotSchema,
    termsSnapshot: orderTermsSnapshotSchema,
    executedAt: isoDateSchema,
  })
  .strict();

/** One participant's agreement record inside a group history —
 *  organizer-only. displayName is what the owner roster already
 *  exposes; nothing here is new personal data. */
export const historyParticipantDtoSchema = z
  .object({
    participationId: uuidSchema,
    userId: uuidSchema,
    displayName: z.string(),
    state: z.string(),
    quantity: z.number().int(),
    acceptedOfferVersionId: uuidSchema.nullable(),
    /** Every confirmation this participant ever made in this group,
     *  live or invalidated — the full agreement trail, not just the
     *  open round. */
    confirmations: z.array(confirmationDtoSchema),
    /** Their executed-order line, if the group was executed and they
     *  were selected; null otherwise. Carries the delivery / receipt
     *  outcome (state, reportedAt, receivedAt, issueCode). */
    fulfillmentItem: fulfillmentItemDtoSchema.nullable(),
  })
  .strict();

/** Group agreement history. `participants` is present ONLY for the
 *  owner; for members and public viewers it is absent entirely (not
 *  an empty list — absence proves the section was never built).
 *  `participantsTruncated` is true when the owner section was capped
 *  (see HISTORY_PARTICIPANT_LIMIT in service.ts). */
export const groupHistoryDtoSchema = z
  .object({
    groupId: uuidSchema,
    lifecycle: z.string(),
    visibility: z.string(),
    /** All immutable offer versions, oldest first — the accepted
     *  versions are the ones participations point at. */
    offers: z.array(offerDtoSchema),
    /** All confirmation rounds, newest first — including EXECUTED,
     *  EXPIRED and SUPERSEDED ones, not just the open round. */
    rounds: z.array(confirmationRoundDtoSchema),
    /** The executed order snapshot, when the group was executed. */
    order: executedOrderSnapshotDtoSchema.nullable(),
    /** The caller's OWN confirmations across all rounds (empty for
     *  guests and for actors with no participation). Never anyone
     *  else's. */
    myConfirmations: z.array(confirmationDtoSchema),
    participants: z.array(historyParticipantDtoSchema).optional(),
    participantsTruncated: z.boolean(),
  })
  .strict();

/** One entry of a participant's own agreement history: their
 *  participation in one group, with their confirmations, their
 *  executed-order line, and the group-level order snapshot (aggregate
 *  totals — the same aggregate the public group view already shows). */
export const myHistoryEntryDtoSchema = z
  .object({
    groupId: uuidSchema,
    slug: z.string(),
    lifecycle: z.string(),
    title: z.string(),
    participationId: uuidSchema,
    state: z.string(),
    quantity: z.number().int(),
    acceptedOfferVersionId: uuidSchema.nullable(),
    acceptedOfferVersionNo: z.number().int().nullable(),
    myConfirmations: z.array(confirmationDtoSchema),
    fulfillmentItem: fulfillmentItemDtoSchema.nullable(),
    order: executedOrderSnapshotDtoSchema.nullable(),
  })
  .strict();

export const myHistoryDtoSchema = z
  .object({
    entries: z.array(myHistoryEntryDtoSchema),
    page: z.object({ nextCursor: z.string().nullable() }).strict(),
  })
  .strict();

export type ExecutedOrderSnapshotDto = z.infer<typeof executedOrderSnapshotDtoSchema>;
export type HistoryParticipantDto = z.infer<typeof historyParticipantDtoSchema>;
export type GroupHistoryDto = z.infer<typeof groupHistoryDtoSchema>;
export type MyHistoryEntryDto = z.infer<typeof myHistoryEntryDtoSchema>;
export type MyHistoryDto = z.infer<typeof myHistoryDtoSchema>;
