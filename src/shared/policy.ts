/**
 * MVP policy allowlist — server-side, never UI-only.
 * Source: Database Design §5, Domain Architecture §4, Security §1/§5.
 *
 * Allowed in MVP:
 *   PRIVATE + EXTERNAL_ORGANIZER + ORGANIZER | SUPPLIER
 *   PRIVATE + COD             + ORGANIZER | SUPPLIER
 *   PUBLIC_LINK + COD         + SUPPLIER
 * Future (DEPOSIT_COD, PROTECTED, MANAGED) are DISABLED server-side
 * until a qualified partner, contract, and legal review exist.
 * Feature flags default OFF; there is no client override.
 */

export type Visibility = "PRIVATE" | "PUBLIC_LINK";
export type PaymentPolicy =
  | "EXTERNAL_ORGANIZER"
  | "COD"
  | "DEPOSIT_COD"
  | "PROTECTED";
export type FulfillmentPolicy = "ORGANIZER" | "SUPPLIER" | "MANAGED";
export type Intent = "KNOWN_OFFER" | "SEEK_OFFER";
export type ProductKind = "PHYSICAL" | "PERMITTED_DIGITAL" | "OTHER";

export interface GroupPolicy {
  intent: Intent;
  visibility: Visibility;
  paymentPolicy: PaymentPolicy;
  fulfillmentPolicy: FulfillmentPolicy;
  productKind: ProductKind;
}

const MVP_ALLOWLIST: ReadonlyArray<{
  visibility: Visibility;
  paymentPolicy: PaymentPolicy;
  fulfillmentPolicy: FulfillmentPolicy;
}> = [
  { visibility: "PRIVATE", paymentPolicy: "EXTERNAL_ORGANIZER", fulfillmentPolicy: "ORGANIZER" },
  { visibility: "PRIVATE", paymentPolicy: "EXTERNAL_ORGANIZER", fulfillmentPolicy: "SUPPLIER" },
  { visibility: "PRIVATE", paymentPolicy: "COD", fulfillmentPolicy: "ORGANIZER" },
  { visibility: "PRIVATE", paymentPolicy: "COD", fulfillmentPolicy: "SUPPLIER" },
  { visibility: "PUBLIC_LINK", paymentPolicy: "COD", fulfillmentPolicy: "SUPPLIER" },
];

export function isPolicyAllowed(policy: GroupPolicy): boolean {
  return MVP_ALLOWLIST.some(
    (row) =>
      row.visibility === policy.visibility &&
      row.paymentPolicy === policy.paymentPolicy &&
      row.fulfillmentPolicy === policy.fulfillmentPolicy,
  );
}

export function validatePublication(policy: GroupPolicy): { ok: true } | { ok: false; reason: string } {
  // COD must not be used for digital products without a suitable physical
  // delivery arrangement (Database Design §5).
  if (policy.paymentPolicy === "COD" && policy.productKind === "PERMITTED_DIGITAL") {
    return {
      ok: false,
      reason: "COD is not available for digital products without a suitable delivery arrangement",
    };
  }
  // Private groups only for permitted digital plans (Strategy/UX).
  if (policy.productKind === "PERMITTED_DIGITAL" && policy.visibility !== "PRIVATE") {
    return { ok: false, reason: "Permitted digital plans are private groups only" };
  }
  if (!isPolicyAllowed(policy)) {
    return {
      ok: false,
      reason: `Policy combination ${policy.visibility}/${policy.paymentPolicy}/${policy.fulfillmentPolicy} is not available in the MVP`,
    };
  }
  return { ok: true };
}

export function validateJoin(policy: GroupPolicy): { ok: true } | { ok: false; reason: string } {
  // Public groups never allow external organizer transfers.
  if (policy.visibility === "PUBLIC_LINK" && policy.paymentPolicy === "EXTERNAL_ORGANIZER") {
    return { ok: false, reason: "Public groups never allow transfers to the organizer" };
  }
  return validatePublication(policy);
}

export function validateExecution(policy: GroupPolicy): { ok: true } | { ok: false; reason: string } {
  return validatePublication(policy);
}

/** Future payment modes — fail closed. Flags are read server-side only. */
export interface FeatureFlags {
  privateExternalPayment: boolean;
  depositCod: boolean;
  protectedPayment: boolean;
  managedBuying: boolean;
}

export function isExternalPaymentEnabled(flags: FeatureFlags, keyConfigured: boolean): boolean {
  // Disabled unless BOTH the flag is on AND a verified encryption key exists.
  return flags.privateExternalPayment && keyConfigured;
}
