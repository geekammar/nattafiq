/**
 * B02 workstream B unit tests — no database.
 *
 * Covers: the encrypted payment-instructions payload shape used by the
 * service (recipient + instructions as ONE JSON payload under the
 * "payment-instructions" field, AAD-bound to group + offer version),
 * fail-closed behaviour when the key/flag is missing or the key is
 * invalid, the policy allowlist for private external payment, the
 * fulfillment completion derivation, and the new B02-B Zod contracts.
 */
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decryptPaymentField,
  encryptPaymentField,
  fingerprintMatches,
  isExternalPaymentEnabled,
} from "@/infra/crypto/payment-instructions";
import {
  isExternalPaymentEnabled as policyIsExternalPaymentEnabled,
  validateJoin,
  validatePublication,
} from "@/shared/policy";
import { deriveGroupCompletion } from "@/modules/fulfillment";
import { canTransitionPaymentReport } from "@/shared/transitions";
import {
  createPaymentReportSchema,
  disputePaymentReportSchema,
  reportIssueSchema,
  resolveIssueSchema,
  resolvePaymentReportSchema,
} from "@/shared/contracts";
import { PAYMENT_INSTRUCTIONS_FIELD } from "@/modules/payment/service";

const KEY = randomBytes(32).toString("base64");

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("B02-B payment instructions payload (service shape)", () => {
  it("round-trips recipient + instructions as one AAD-bound payload", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", KEY);
    const payload = JSON.stringify({ recipient: "أحمد محمد", instructions: "حساب بنكي: 123456" });
    const enc = encryptPaymentField(payload, "group-1", "offer-1", PAYMENT_INSTRUCTIONS_FIELD);
    expect(enc.ciphertext).not.toContain("أحمد");
    expect(enc.ciphertext).not.toContain("123456");
    expect(fingerprintMatches(enc.ciphertext, enc.fingerprint)).toBe(true);
    const back = JSON.parse(
      decryptPaymentField(enc, "group-1", "offer-1", PAYMENT_INSTRUCTIONS_FIELD),
    ) as { recipient: string; instructions: string };
    expect(back.recipient).toBe("أحمد محمد");
    expect(back.instructions).toBe("حساب بنكي: 123456");
  });

  it("key-version binding: ciphertext bound to one offer version cannot be read under another", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", KEY);
    const enc = encryptPaymentField(
      JSON.stringify({ recipient: "r", instructions: "i" }),
      "group-1",
      "offer-1",
      PAYMENT_INSTRUCTIONS_FIELD,
    );
    expect(() => decryptPaymentField(enc, "group-1", "offer-2", PAYMENT_INSTRUCTIONS_FIELD)).toThrow();
    expect(() => decryptPaymentField(enc, "group-2", "offer-1", PAYMENT_INSTRUCTIONS_FIELD)).toThrow();
  });

  it("fail-closed: missing key disables the mode and encryption throws", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", "");
    vi.stubEnv("FEATURE_PRIVATE_EXTERNAL_PAYMENT", "true");
    expect(isExternalPaymentEnabled()).toBe(false);
    expect(() => encryptPaymentField("x", "g", "o", PAYMENT_INSTRUCTIONS_FIELD)).toThrow(
      /not configured/,
    );
  });

  it("fail-closed: flag off disables the mode even with a valid key", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", KEY);
    vi.stubEnv("FEATURE_PRIVATE_EXTERNAL_PAYMENT", "false");
    expect(isExternalPaymentEnabled()).toBe(false);
  });

  it("fail-closed: invalid key (wrong length) disables the mode", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", Buffer.from("too-short").toString("base64"));
    vi.stubEnv("FEATURE_PRIVATE_EXTERNAL_PAYMENT", "true");
    expect(isExternalPaymentEnabled()).toBe(false);
    expect(() => encryptPaymentField("x", "g", "o", PAYMENT_INSTRUCTIONS_FIELD)).toThrow();
  });

  it("enabled only when flag is on AND the key is configured", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", KEY);
    vi.stubEnv("FEATURE_PRIVATE_EXTERNAL_PAYMENT", "true");
    expect(isExternalPaymentEnabled()).toBe(true);
  });
});

describe("B02-B payment policy allowlist", () => {
  it("private external organizer transfer is allowed; public external is not", () => {
    const base = {
      intent: "KNOWN_OFFER" as const,
      fulfillmentPolicy: "ORGANIZER" as const,
      productKind: "PHYSICAL" as const,
    };
    expect(
      validatePublication({ ...base, visibility: "PRIVATE", paymentPolicy: "EXTERNAL_ORGANIZER" }),
    ).toEqual({ ok: true });
    expect(
      validateJoin({ ...base, visibility: "PUBLIC_LINK", paymentPolicy: "EXTERNAL_ORGANIZER" }),
    ).toEqual({
      ok: false,
      reason: "Public groups never allow transfers to the organizer",
    });
    expect(
      validatePublication({ ...base, visibility: "PUBLIC_LINK", paymentPolicy: "EXTERNAL_ORGANIZER" }),
    ).toEqual({ ok: false, reason: expect.stringContaining("not available in the MVP") });
  });

  it("policy-level gate needs flag + key together", () => {
    expect(
      policyIsExternalPaymentEnabled(
        { privateExternalPayment: true, depositCod: false, protectedPayment: false, managedBuying: false },
        false,
      ),
    ).toBe(false);
    expect(
      policyIsExternalPaymentEnabled(
        { privateExternalPayment: false, depositCod: false, protectedPayment: false, managedBuying: false },
        true,
      ),
    ).toBe(false);
    expect(
      policyIsExternalPaymentEnabled(
        { privateExternalPayment: true, depositCod: false, protectedPayment: false, managedBuying: false },
        true,
      ),
    ).toBe(true);
  });
});

