/**
 * B02 workstream A — unit tests: pure confirmation/execution helpers,
 * the corrected CONFIRMING expiry derivation, and the new Zod schemas.
 * No database, no network.
 */
import { describe, expect, it } from "vitest";
import { isConfirmationCurrent, isRoundOpen } from "@/modules/commitment";
import { deriveGroupCompletion } from "@/modules/fulfillment";
import { effectiveLifecycle } from "@/shared/transitions";
import { computeTotal } from "@/shared/money";
import {
  confirmationDtoSchema,
  confirmationRoundDtoSchema,
  confirmParticipationSchema,
  executeGroupSchema,
  executionOrderDtoSchema,
  openConfirmationRoundSchema,
  reopenGroupSchema,
} from "@/shared/contracts";

const now = new Date("2026-11-30T10:00:00.000Z");
const future = new Date("2026-12-02T10:00:00.000Z");
const past = new Date("2026-11-29T10:00:00.000Z");

describe("isRoundOpen", () => {
  it("open only while status is OPEN and the deadline is in the future", () => {
    expect(isRoundOpen("OPEN", future, now)).toBe(true);
    expect(isRoundOpen("OPEN", past, now)).toBe(false);
    expect(isRoundOpen("OPEN", now, now)).toBe(false);
    for (const status of ["SUPERSEDED", "EXPIRED", "EXECUTED", "CANCELLED"]) {
      expect(isRoundOpen(status, future, now)).toBe(false);
    }
  });
});

describe("isConfirmationCurrent", () => {
  const confirmation = {
    roundId: "r1",
    offerVersionId: "o1",
    quantity: 2,
    invalidatedAt: null,
  };
  const expected = { roundId: "r1", offerVersionId: "o1", quantity: 2 };
  it("current only for the exact snapshot, not invalidated", () => {
    expect(isConfirmationCurrent(confirmation, expected)).toBe(true);
    expect(isConfirmationCurrent({ ...confirmation, roundId: "r2" }, expected)).toBe(false);
    expect(isConfirmationCurrent({ ...confirmation, offerVersionId: "o2" }, expected)).toBe(false);
    expect(isConfirmationCurrent({ ...confirmation, quantity: 3 }, expected)).toBe(false);
    expect(
      isConfirmationCurrent({ ...confirmation, invalidatedAt: new Date() }, expected),
    ).toBe(false);
  });
});

describe("effectiveLifecycle — CONFIRMING (B02 correction)", () => {
  const collection = new Date("2026-12-07T10:00:00.000Z");
  const roundDeadline = new Date("2026-12-02T10:00:00.000Z");
  it("a passed round deadline returns the group to COLLECTING, not EXPIRED", () => {
    const at = new Date("2026-12-03T10:00:00.000Z");
    expect(effectiveLifecycle("CONFIRMING", collection, roundDeadline, at)).toBe("COLLECTING");
  });
  it("a passed collection deadline still expires a CONFIRMING group once the round is over too", () => {
    const at = new Date("2026-12-08T10:00:00.000Z");
    expect(effectiveLifecycle("CONFIRMING", collection, roundDeadline, at)).toBe("EXPIRED");
  });
  it("a still-open round past the collection deadline keeps the group CONFIRMING", () => {
    // Later round deadline (only reachable via a draft-set deadline —
    // openConfirmationRound bounds the round by the collection
    // deadline): the later of the two deadlines is operative.
    const lateRound = new Date("2026-12-10T10:00:00.000Z");
    const at = new Date("2026-12-08T10:00:00.000Z");
    expect(effectiveLifecycle("CONFIRMING", collection, lateRound, at)).toBe("CONFIRMING");
  });
  it("an open round keeps CONFIRMING; COLLECTING expiry is unchanged", () => {
    expect(effectiveLifecycle("CONFIRMING", collection, roundDeadline, now)).toBe("CONFIRMING");
    expect(
      effectiveLifecycle("COLLECTING", past, null, now),
    ).toBe("EXPIRED");
    expect(effectiveLifecycle("COLLECTING", collection, null, now)).toBe("COLLECTING");
  });
});

describe("deriveGroupCompletion", () => {
  it("all RECEIVED -> COMPLETED; any FAILED with all terminal -> CLOSED_WITH_ISSUES", () => {
    expect(deriveGroupCompletion(["RECEIVED", "RECEIVED"])).toBe("COMPLETED");
    expect(deriveGroupCompletion(["RECEIVED", "FAILED"])).toBe("CLOSED_WITH_ISSUES");
    expect(deriveGroupCompletion(["RECEIVED", "PENDING"])).toBe(null);
    expect(deriveGroupCompletion([])).toBe(null);
  });
});

