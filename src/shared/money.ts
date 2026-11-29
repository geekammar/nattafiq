/**
 * Money — integer minor units (EGP piasters) only. Never floats.
 *
 * Source: Database Design §6 and Technical Design §5.
 *   total = qty * (unitPrice + extraPerUnit) + extraPerParticipant
 * Caps (PROPOSED DEFAULTS from Database Design §6, not approved market
 * decisions — see docs/CONTRADICTIONS.md C8):
 *   - max 10_000_000_000 minor per operation
 *   - max 1000 units per member, 10000 units per group
 */

export const MAX_MONEY_MINOR = 10_000_000_000n;
export const MAX_QUANTITY_PER_MEMBER = 1000;
export const MAX_QUANTITY_PER_GROUP = 10_000;
export const CURRENCY_EGP = "EGP" as const;

export interface OfferPricing {
  /** Unit price in minor units. null when pricing is ESTIMATE/UNKNOWN. */
  unitPriceMinor: bigint | null;
  extraPerUnitMinor: bigint;
  extraPerParticipantMinor: bigint;
}

export function computeTotal(
  quantity: number,
  pricing: OfferPricing,
): bigint | null {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new RangeError("quantity must be a positive integer");
  }
  if (quantity > MAX_QUANTITY_PER_MEMBER) {
    throw new RangeError(`quantity exceeds per-member cap ${MAX_QUANTITY_PER_MEMBER}`);
  }
  if (pricing.unitPriceMinor === null) return null;
  if (pricing.unitPriceMinor < 0n || pricing.extraPerUnitMinor < 0n || pricing.extraPerParticipantMinor < 0n) {
    throw new RangeError("money values must be non-negative");
  }
  const total =
    BigInt(quantity) * (pricing.unitPriceMinor + pricing.extraPerUnitMinor) +
    pricing.extraPerParticipantMinor;
  if (total > MAX_MONEY_MINOR) {
    throw new RangeError(`total exceeds per-operation cap ${MAX_MONEY_MINOR}`);
  }
  return total;
}

/** JSON-safe representation: money is always a decimal string on the wire. */
export function minorToString(value: bigint): string {
  return value.toString(10);
}

export function minorFromString(value: string): bigint {
  if (!/^\d+$/.test(value)) {
    throw new RangeError("money must be a non-negative integer decimal string");
  }
  const parsed = BigInt(value);
  if (parsed > MAX_MONEY_MINOR) {
    throw new RangeError(`money exceeds per-operation cap ${MAX_MONEY_MINOR}`);
  }
  return parsed;
}

/** Format piasters as EGP for display, e.g. 60000 -> "600.00 ج.م". */
export function formatEgp(minor: bigint): string {
  const whole = minor / 100n;
  const frac = minor % 100n;
  return `${whole.toString()}.${frac.toString().padStart(2, "0")} ج.م`;
}
