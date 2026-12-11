import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decryptPaymentField,
  encryptPaymentField,
  fingerprintMatches,
  isExternalPaymentEnabled,
  isPaymentKeyConfigured,
} from "@/infra/crypto/payment-instructions";

const KEY = randomBytes(32).toString("base64");

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("payment-instructions crypto (AES-256-GCM)", () => {
  it("round-trips and binds ciphertext to group + offer version + field", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", KEY);
    const enc = encryptPaymentField("حساب: 123456", "group-1", "offer-1", "instructions");
    expect(enc.keyVersion).toBe(1);
    expect(enc.nonce).not.toBe("");
    expect(enc.ciphertext).not.toContain("123456");
    expect(fingerprintMatches(enc.ciphertext, enc.fingerprint)).toBe(true);
    expect(decryptPaymentField(enc, "group-1", "offer-1", "instructions")).toBe("حساب: 123456");
  });

  it("wrong AAD fails decryption (different group / version / field)", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", KEY);
    const enc = encryptPaymentField("secret", "group-1", "offer-1", "instructions");
    expect(() => decryptPaymentField(enc, "group-2", "offer-1", "instructions")).toThrow();
    expect(() => decryptPaymentField(enc, "group-1", "offer-2", "instructions")).toThrow();
    expect(() => decryptPaymentField(enc, "group-1", "offer-1", "recipient")).toThrow();
  });

  it("tampered ciphertext fails authentication", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", KEY);
    const enc = encryptPaymentField("secret", "group-1", "offer-1", "instructions");
    const tampered = { ...enc, ciphertext: Buffer.from("tampered").toString("base64") };
    expect(() => decryptPaymentField(tampered, "group-1", "offer-1", "instructions")).toThrow();
    expect(fingerprintMatches(tampered.ciphertext, enc.fingerprint)).toBe(false);
  });

  it("rejects a stored key version that is not the current one", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", KEY);
    const enc = encryptPaymentField("secret", "group-1", "offer-1", "instructions");
    expect(enc.keyVersion).toBe(1);
    // A row encrypted under a rotated-out (or future) key version
    // must fail explicitly — never be attempted with the current key.
    const wrongVersion = { ...enc, keyVersion: 2 };
    expect(() => decryptPaymentField(wrongVersion, "group-1", "offer-1", "instructions")).toThrow(
      /Unsupported payment instructions key version/,
    );
    const missingVersion = { ...enc, keyVersion: 0 };
    expect(() => decryptPaymentField(missingVersion, "group-1", "offer-1", "instructions")).toThrow(
      /Unsupported payment instructions key version/,
    );
    // The current version still decrypts.
    expect(decryptPaymentField(enc, "group-1", "offer-1", "instructions")).toBe("secret");
  });

  it("missing key disables the mode instead of storing plaintext", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", "");
    vi.stubEnv("FEATURE_PRIVATE_EXTERNAL_PAYMENT", "true");
    expect(isPaymentKeyConfigured()).toBe(false);
    expect(isExternalPaymentEnabled()).toBe(false);
    expect(() => encryptPaymentField("x", "g", "o", "f")).toThrow(/not configured/);
  });

  it("nonces are unique per encryption", () => {
    vi.stubEnv("PAYMENT_INSTRUCTIONS_KEY_V1", KEY);
    const a = encryptPaymentField("same", "g", "o", "f");
    const b = encryptPaymentField("same", "g", "o", "f");
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });
});
