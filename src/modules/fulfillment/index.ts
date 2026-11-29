/**
 * Fulfillment module — B00: pure completion derivation only.
 * Fulfillment commands arrive in B02. Group completion is derived
 * transactionally after item outcomes — never stored as a guess.
 */
import type { FulfillmentItemState } from "@/shared/transitions";

/** All items RECEIVED -> COMPLETED. All items terminal with at least one
 *  FAILED -> CLOSED_WITH_ISSUES. Otherwise the group is not complete. */
export function deriveGroupCompletion(
  itemStates: readonly FulfillmentItemState[],
): "COMPLETED" | "CLOSED_WITH_ISSUES" | null {
  if (itemStates.length === 0) return null;
  if (itemStates.every((s) => s === "RECEIVED")) return "COMPLETED";
  const terminal: FulfillmentItemState[] = ["RECEIVED", "FAILED"];
  if (
    itemStates.every((s) => terminal.includes(s)) &&
    itemStates.some((s) => s === "FAILED")
  ) {
    return "CLOSED_WITH_ISSUES";
  }
  return null;
}
