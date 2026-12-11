/**
 * Offers service — B01 commerce core (workstream A).
 *
 * Offer versions are immutable: a change always publishes a new version
 * (version_no + 1); the old version is never edited — not even a draft
 * edit (the 0003 trigger rejects UPDATE/DELETE on offer_versions).
 * Publishing a new version resets RESERVED/CONFIRMED participants on
 * the old version to INTERESTED with their acceptance cleared: they
 * must re-accept the new terms.
 */
import type { z } from "zod";
import { type newOfferSchema } from "@/shared/contracts";
import type { OfferDto } from "@/modules/groups/service";
import { ApiError } from "@/shared/errors";
import {
  assertGroupWritable,
  checkRevision,
  expireGroupIfDue,
  fetchCurrentOffer,
  fetchGroupRow,
  fetchOpenRound,
  insertOfferVersion,
  insertSupplierReference,
  invalidateRound,
  offerDtoFromRow,
  requireOwner,
  withGroupLockChecked,
  type GroupRow,
  type OfferRow,
} from "@/modules/groups/service";
import { canonicalBodyHash, checkIdempotency, recordIdempotency } from "@/infra/idempotency";
import { writeAudit } from "@/infra/audit";
import { requireVerifiedActor, type Actor } from "@/infra/auth/adapter";
import { createNotificationInTx } from "@/modules/notifications/service";
import { groupDeepLink } from "@/modules/notifications/index";

type NewOfferBody = z.infer<typeof newOfferSchema>;

