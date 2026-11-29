/**
 * Participation module — B00: pure capacity helpers only.
 * Reservation commands arrive in B01. Capacity is always re-checked
 * inside the group-locked transaction; these helpers are the pure core.
 */
import { MAX_QUANTITY_PER_GROUP } from "@/shared/money";

/** Effective capacity: the group's maxUnits, or the safety cap. */
export function effectiveMaxUnits(maxUnits: number | null): number {
  return maxUnits ?? MAX_QUANTITY_PER_GROUP;
}

/**
 * Whole-quantity rule: a request is accepted only if the ENTIRE quantity
 * fits. No implicit partial fill. Returns "RESERVED" or "WAITLISTED"
 * (when waitlistIfFull is explicitly true) or "CAPACITY_FULL".
 */
export function capacityDecision(
  reservedUnits: number,
  ownExistingUnits: number,
  requestedQuantity: number,
  maxUnits: number | null,
  waitlistIfFull: boolean,
): "RESERVED" | "WAITLISTED" | "CAPACITY_FULL" {
  const max = effectiveMaxUnits(maxUnits);
  const after = reservedUnits - ownExistingUnits + requestedQuantity;
  if (after <= max) return "RESERVED";
  return waitlistIfFull ? "WAITLISTED" : "CAPACITY_FULL";
}
