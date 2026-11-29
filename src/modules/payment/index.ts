/**
 * Payment module — B00: crypto re-exports only. Payment commands arrive
 * in B02. No money ever moves inside the platform in the MVP.
 */
export {
  decryptPaymentField,
  encryptPaymentField,
  fingerprintMatches,
  isExternalPaymentEnabled,
  isPaymentKeyConfigured,
  PAYMENT_INSTRUCTIONS_KEY_VERSION,
} from "@/infra/crypto/payment-instructions";
export type { EncryptedField } from "@/infra/crypto/payment-instructions";
