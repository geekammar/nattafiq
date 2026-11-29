/**
 * Offers module — B00: pure helpers only. Offer commands arrive in B01.
 * Offer versions are immutable: a change always publishes a new version
 * (version_no + 1); the old version is never edited.
 */
export function nextVersionNo(currentMax: number | null): number {
  return (currentMax ?? 0) + 1;
}

/** A FINAL offer needs a unit price and (for public groups) a recorded
 *  supplier acceptance source before it can be confirmed. */
export function isOfferConfirmable(offer: {
  pricingKind: string;
  unitPriceMinor: bigint | null;
  supplierAcceptanceSource: string | null;
  visibility: string;
}): boolean {
  if (offer.pricingKind !== "FINAL") return false;
  if (offer.unitPriceMinor === null) return false;
  if (offer.visibility === "PUBLIC_LINK" && !offer.supplierAcceptanceSource) return false;
  return true;
}
