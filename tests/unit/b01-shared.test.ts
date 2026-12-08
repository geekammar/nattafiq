/**
 * B01 shared-contract unit tests — pagination, idempotency hashing,
 * contact encryption, lazy expiry derivation, and the new B01 Zod
 * schemas. Pure functions only; no database required.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  acceptOfferSchema,
  adminReviewReportSchema,
  adminSuspendGroupSchema,
  createInvitationSchema,
  draftPatchSchema,
  newOfferSchema,
  quantityPatchSchema,
  redeemInvitationSchema,
  shareIntentSchema,
} from "@/shared/contracts";
import {
  anonymousActorId,
  canonicalBodyHash,
  canonicalJson,
  validateIdempotencyKey,
} from "@/infra/idempotency";
import {
  decodeCursor,
  encodeCursor,
  paginateRows,
  parsePagination,
} from "@/shared/pagination";
import {
  decryptContact,
  encryptContact,
  isContactKeyConfigured,
  isEncryptedContact,
} from "@/infra/crypto/contacts";
import { effectiveLifecycle } from "@/shared/transitions";

const UUID = "00000000-0000-4000-8000-000000000001";

describe("cursor pagination", () => {
  it("round-trips a cursor and paginates with limit+1", () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      id: `00000000-0000-4000-8000-00000000000${i + 1}`,
      createdAt: new Date(`2026-11-29T10:00:0${i}Z`),
    }));
    const { items, nextCursor } = paginateRows(rows, 3);
    expect(items).toHaveLength(3);
    expect(nextCursor).not.toBeNull();
    const decoded = decodeCursor(nextCursor as string);
    expect(decoded.id).toBe(rows[2].id);
    expect(decoded.createdAt).toBe("2026-11-29T10:00:02.000Z");
    const last = paginateRows(rows.slice(3), 3);
    expect(last.nextCursor).toBeNull();
  });

  it("rejects a malformed cursor and clamps limit to 50", () => {
    expect(() => decodeCursor("not-a-cursor")).toThrow();
    const params = parsePagination(new URLSearchParams("limit=500"));
    expect(params.limit).toBe(50);
    expect(params.cursor).toBeNull();
    const defaults = parsePagination(new URLSearchParams(""));
    expect(defaults.limit).toBe(20);
  });

  it("rejects a non-positive limit", () => {
    expect(() => parsePagination(new URLSearchParams("limit=0"))).toThrow();
  });

  it("encodeCursor is stable for the same row", () => {
    const row = { id: UUID, createdAt: new Date("2026-11-29T10:00:00.000Z") };
    expect(encodeCursor(row)).toBe(encodeCursor(row));
  });
});

describe("idempotency helpers", () => {
  it("canonicalJson sorts keys, so the hash is order-independent", () => {
    expect(canonicalJson({ b: 1, a: { d: 4, c: 3 } })).toBe('{"a":{"c":3,"d":4},"b":1}');
    expect(canonicalBodyHash({ b: 1, a: 2 })).toBe(canonicalBodyHash({ a: 2, b: 1 }));
    expect(canonicalBodyHash({ a: 2 })).not.toBe(canonicalBodyHash({ a: 3 }));
  });

  it("rejects missing/short idempotency keys", () => {
    expect(() => validateIdempotencyKey(null)).toThrow();
    expect(() => validateIdempotencyKey("short")).toThrow();
    expect(validateIdempotencyKey("a-valid-key-123")).toBe("a-valid-key-123");
  });

  it("anonymous actor ids are deterministic per ip+group and hide the ip", () => {
    const a = anonymousActorId("203.0.113.7", UUID);
    const b = anonymousActorId("203.0.113.7", UUID);
    expect(a).toBe(b);
    expect(a).toMatch(/^anon:[0-9a-f]{32}$/);
    expect(a).not.toContain("203.0.113.7");
    expect(anonymousActorId("203.0.113.8", UUID)).not.toBe(a);
  });
});

describe("contact encryption", () => {
  it("round-trips with a configured key and refuses wrong AAD", () => {
    process.env.CONTACT_ENCRYPTION_KEY_V1 = randomBytes(32).toString("base64");
    expect(isContactKeyConfigured()).toBe(true);
    const { envelope, keyVersion } = encryptContact(
      "+20 100 000 0000",
      UUID,
      "contact_private",
    );
    expect(keyVersion).toBe(1);
    expect(isEncryptedContact(envelope)).toBe(true);
    expect(envelope).not.toContain("+20 100");
    expect(decryptContact(envelope, UUID, "contact_private")).toBe("+20 100 000 0000");
    // Wrong entity or wrong field must fail authentication.
    expect(() => decryptContact(envelope, "00000000-0000-4000-8000-000000000002", "contact_private")).toThrow();
    expect(() => decryptContact(envelope, UUID, "private_contact")).toThrow();
    // Two encryptions of the same value differ (random nonce).
    const again = encryptContact("+20 100 000 0000", UUID, "contact_private");
    expect(again.envelope).not.toBe(envelope);
  });

  it("throws when no key is configured — never plaintext", () => {
    delete process.env.CONTACT_ENCRYPTION_KEY_V1;
    expect(isContactKeyConfigured()).toBe(false);
    expect(() => encryptContact("x", UUID, "contact_private")).toThrow(/not configured/);
    expect(isEncryptedContact(null)).toBe(false);
    expect(isEncryptedContact("plaintext phone")).toBe(false);
  });
});

describe("lazy expiry derivation", () => {
  it("derives EXPIRED past the collection deadline, only for COLLECTING/CONFIRMING", () => {
    const deadline = new Date("2026-11-29T10:00:00Z");
    const after = new Date("2026-11-29T10:00:01Z");
    expect(effectiveLifecycle("COLLECTING", deadline, null, after)).toBe("EXPIRED");
    expect(effectiveLifecycle("COLLECTING", deadline, null, deadline)).toBe("COLLECTING");
    expect(effectiveLifecycle("DRAFT", deadline, null, after)).toBe("DRAFT");
    expect(effectiveLifecycle("CANCELLED", deadline, null, after)).toBe("CANCELLED");
    expect(
      effectiveLifecycle("CONFIRMING", deadline, new Date("2026-11-30T10:00:00Z"), after),
    ).toBe("CONFIRMING");
  });
});

describe("B01 command schemas", () => {
  it("draft patch requires expectedRevision and at least one field", () => {
    expect(draftPatchSchema.safeParse({ expectedRevision: 0 }).success).toBe(false);
    expect(
      draftPatchSchema.safeParse({ expectedRevision: 2, minUnits: 5 }).success,
    ).toBe(true);
    expect(
      draftPatchSchema.safeParse({ expectedRevision: 2, minUnits: 5, maxUnits: 3 }).success,
    ).toBe(false);
    expect(
      draftPatchSchema.safeParse({ expectedRevision: 2, unknownField: 1 }).success,
    ).toBe(false);
  });

  it("new offer requires a valid offer payload", () => {
    const offer = {
      title: "رز بسمتي 5ك",
      unitLabel: "كيس",
      pricingKind: "FINAL",
      currency: "EGP",
      unitPriceMinor: "60000",
    };
    expect(newOfferSchema.safeParse({ expectedRevision: 1, offer }).success).toBe(true);
    expect(
      newOfferSchema.safeParse({
        expectedRevision: 1,
        offer: { ...offer, pricingKind: "FINAL", unitPriceMinor: undefined },
      }).success,
    ).toBe(false);
  });

  it("redeem requires a token and a bounded quantity", () => {
    expect(
      redeemInvitationSchema.safeParse({ token: "short", quantity: 1 }).success,
    ).toBe(false);
    expect(
      redeemInvitationSchema.safeParse({
        token: "a".repeat(43),
        quantity: 1001,
      }).success,
    ).toBe(false);
    expect(
      redeemInvitationSchema.safeParse({ token: "a".repeat(43), quantity: 2 }).success,
    ).toBe(true);
  });

  it("redeem rejects truncated and wrong-alphabet tokens (exact 43-char base64url)", () => {
    // Journey B regression: a token copied incompletely (32–42 chars)
    // used to pass the old min(32) rule and collapse into the neutral
    // NOT_FOUND, hiding the real cause. Anything but exactly 43
    // base64url chars is now a schema failure (VALIDATION at the API
    // boundary), so the UI can tell the user to copy the full link.
    for (const len of [32, 40, 42]) {
      expect(
        redeemInvitationSchema.safeParse({ token: "a".repeat(len), quantity: 1 }).success,
      ).toBe(false);
    }
    expect(
      redeemInvitationSchema.safeParse({ token: "a".repeat(44), quantity: 1 }).success,
    ).toBe(false);
    // 43 chars but outside the base64url alphabet ("+" is base64, not base64url).
    expect(
      redeemInvitationSchema.safeParse({ token: "a".repeat(42) + "+", quantity: 1 }).success,
    ).toBe(false);
    // 43 chars with the base64url extras "-" and "_" passes the schema;
    // its validity is then decided by the hash lookup (NOT_FOUND).
    expect(
      redeemInvitationSchema.safeParse({ token: "a".repeat(41) + "-_", quantity: 1 }).success,
    ).toBe(true);
  });

  it("quantity and accept-offer schemas enforce the current offer + terms", () => {
    expect(
      quantityPatchSchema.safeParse({ quantity: 0, offerVersionId: UUID, amendmentConsent: true })
        .success,
    ).toBe(false);
    // ADR-004: a valid amendment carries explicit consent.
    expect(
      quantityPatchSchema.safeParse({ quantity: 2, offerVersionId: UUID, amendmentConsent: true })
        .success,
    ).toBe(true);
    expect(
      quantityPatchSchema.safeParse({ quantity: 2, offerVersionId: UUID }).success,
    ).toBe(false);
    expect(
      quantityPatchSchema.safeParse({ quantity: 2, offerVersionId: UUID, amendmentConsent: false })
        .success,
    ).toBe(false);
    expect(
      acceptOfferSchema.safeParse({ offerVersionId: UUID, acceptedTerms: false }).success,
    ).toBe(false);
    expect(
      acceptOfferSchema.safeParse({ offerVersionId: UUID, acceptedTerms: true }).success,
    ).toBe(true);
  });

  it("invitation expiry must be an ISO date; share channel is an enum", () => {
    expect(createInvitationSchema.safeParse({ expiresAt: "tomorrow" }).success).toBe(false);
    expect(createInvitationSchema.safeParse({}).success).toBe(true);
    expect(shareIntentSchema.safeParse({ channel: "WHATSAPP" }).success).toBe(true);
    expect(shareIntentSchema.safeParse({ channel: "EMAIL" }).success).toBe(false);
  });

  it("admin schemas require a reason / a valid resolution", () => {
    expect(adminSuspendGroupSchema.safeParse({}).success).toBe(false);
    expect(adminSuspendGroupSchema.safeParse({ reason: "تحويل غير مسموح" }).success).toBe(true);
    expect(adminReviewReportSchema.safeParse({ resolution: "RESOLVED" }).success).toBe(false);
    expect(
      adminReviewReportSchema.safeParse({ resolution: "RESOLVED", reason: "تم التعليق" }).success,
    ).toBe(true);
    expect(
      adminReviewReportSchema.safeParse({ resolution: "IGNORED", reason: "x" }).success,
    ).toBe(false);
  });
});
