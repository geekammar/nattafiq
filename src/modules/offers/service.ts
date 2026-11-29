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
  insertOfferVersion,
  insertSupplierReference,
  offerDtoFromRow,
  requireOwner,
  withGroupLockChecked,
  type GroupRow,
  type OfferRow,
} from "@/modules/groups/service";
import { canonicalBodyHash, checkIdempotency, recordIdempotency } from "@/infra/idempotency";
import { writeAudit } from "@/infra/audit";
import { requireVerifiedActor, type Actor } from "@/infra/auth/adapter";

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
    if (!["DRAFT", "COLLECTING"].includes(group.lifecycle)) {
      throw new ApiError("INVALID_STATE", "Offers can only change before execution");
    }
    assertGroupWritable(group, locked.now);
    if (group.intent === "KNOWN_OFFER" && body.offer.pricingKind !== "FINAL") {
      throw new ApiError("POLICY_DISABLED", "A known offer requires a FINAL price");
    }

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

    // Invalidate old acceptances: participants RESERVED/CONFIRMED on the
    // old version return to INTERESTED and must re-accept. WAITLISTED
    // participants stay waitlisted (they never held a reservation).
    if (oldOfferVersionId) {
      await client.query(
        `UPDATE participations
            SET state = 'INTERESTED', accepted_offer_version_id = NULL, accepted_at = NULL,
                updated_at = $2
          WHERE group_id = $1 AND state IN ('RESERVED', 'CONFIRMED')
            AND accepted_offer_version_id = $3`,
        [groupId, locked.now, oldOfferVersionId],
      );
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
