/**
 * Private payment instructions — AES-256-GCM via node:crypto.
 *
 * Source: Technical Design §6, Security §5/§10.
 *  - Key: PAYMENT_INSTRUCTIONS_KEY_V1, base64 of 32 random bytes, stored
 *    OUTSIDE the DB (provider secret store). Versioned (key_version).
 *  - Random 12-byte nonce per encryption; AAD = groupId + ":" +
 *    offerVersionId + ":" + field, binding the ciphertext to one group,
 *    one offer version, and one field.
 *  - fingerprint = SHA-256 of the ciphertext (safe to log / to bind to
 *    the offer snapshot).
 *  - If the key is missing or invalid, the mode is DISABLED:
 *    encrypt() throws and isExternalPaymentEnabled() is false. Never
 *    fall back to plaintext.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const PAYMENT_INSTRUCTIONS_KEY_VERSION = 1;

export function isPaymentKeyConfigured(): boolean {
  return getPaymentKey() !== null;
}

export function isExternalPaymentEnabled(): boolean {
  const flagsOn = process.env.FEATURE_PRIVATE_EXTERNAL_PAYMENT === "true";
  return flagsOn && isPaymentKeyConfigured();
}

function getPaymentKey(): Buffer | null {
  const raw = process.env.PAYMENT_INSTRUCTIONS_KEY_V1;
  if (!raw) return null;
  try {
    const key = Buffer.from(raw, "base64");
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

export interface EncryptedField {
  nonce: string; // base64
  ciphertext: string; // base64
  tag: string; // base64
  fingerprint: string; // hex sha256 of the ciphertext bytes
  keyVersion: number;
}

export function aadFor(groupId: string, offerVersionId: string, field: string): Buffer {
  return Buffer.from(`${groupId}:${offerVersionId}:${field}`, "utf8");
}

export function encryptPaymentField(
  plaintext: string,
  groupId: string,
  offerVersionId: string,
  field: string,
): EncryptedField {
  const key = getPaymentKey();
  if (!key) {
    throw new Error(
      "Payment instructions key is not configured — private external payment is disabled, never plaintext",
    );
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aadFor(groupId, offerVersionId, field));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const fingerprint = createHash("sha256").update(ciphertext).digest("hex");
  return {
    nonce: nonce.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    tag: tag.toString("base64"),
    fingerprint,
    keyVersion: PAYMENT_INSTRUCTIONS_KEY_VERSION,
  };
}

export function decryptPaymentField(
  encrypted: EncryptedField,
  groupId: string,
  offerVersionId: string,
  field: string,
): string {
  // The stored key_version is authoritative: a row encrypted under
  // a different (e.g. rotated-out or future) key version must never
  // be decrypted with the current key — a version mismatch is a
  // hard failure, not a silent attempt with the wrong key. This is
  // the check callers used to skip: the version travelled in the
  // EncryptedField / DB row but was never compared before decrypt.
  if (encrypted.keyVersion !== PAYMENT_INSTRUCTIONS_KEY_VERSION) {
    throw new Error("Unsupported payment instructions key version");
  }
  const key = getPaymentKey();
  if (!key) {
    throw new Error("Payment instructions key is not configured");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(encrypted.nonce, "base64"),
  );
  decipher.setAAD(aadFor(groupId, offerVersionId, field));
  decipher.setAuthTag(Buffer.from(encrypted.tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, "base64")),
    decipher.final(),
  ]);
  return plaintext.toString("utf8");
}

/** Verify a stored fingerprint without decrypting. */
export function fingerprintMatches(ciphertextBase64: string, fingerprint: string): boolean {
  const actual = createHash("sha256")
    .update(Buffer.from(ciphertextBase64, "base64"))
    .digest("hex");
  return actual === fingerprint;
}