describe("confirmation totals (server-side, bigint minor units)", () => {
  it("total = qty * (unit + extraPerUnit) + extraPerParticipant", () => {
    expect(
      computeTotal(2, { unitPriceMinor: 15000n, extraPerUnitMinor: 0n, extraPerParticipantMinor: 0n }),
    ).toBe(30000n);
    expect(
      computeTotal(3, { unitPriceMinor: 10000n, extraPerUnitMinor: 500n, extraPerParticipantMinor: 1000n }),
    ).toBe(32500n);
    expect(
      computeTotal(1, { unitPriceMinor: null, extraPerUnitMinor: 0n, extraPerParticipantMinor: 0n }),
    ).toBe(null);
  });
});

describe("B02 schemas", () => {
  const roundId = "11111111-1111-4111-8111-111111111111";
  const offerId = "22222222-2222-4222-8222-222222222222";

  it("openConfirmationRoundSchema accepts a valid body, rejects unknown keys and bad ids", () => {
    expect(
      openConfirmationRoundSchema.safeParse({
        expectedRevision: 2,
        offerVersionId: offerId,
        deadline: "2026-12-02T10:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      openConfirmationRoundSchema.safeParse({
        expectedRevision: -1,
        offerVersionId: offerId,
        deadline: "2026-12-02T10:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      openConfirmationRoundSchema.safeParse({
        expectedRevision: 0,
        offerVersionId: "not-a-uuid",
        deadline: "2026-12-02T10:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      openConfirmationRoundSchema.safeParse({
        expectedRevision: 0,
        offerVersionId: offerId,
        deadline: "2026-12-02T10:00:00.000Z",
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("reopenGroupSchema: collectionDeadline is optional; revision is required", () => {
    expect(reopenGroupSchema.safeParse({ expectedRevision: 3 }).success).toBe(true);
    expect(
      reopenGroupSchema.safeParse({
        expectedRevision: 3,
        collectionDeadline: "2026-12-10T10:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(reopenGroupSchema.safeParse({}).success).toBe(false);
  });

  it("confirmParticipationSchema requires literal acceptedTerms=true and quantity 1..1000", () => {
    const base = { roundId, offerVersionId: offerId, quantity: 2, acceptedTerms: true as const };
    expect(confirmParticipationSchema.safeParse(base).success).toBe(true);
    expect(
      confirmParticipationSchema.safeParse({ ...base, acceptedTerms: false }).success,
    ).toBe(false);
    expect(confirmParticipationSchema.safeParse({ ...base, quantity: 0 }).success).toBe(false);
    expect(confirmParticipationSchema.safeParse({ ...base, quantity: 1001 }).success).toBe(false);
    expect(
      confirmParticipationSchema.safeParse({ ...base, acknowledgeExternalRisk: true }).success,
    ).toBe(true);
  });

  it("executeGroupSchema requires round + offer ids and a non-negative revision", () => {
    expect(
      executeGroupSchema.safeParse({ expectedRevision: 4, roundId, offerVersionId: offerId }).success,
    ).toBe(true);
    expect(
      executeGroupSchema.safeParse({
        expectedRevision: 4,
        roundId,
        offerVersionId: offerId,
        externalReference: "SUP-123",
      }).success,
    ).toBe(true);
    expect(executeGroupSchema.safeParse({ expectedRevision: 4, roundId }).success).toBe(false);
  });

  it("DTO schemas parse valid rows and reject bad money", () => {
    const round = {
      id: roundId,
      groupId: "33333333-3333-4333-8333-333333333333",
      offerVersionId: offerId,
      status: "OPEN",
      deadline: "2026-12-02T10:00:00.000Z",
      closedAt: null,
      createdAt: "2026-11-30T10:00:00.000Z",
    };
    expect(confirmationRoundDtoSchema.safeParse(round).success).toBe(true);
    expect(confirmationRoundDtoSchema.safeParse({ ...round, status: "DONE" }).success).toBe(false);
    const confirmation = {
      id: "44444444-4444-4444-8444-444444444444",
      participationId: "55555555-5555-4555-8555-555555555555",
      groupId: round.groupId,
      roundId,
      offerVersionId: offerId,
      quantity: 2,
      totalMinor: "30000",
      currency: "EGP",
      state: "CONFIRMED",
      confirmedAt: "2026-11-30T10:00:00.000Z",
    };
    expect(confirmationDtoSchema.safeParse(confirmation).success).toBe(true);
    expect(
      confirmationDtoSchema.safeParse({ ...confirmation, totalMinor: "30.5" }).success,
    ).toBe(false);
    const order = {
      id: "66666666-6666-4666-8666-666666666666",
      groupId: round.groupId,
      offerVersionId: offerId,
      roundId,
      externalReference: null,
      quantityTotal: 4,
      totalMinor: "60000",
      currency: "EGP",
      itemCount: 2,
      executedAt: "2026-11-30T11:00:00.000Z",
    };
    expect(executionOrderDtoSchema.safeParse(order).success).toBe(true);
  });
});
