import { describe, expect, it } from "vitest";
import {
  isExternalPaymentEnabled,
  isPolicyAllowed,
  validateJoin,
  validatePublication,
} from "@/shared/policy";

describe("MVP policy allowlist (server-side)", () => {
  it("allows the three MVP combinations", () => {
    expect(
      isPolicyAllowed({ intent: "KNOWN_OFFER", visibility: "PRIVATE", paymentPolicy: "EXTERNAL_ORGANIZER", fulfillmentPolicy: "ORGANIZER", productKind: "PHYSICAL" }),
    ).toBe(true);
    expect(
      isPolicyAllowed({ intent: "KNOWN_OFFER", visibility: "PRIVATE", paymentPolicy: "COD", fulfillmentPolicy: "SUPPLIER", productKind: "PHYSICAL" }),
    ).toBe(true);
    expect(
      isPolicyAllowed({ intent: "KNOWN_OFFER", visibility: "PUBLIC_LINK", paymentPolicy: "COD", fulfillmentPolicy: "SUPPLIER", productKind: "PHYSICAL" }),
    ).toBe(true);
  });

  it("rejects public + external organizer transfer, deposits, protected, managed", () => {
    const base = { intent: "KNOWN_OFFER", visibility: "PUBLIC_LINK", fulfillmentPolicy: "SUPPLIER", productKind: "PHYSICAL" } as const;
    expect(isPolicyAllowed({ ...base, paymentPolicy: "EXTERNAL_ORGANIZER" })).toBe(false);
    expect(isPolicyAllowed({ ...base, paymentPolicy: "DEPOSIT_COD" })).toBe(false);
    expect(isPolicyAllowed({ ...base, paymentPolicy: "PROTECTED" })).toBe(false);
    expect(
      isPolicyAllowed({ intent: "KNOWN_OFFER", visibility: "PRIVATE", paymentPolicy: "COD", fulfillmentPolicy: "MANAGED", productKind: "PHYSICAL" }),
    ).toBe(false);
  });

  it("rejects COD for digital products and public digital groups", () => {
    expect(
      validatePublication({ intent: "KNOWN_OFFER", visibility: "PRIVATE", paymentPolicy: "COD", fulfillmentPolicy: "SUPPLIER", productKind: "PERMITTED_DIGITAL" }).ok,
    ).toBe(false);
    expect(
      validatePublication({ intent: "KNOWN_OFFER", visibility: "PUBLIC_LINK", paymentPolicy: "COD", fulfillmentPolicy: "SUPPLIER", productKind: "PERMITTED_DIGITAL" }).ok,
    ).toBe(false);
  });

  it("join validation blocks public external transfers even if publication passed", () => {
    expect(
      validateJoin({ intent: "KNOWN_OFFER", visibility: "PUBLIC_LINK", paymentPolicy: "EXTERNAL_ORGANIZER", fulfillmentPolicy: "SUPPLIER", productKind: "PHYSICAL" }).ok,
    ).toBe(false);
  });

  it("external payment is disabled unless flag AND key are both present", () => {
    const flags = { privateExternalPayment: true, depositCod: false, protectedPayment: false, managedBuying: false };
    expect(isExternalPaymentEnabled(flags, false)).toBe(false);
    expect(isExternalPaymentEnabled({ ...flags, privateExternalPayment: false }, true)).toBe(false);
    expect(isExternalPaymentEnabled(flags, true)).toBe(true);
  });
});
