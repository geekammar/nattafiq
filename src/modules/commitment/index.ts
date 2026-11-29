/**
 * Commitment module — B00: pure round/confirmation helpers only.
 * Confirmation commands arrive in B02.
 */
export function isRoundOpen(status: string, deadline: Date, now: Date): boolean {
  return status === "OPEN" && deadline.getTime() > now.getTime();
}

/** A confirmation is valid only for the exact current snapshot:
 *  same round, same offer version, same quantity, not invalidated. */
export function isConfirmationCurrent(confirmation: {
  roundId: string;
  offerVersionId: string;
  quantity: number;
  invalidatedAt: Date | null;
}, expected: { roundId: string; offerVersionId: string; quantity: number }): boolean {
  return (
    confirmation.invalidatedAt === null &&
    confirmation.roundId === expected.roundId &&
    confirmation.offerVersionId === expected.offerVersionId &&
    confirmation.quantity === expected.quantity
  );
}
