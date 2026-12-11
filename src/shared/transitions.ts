/**
 * Explicit state-transition tables — pure functions, no I/O.
 * Source: Database Design §4, Domain Architecture §5/§6.
 * Terminal states never reopen. Suspension is an independent moderation
 * axis and does not itself change the lifecycle.
 */

export type GroupLifecycle =
  | "DRAFT"
  | "COLLECTING"
  | "CONFIRMING"
  | "ORDERED"
  | "FULFILLING"
  | "COMPLETED"
  | "CLOSED_WITH_ISSUES"
  | "CANCELLED"
  | "EXPIRED";

export type ParticipationState =
  | "PENDING_APPROVAL"
  | "INTERESTED"
  | "RESERVED"
  | "WAITLISTED"
  | "CONFIRMED"
  | "WITHDRAWN"
  | "REJECTED"
  | "EXPIRED"
  | "ORDERED"
  | "NOT_SELECTED"
  | "CANCELLED";

export type RoundStatus = "OPEN" | "SUPERSEDED" | "EXPIRED" | "EXECUTED" | "CANCELLED";
export type FulfillmentItemState =
  | "PENDING"
  | "REPORTED_DELIVERED"
  | "RECEIVED"
  | "ISSUE_OPEN"
  | "FAILED";
export type PaymentReportState = "REPORTED" | "ACKNOWLEDGED" | "DISPUTED" | "VOIDED";
export type ModerationState = "ACTIVE" | "SUSPENDED";

const GROUP_TRANSITIONS: Readonly<Record<GroupLifecycle, readonly GroupLifecycle[]>> = {
  DRAFT: ["COLLECTING", "CANCELLED"],
  COLLECTING: ["CONFIRMING", "CANCELLED", "EXPIRED"],
  CONFIRMING: ["COLLECTING", "ORDERED", "CANCELLED", "EXPIRED"],
  ORDERED: ["FULFILLING", "CLOSED_WITH_ISSUES"],
  FULFILLING: ["COMPLETED", "CLOSED_WITH_ISSUES"],
  COMPLETED: [],
  CLOSED_WITH_ISSUES: [],
  CANCELLED: [],
  EXPIRED: [],
};

const PARTICIPATION_TRANSITIONS: Readonly<Record<ParticipationState, readonly ParticipationState[]>> = {
  PENDING_APPROVAL: ["INTERESTED", "RESERVED", "WAITLISTED", "REJECTED"],
  INTERESTED: ["RESERVED", "WAITLISTED", "WITHDRAWN", "EXPIRED", "CANCELLED"],
  RESERVED: ["CONFIRMED", "INTERESTED", "WAITLISTED", "WITHDRAWN", "EXPIRED", "ORDERED", "NOT_SELECTED", "CANCELLED"],
  WAITLISTED: ["RESERVED", "WITHDRAWN", "EXPIRED", "CANCELLED"],
  CONFIRMED: ["RESERVED", "ORDERED", "NOT_SELECTED", "WITHDRAWN", "EXPIRED", "CANCELLED"],
  WITHDRAWN: ["INTERESTED", "RESERVED", "WAITLISTED"],
  REJECTED: [],
  EXPIRED: [],
  ORDERED: [],
  NOT_SELECTED: [],
  CANCELLED: [],
};

const ROUND_TRANSITIONS: Readonly<Record<RoundStatus, readonly RoundStatus[]>> = {
  OPEN: ["SUPERSEDED", "EXPIRED", "EXECUTED", "CANCELLED"],
  SUPERSEDED: [],
  EXPIRED: [],
  EXECUTED: [],
  CANCELLED: [],
};

const ITEM_TRANSITIONS: Readonly<Record<FulfillmentItemState, readonly FulfillmentItemState[]>> = {
  PENDING: ["REPORTED_DELIVERED", "RECEIVED", "ISSUE_OPEN"],
  REPORTED_DELIVERED: ["RECEIVED", "ISSUE_OPEN"],
  RECEIVED: [],
  ISSUE_OPEN: ["RECEIVED", "FAILED"],
  FAILED: [],
};

const PAYMENT_REPORT_TRANSITIONS: Readonly<Record<PaymentReportState, readonly PaymentReportState[]>> = {
  REPORTED: ["ACKNOWLEDGED", "DISPUTED"],
  ACKNOWLEDGED: [],
  DISPUTED: ["ACKNOWLEDGED", "VOIDED"],
  VOIDED: [],
};

export function canTransitionGroup(from: GroupLifecycle, to: GroupLifecycle): boolean {
  return GROUP_TRANSITIONS[from].includes(to);
}

export function canTransitionParticipation(from: ParticipationState, to: ParticipationState): boolean {
  return PARTICIPATION_TRANSITIONS[from].includes(to);
}

export function canTransitionRound(from: RoundStatus, to: RoundStatus): boolean {
  return ROUND_TRANSITIONS[from].includes(to);
}

export function canTransitionItem(from: FulfillmentItemState, to: FulfillmentItemState): boolean {
  return ITEM_TRANSITIONS[from].includes(to);
}

export function canTransitionPaymentReport(from: PaymentReportState, to: PaymentReportState): boolean {
  return PAYMENT_REPORT_TRANSITIONS[from].includes(to);
}

export function isGroupTerminal(state: GroupLifecycle): boolean {
  return ["COMPLETED", "CLOSED_WITH_ISSUES", "CANCELLED", "EXPIRED"].includes(state);
}

/**
 * Lazy expiry, derived for reads (Database Design §7): a COLLECTING
 * group past its collection deadline — or a CONFIRMING group past its
 * confirmation deadline (falling back to the collection deadline) —
 * reads as EXPIRED. Reads NEVER persist this (no writes in GET);
 * commands persist it in a separate committed transaction before
 * rejecting (see expireGroupIfDue in modules/groups).
 *
 * B02 correction (workstream A): a CONFIRMING group whose confirmation
 * (round) deadline passed but whose collection deadline has NOT passed
 * does NOT expire — the round expired and the group returns to
 * COLLECTING (Database Design §4: CONFIRMING → COLLECTING on round
 * expiry, round invalidated). The group expires only once BOTH
 * deadlines have passed (the later of the two is operative), so a
 * still-open round past the collection deadline keeps the group
 * CONFIRMING. In B01 the round could never open, so the only
 * reachable CONFIRMING case was the draft-set deadline the B01 test
 * covers — this preserves that behaviour exactly.
 */
export function effectiveLifecycle(
  lifecycle: GroupLifecycle,
  collectionDeadline: Date,
  confirmationDeadline: Date | null,
  now: Date,
): GroupLifecycle {
  if (lifecycle === "COLLECTING" && now.getTime() > collectionDeadline.getTime()) {
    return "EXPIRED";
  }
  if (lifecycle === "CONFIRMING") {
    const roundDeadline = confirmationDeadline ?? collectionDeadline;
    if (now.getTime() > collectionDeadline.getTime() && now.getTime() > roundDeadline.getTime()) {
      return "EXPIRED";
    }
    if (confirmationDeadline !== null && now.getTime() > confirmationDeadline.getTime()) {
      return "COLLECTING";
    }
  }
  return lifecycle;
}

/** Suspension blocks commercial writes but preserves historical access,
 *  reporting, and recording a prior receipt (Database Design §4). */
export function commercialWritesAllowed(moderation: ModerationState): boolean {
  return moderation === "ACTIVE";
}
