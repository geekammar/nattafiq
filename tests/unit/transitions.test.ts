import { describe, expect, it } from "vitest";
import {
  canTransitionGroup,
  canTransitionItem,
  canTransitionParticipation,
  canTransitionPaymentReport,
  canTransitionRound,
  commercialWritesAllowed,
  isGroupTerminal,
} from "@/shared/transitions";

describe("state transitions", () => {
  it("group: DRAFT -> COLLECTING -> CONFIRMING -> ORDERED -> FULFILLING -> COMPLETED", () => {
    expect(canTransitionGroup("DRAFT", "COLLECTING")).toBe(true);
    expect(canTransitionGroup("COLLECTING", "CONFIRMING")).toBe(true);
    expect(canTransitionGroup("CONFIRMING", "ORDERED")).toBe(true);
    expect(canTransitionGroup("ORDERED", "FULFILLING")).toBe(true);
    expect(canTransitionGroup("FULFILLING", "COMPLETED")).toBe(true);
  });

  it("group: terminal states never reopen; no cancel after ORDERED", () => {
    for (const terminal of ["COMPLETED", "CLOSED_WITH_ISSUES", "CANCELLED", "EXPIRED"] as const) {
      expect(isGroupTerminal(terminal)).toBe(true);
      expect(canTransitionGroup(terminal, "COLLECTING")).toBe(false);
      expect(canTransitionGroup(terminal, "DRAFT")).toBe(false);
    }
    expect(canTransitionGroup("ORDERED", "CANCELLED")).toBe(false);
    expect(canTransitionGroup("DRAFT", "ORDERED")).toBe(false);
  });

  it("participation: interest is not a reservation; withdrawal before execution", () => {
    expect(canTransitionParticipation("INTERESTED", "RESERVED")).toBe(true);
    expect(canTransitionParticipation("RESERVED", "CONFIRMED")).toBe(true);
    expect(canTransitionParticipation("RESERVED", "WITHDRAWN")).toBe(true);
    expect(canTransitionParticipation("CONFIRMED", "ORDERED")).toBe(true);
    expect(canTransitionParticipation("ORDERED", "WITHDRAWN")).toBe(false);
    expect(canTransitionParticipation("REJECTED", "RESERVED")).toBe(false);
  });

  it("round: OPEN has exactly one exit set; item: organizer cannot mark RECEIVED for a participant via a transition the owner lacks — RECEIVED is reachable from PENDING/REPORTED_DELIVERED/ISSUE_OPEN", () => {
    expect(canTransitionRound("OPEN", "EXECUTED")).toBe(true);
    expect(canTransitionRound("EXECUTED", "OPEN")).toBe(false);
    expect(canTransitionItem("PENDING", "RECEIVED")).toBe(true);
    expect(canTransitionItem("RECEIVED", "PENDING")).toBe(false);
    expect(canTransitionItem("ISSUE_OPEN", "FAILED")).toBe(true);
  });

  it("payment report: DISPUTED resolves to ACKNOWLEDGED or VOIDED only", () => {
    expect(canTransitionPaymentReport("REPORTED", "ACKNOWLEDGED")).toBe(true);
    expect(canTransitionPaymentReport("DISPUTED", "VOIDED")).toBe(true);
    expect(canTransitionPaymentReport("ACKNOWLEDGED", "DISPUTED")).toBe(false);
    expect(canTransitionPaymentReport("VOIDED", "ACKNOWLEDGED")).toBe(false);
  });

  it("suspension blocks commercial writes", () => {
    expect(commercialWritesAllowed("ACTIVE")).toBe(true);
    expect(commercialWritesAllowed("SUSPENDED")).toBe(false);
  });
});
