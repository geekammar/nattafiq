/**
 * Private contact data — AES-256-GCM via node:crypto.
 *
 * Source: Technical Design §6, Security §10 (same construction as
 * private payment instructions, but a SEPARATE key — key separation:
 * a payment-instructions key compromise must not expose contacts).
 *  - Key: CONTACT_ENCRYPTION_KEY_V1, base64 of 32 random bytes, stored
 *    OUTSIDE the DB (provider secret store). Versioned (key_version).
 *  - Random 12-byte nonce per encryption; AAD = entityId + ":" + field,
 *    binding the ciphertext to one user (or supplier reference) and one
 *    field.
 *  - Stored value is a versioned envelope string:
 *      "v1.<keyVersion>.<nonce b64>.<ciphertext b64>.<tag b64>"
 *    kept in the existing text column (users.contact_private,
 *    supplier_references.private_contact); the *_key_version column
 *    records the key version for rotation.
 *  - If the key is missing or invalid, encryption is DISABLED:
 *    encryptContact() throws — never fall back to plaintext. Callers
 *    must refuse to store the contact at all in that case (the contact
 *    field stays null).
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const CONTACT_KEY_VERSION = 1;

export function isContactKeyConfigured(): boolean {
  return getContactKey() !== null;
}

function getContactKey(): Buffer | null {
  const raw = process.env.CONTACT_ENCRYPTION_KEY_V1;
  if (!raw) return null;
  try {
    const key = Buffer.from(raw, "base64");
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

function aadFor(entityId: string, field: string): Buffer {
  return Buffer.from(`${entityId}:${field}`, "utf8");
}

/** Encrypt a private contact value. Throws when no key is configured. */
export function encryptContact(
  plaintext: string,
  entityId: string,
  field: "contact_private" | "private_contact",
): { envelope: string; keyVersion: number } {
  const key = getContactKey();
  if (!key) {
    throw new Error(
      "Contact encryption key is not configured — private contact data cannot be stored, never plaintext",
    );
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aadFor(entityId, field));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope = [
    "v1",
    String(CONTACT_KEY_VERSION),
    nonce.toString("base64"),
    ciphertext.toString("base64"),
    tag.toString("base64"),
  ].join(".");
  return { envelope, keyVersion: CONTACT_KEY_VERSION };
}

/** Decrypt a stored envelope. Throws on a bad envelope, wrong AAD, or
 *  a missing/invalid key — callers surface a generic error, never the
 *  plaintext or the reason in detail. */
export function decryptContact(
  envelope: string,
  entityId: string,
  field: "contact_private" | "private_contact",
): string {
  const key = getContactKey();
  if (!key) {
    throw new Error("Contact encryption key is not configured");
  }
  const parts = envelope.split(".");
  if (parts.length !== 5 || parts[0] !== "v1" || parts[1] !== String(CONTACT_KEY_VERSION)) {
    throw new Error("Unsupported contact envelope version");
  }
  const [, , nonceB64, ciphertextB64, tagB64] = parts;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(nonceB64, "base64"),
  );
  decipher.setAAD(aadFor(entityId, field));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextB64, "base64")),
    decipher.final(),
  ]);
  return plaintext.toString("utf8");
}

/** True when a stored value is a v1 encrypted envelope (not plaintext). */
export function isEncryptedContact(value: string | null): boolean {
  return value !== null && value.startsWith(`v1.${CONTACT_KEY_VERSION}.`);
}