export async function publishOffer(
  actor: Actor,
  groupId: string,
  body: NewOfferBody,
  key: string,
): Promise<OfferDto> {
  const verified = requireVerifiedActor(actor);
  const actorId = verified.userId as string;
  await expireGroupIfDue(groupId);
  const requestHash = canonicalBodyHash(body);
  return withGroupLockChecked(groupId, async (client, locked) => {
    const group = (await fetchGroupRow(client, groupId)) as GroupRow;
    requireOwner(group, verified);
    const idem = await checkIdempotency(client, {
      actorId,
      command: `offers.publish:${groupId}`,
      key,
      requestHash,
    });
    if (idem.kind === "replay" && idem.resultResourceId) {
      const offerRes = await client.query<OfferRow>(
        `SELECT id, group_id, version_no, title, description, unit_label, currency, pricing_kind,
                unit_price_minor, reference_price_minor, extra_per_unit_minor, extra_per_participant_minor,
                supplier_reference_id, supplier_snapshot, supplier_acceptance_source, supplier_acceptance_at,
                delivery_terms, cancellation_terms, created_at
           FROM offer_versions WHERE id = $1`,
        [idem.resultResourceId],
      );
      const offer = offerRes.rows[0];
      if (offer) return offerDtoFromRow(offer, null);
    }
    checkRevision(group, body.expectedRevision);
    if (!["DRAFT", "COLLECTING", "CONFIRMING"].includes(group.lifecycle)) {
      throw new ApiError("INVALID_STATE", "Offers can only change before execution");
    }
    assertGroupWritable(group, locked.now);
    if (group.intent === "KNOWN_OFFER" && body.offer.pricingKind !== "FINAL") {
      throw new ApiError("POLICY_DISABLED", "A known offer requires a FINAL price");
    }
    // B02: a material change during CONFIRMING invalidates the open
    // round (SUPERSEDED) and returns the group to COLLECTING — the
    // frozen terms no longer exist, so nobody can confirm or execute
    // against them. The round's confirmations are invalidated with it
    // (history preserved, invalidated_at set, never deleted).
    const wasConfirming = group.lifecycle === "CONFIRMING";

    const oldOfferVersionId = group.current_offer_version_id;
    let supplierRefId: string | null = null;
    if (body.supplierReference) {
      const ref = await insertSupplierReference(client, groupId, body.supplierReference);
      supplierRefId = ref.id;
    }
    const maxRes = await client.query<{ m: number | null }>(
      `SELECT MAX(version_no) AS m FROM offer_versions WHERE group_id = $1`,
      [groupId],
    );
    const effectiveOffer = body.supplierReference
      ? { ...body.offer, supplierName: body.supplierReference.name }
      : body.offer;
    const offerRow = await insertOfferVersion(
      client,
      groupId,
      actorId,
      effectiveOffer,
      (maxRes.rows[0].m ?? 0) + 1,
      supplierRefId,
    );

    await client.query(
      `UPDATE groups SET current_offer_version_id = $1, revision = revision + 1, updated_at = $3 WHERE id = $2`,
      [offerRow.id, groupId, locked.now],
    );

    if (wasConfirming) {
      const round = await fetchOpenRound(client, groupId);
      if (round) await invalidateRound(client, round.id, "SUPERSEDED", locked.now);
      await client.query(
        `UPDATE groups SET lifecycle = 'COLLECTING', confirmation_deadline = NULL, updated_at = $2 WHERE id = $1`,
        [groupId, locked.now],
      );
    }

    // Invalidate old acceptances: participants RESERVED/CONFIRMED on the
    // old version return to INTERESTED and must re-accept. WAITLISTED
    // participants stay waitlisted (they never held a reservation).
    // Capture the affected members FIRST — the UPDATE below clears the
    // state that identifies them. Their live confirmations (if any —
    // CONFIRMED rows from an open round) are invalidated first, while
    // the old acceptance is still identifiable; history is preserved,
    // never deleted.
    const affected = oldOfferVersionId
      ? await client.query<{ user_id: string; id: string }>(
          `SELECT user_id, id FROM participations
            WHERE group_id = $1 AND state IN ('RESERVED', 'CONFIRMED')
              AND accepted_offer_version_id = $2`,
          [groupId, oldOfferVersionId],
        )
      : { rows: [] as Array<{ user_id: string; id: string }> };
    if (oldOfferVersionId) {
      await client.query(
        `UPDATE confirmations SET invalidated_at = $2
          WHERE group_id = $1 AND invalidated_at IS NULL
            AND participation_id IN (
              SELECT id FROM participations
               WHERE group_id = $1 AND state IN ('RESERVED', 'CONFIRMED')
                 AND accepted_offer_version_id = $3
            )`,
        [groupId, locked.now, oldOfferVersionId],
      );
      await client.query(
        `UPDATE participations
            SET state = 'INTERESTED', accepted_offer_version_id = NULL, accepted_at = NULL,
                updated_at = $2
          WHERE group_id = $1 AND state IN ('RESERVED', 'CONFIRMED')
            AND accepted_offer_version_id = $3`,
        [groupId, locked.now, oldOfferVersionId],
      );
    }
    // Outbox (same transaction): every affected member is notified once
    // that the offer changed (FINAL when the new offer is FINAL, so the
    // member knows it is now confirmable). Dedupe key is per user +
    // offer version.
    for (const row of affected.rows) {
      await createNotificationInTx(client, {
        userId: row.user_id,
        eventType: body.offer.pricingKind === "FINAL" ? "FINAL_OFFER_AVAILABLE" : "OFFER_CHANGED",
        entityId: offerRow.id,
        groupId,
        participationId: row.id,
        deepLink: groupDeepLink(group.public_slug),
      });
    }

    await writeAudit(client, {
      groupId,
      actorId,
      action: "offer_published",
      entityType: "offer_version",
      entityId: offerRow.id,
      safeAfter: { versionNo: offerRow.version_no, pricingKind: offerRow.pricing_kind },
    });
    // No product event: offer changes are not in the product-event list.
    await recordIdempotency(client, {
      actorId,
      command: `offers.publish:${groupId}`,
      key,
      requestHash,
      resultCode: "201",
      resultResourceId: offerRow.id,
    });

    // Rebuild the DTO from the stored row (also keeps the replay path honest).
    const updatedGroup = (await fetchGroupRow(client, groupId)) as GroupRow;
    const { supplier } = await fetchCurrentOffer(client, updatedGroup);
    return offerDtoFromRow(offerRow, supplier);
  });
}