describe("B02-B fulfillment completion derivation", () => {
  it("all RECEIVED -> COMPLETED; empty list -> null", () => {
    expect(deriveGroupCompletion(["RECEIVED", "RECEIVED"])).toBe("COMPLETED");
    expect(deriveGroupCompletion([])).toBe(null);
  });

  it("all terminal with >=1 FAILED -> CLOSED_WITH_ISSUES", () => {
    expect(deriveGroupCompletion(["RECEIVED", "FAILED"])).toBe("CLOSED_WITH_ISSUES");
    expect(deriveGroupCompletion(["FAILED"])).toBe("CLOSED_WITH_ISSUES");
  });

  it("any non-terminal item -> null (no completion yet)", () => {
    expect(deriveGroupCompletion(["RECEIVED", "PENDING"])).toBe(null);
    expect(deriveGroupCompletion(["RECEIVED", "REPORTED_DELIVERED"])).toBe(null);
    expect(deriveGroupCompletion(["RECEIVED", "ISSUE_OPEN"])).toBe(null);
    expect(deriveGroupCompletion(["FAILED", "PENDING"])).toBe(null);
  });
});

describe("B02-B payment-report state machine", () => {
  it("REPORTED can be acknowledged or disputed; ACKNOWLEDGED is terminal", () => {
    expect(canTransitionPaymentReport("REPORTED", "ACKNOWLEDGED")).toBe(true);
    expect(canTransitionPaymentReport("REPORTED", "DISPUTED")).toBe(true);
    expect(canTransitionPaymentReport("ACKNOWLEDGED", "DISPUTED")).toBe(false);
    expect(canTransitionPaymentReport("ACKNOWLEDGED", "VOIDED")).toBe(false);
    expect(canTransitionPaymentReport("DISPUTED", "ACKNOWLEDGED")).toBe(true);
    expect(canTransitionPaymentReport("DISPUTED", "VOIDED")).toBe(true);
    expect(canTransitionPaymentReport("VOIDED", "ACKNOWLEDGED")).toBe(false);
  });
});

describe("B02-B Zod contracts (integrator versions)", () => {
  it("payment report: bounded amount, kind, optional note", () => {
    expect(
      createPaymentReportSchema.safeParse({ amountMinor: "15000", kind: "PAYMENT_REPORTED" }).success,
    ).toBe(true);
    expect(
      createPaymentReportSchema.safeParse({ amountMinor: "10000000001", kind: "PAYMENT_REPORTED" })
        .success,
    ).toBe(false);
    expect(
      createPaymentReportSchema.safeParse({ amountMinor: "15.5", kind: "PAYMENT_REPORTED" }).success,
    ).toBe(false);
    expect(
      createPaymentReportSchema.safeParse({ amountMinor: "15000", kind: "BANK_VERIFIED" }).success,
    ).toBe(false);
    expect(
      createPaymentReportSchema.safeParse({
        amountMinor: "15000",
        kind: "REFUND_REPORTED",
        referenceNote: "ref-1",
      }).success,
    ).toBe(true);
    // OBSERVATION (integrator contract): amountMinor "0" passes the
    // schema — moneyMinorSchema has no positive check. A zero-amount
    // report is meaningless but harmless (no money moves); flagged
    // for the coordinator/integrator rather than silently tightened
    // here.
    expect(
      createPaymentReportSchema.safeParse({ amountMinor: "0", kind: "PAYMENT_REPORTED" }).success,
    ).toBe(true);
  });

  it("dispute: reasonCode is plain text (max 200, no HTML, non-empty) — no invented enum (C15)", () => {
    expect(disputePaymentReportSchema.safeParse({ reasonCode: "لم يصل المبلغ" }).success).toBe(true);
    expect(disputePaymentReportSchema.safeParse({ reasonCode: "NOT_RECEIVED" }).success).toBe(true);
    expect(disputePaymentReportSchema.safeParse({ reasonCode: "" }).success).toBe(false);
    expect(disputePaymentReportSchema.safeParse({ reasonCode: "   " }).success).toBe(false);
    expect(disputePaymentReportSchema.safeParse({ reasonCode: "<b>no</b>" }).success).toBe(false);
    expect(
      resolvePaymentReportSchema.safeParse({ outcome: "VOIDED", reason: "لم يصل المبلغ" }).success,
    ).toBe(true);
    expect(
      resolvePaymentReportSchema.safeParse({ outcome: "DISPUTED", reason: "x" }).success,
    ).toBe(false);
    expect(resolvePaymentReportSchema.safeParse({ outcome: "VOIDED" }).success).toBe(false);
  });

  it("issue: issueCode is plain text (max 200, no HTML, non-empty); resolve-issue: RECEIVED/FAILED, no forced receipt", () => {
    expect(reportIssueSchema.safeParse({ issueCode: "المنتج تالف" }).success).toBe(true);
    expect(reportIssueSchema.safeParse({ issueCode: "DAMAGED" }).success).toBe(true);
    expect(reportIssueSchema.safeParse({ issueCode: "" }).success).toBe(false);
    expect(reportIssueSchema.safeParse({ issueCode: "<script>" }).success).toBe(false);
    expect(resolveIssueSchema.safeParse({ outcome: "FAILED" }).success).toBe(true);
    expect(resolveIssueSchema.safeParse({ outcome: "PENDING" }).success).toBe(false);
  });
});
