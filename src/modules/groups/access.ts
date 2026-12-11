/**
 * Group READ access — B02 repair, workstream 4 (stable group links +
 * membership-aware access).
 *
 * This module is the SINGLE place that decides what an actor may SEE of
 * a group. Both the page (`src/app/g/[slug]/page.tsx`) and the API
 * route (`GET /api/v1/groups/:id`) serve the views resolved here, so
 * the rules can never drift apart again. The public read
 * (`GET /api/v1/groups/public/:slug`, via `getPublicGroupBySlug` in
 * `service.ts`) is the same public projection, resolved with no actor.
 *
 * Read-path row loading / DTO building also lives here (moved from
 * `service.ts`, which re-exports it) so the decision and the DTOs it
 * returns are built from the same queries. The write path stays in
 * `service.ts`. Dependency direction is one-way: `service.ts` imports
 * this module; this module imports nothing from `service.ts` (and
 * nothing from the participation module — the caller's participation
 * loader is injected, see `ParticipationLoader`).
 *
 * DECISION (in order — first match wins; anything else is neutral
 * not-found, i.e. no existence leak):
 *  1. Unknown slug/id -> not-found.
 *  2. Eligible actor (verified, non-suspended, with a user id) who OWNS
 *     the group -> owner view, in ANY lifecycle (incl. DRAFT) and ANY
 *     moderation (incl. SUSPENDED — suspension blocks commercial
 *     writes but preserves historical access, Database Design §4).
 *  3. Eligible actor with membership APPROVED AND an ACTIVE
 *     participation (INTERESTED, RESERVED, WAITLISTED, CONFIRMED or
 *     ORDERED), in any lifecycle EXCEPT DRAFT -> member view (owner projection minus owner extras;
 *     the page keys owner extras off `role`). Membership alone is NOT
 *     enough: a WITHDRAWN member keeps APPROVED membership, but their
 *     participation is terminal, so they no longer see the CURRENT
 *     offer or any future offer version — otherwise withdrawal would
 *     leave indefinite access to unrelated future private offers
 *     (B02c §5 rule 2). Their own history stays reachable through
 *     their own-participation reads (listMyParticipations /
 *     getMyParticipation), which are keyed on the participation row,
 *     not on membership — revocation/withdrawal never breaks them.
 *  4. Eligible actor whose participation is PENDING_APPROVAL (or whose
 *     membership is PENDING with no participation row yet) -> pending
 *     view: ONLY id/slug/lifecycle/moderation/own status. No title, no
 *     offer, no member data, no payment instructions. A REVOKED
 *     membership or a REJECTED participation is NOT pending — it falls
 *     through to the public / not-found branches below. DRAFT is
 *     owner-only here too: a pending row in a draft can only come
 *     from inconsistent data (redeem requires COLLECTING).
 *  5. PUBLIC_LINK + moderation ACTIVE + lifecycle other than DRAFT ->
 *     public view, across COLLECTING, CONFIRMING, ORDERED, FULFILLING
 *     and terminal states (COMPLETED, CLOSED_WITH_ISSUES, CANCELLED,
 *     EXPIRED). Expired/cancelled groups display their status instead
 *     of becoming misleading dead links. Joining is disabled unless the
 *     group is COLLECTING — the page enforces that; the join endpoint
 *     enforces it server-side too.
 *  6. Anything else (private group for a stranger, DRAFT for a
 *     non-owner, SUSPENDED public group, revoked/rejected applicant) ->
 *     not-found. The same neutral shape for every case.
 *
 * SUSPENSION: a suspended account is never eligible — it gets the
 * public view of a public group at most (public content is public)
 * and not-found for private groups. It never gets a member/owner/
 * pending view, and no participation is ever attached for it.
 *
 * MEMBERSHIP SUSPENSION (B02c §5, ADR-005): there is NO
 * membership-level SUSPENDED state, deliberately. Revocation plus
 * re-admission (fresh invitation / re-join) already covers every
 * temporary-removal case, and account suspension (isActorEligible)
 * plus group suspension (moderation) cover the temporary axes; a
 * fourth state would be redundant and every gate would have to treat
 * it exactly like REVOKED for current-offer access anyway. What was
 * missing was not the enum value but (a) an authorized revoke
 * operation with a post-execution guard, (b) the active-participation
 * requirement above, and (c) membership rechecks on protected
 * writes — all three are implemented here / in the services.
 *
 * PRIVACY: no DTO built here contains payment instructions, member
 * identities, or private contact. Payment instructions live only
 * behind their own authorized endpoint. OG metadata is built from the
 * public projection only (see the page); private views get neutral
 * metadata.
 *
 * Money is bigint minor units server-side, decimal strings on the
 * wire. Reads derive expiry via effectiveLifecycle() and NEVER write.
 */
import type { PoolClient } from "pg";
import type { z } from "zod";
import {
  authorizedGroupDetailDtoSchema,
  groupDetailDtoSchema,
  minimalGroupDetailSchema,
  offerDtoSchema,
  participationDtoSchema,
  publicGroupDtoSchema,
  publicGroupViewDtoSchema,
  rosterItemSchema,
  type AuthorizedGroupDetailDto,
  type MinimalGroupDetail,
  type PublicGroupViewDto,
} from "@/shared/contracts";
import { ApiError } from "@/shared/errors";
import { minorToString } from "@/shared/money";
import { effectiveLifecycle, type GroupLifecycle } from "@/shared/transitions";
import { getPool } from "@/infra/db/client";
import type { Actor } from "@/infra/auth/adapter";

/** DTO types are z.infer of the contract schemas (the single source of
 *  truth). Services validate every outgoing DTO by parsing it through
 *  its schema before returning. */
export type GroupDetailDto = z.infer<typeof groupDetailDtoSchema>;
export type PublicGroupDto = z.infer<typeof publicGroupDtoSchema>;
export type ParticipationDto = z.infer<typeof participationDtoSchema>;
export type {
  AuthorizedGroupDetailDto,
  MinimalGroupDetail,
  PublicGroupViewDto,
};

/* ------------------------------------------------------------ row types */

export interface GroupRow {
  id: string;
  owner_id: string;
  public_slug: string;
  intent: string;
  visibility: string;
  payment_policy: string;
  fulfillment_policy: string;
  product_kind: string;
  lifecycle: string;
  moderation: string;
  min_units: number;
  max_units: number | null;
  current_offer_version_id: string | null;
  collection_deadline: Date;
  confirmation_deadline: Date | null;
  fulfillment_due_at: Date | null;
  revision: number;
  created_at: Date;
  updated_at: Date;
}

export interface OfferRow {
  id: string;
  group_id: string;
  version_no: number;
  title: string;
  description: string | null;
  unit_label: string;
  currency: string;
  pricing_kind: string;
  unit_price_minor: bigint | null;
  reference_price_minor: bigint | null;
  extra_per_unit_minor: bigint;
  extra_per_participant_minor: bigint;
  supplier_reference_id: string | null;
  supplier_snapshot: { name?: string; publicReferenceUrl?: string } | null;
  supplier_acceptance_source: string | null;
  supplier_acceptance_at: Date | null;
  delivery_terms: string | null;
  cancellation_terms: string | null;
  created_at: Date;
}

export interface SupplierRow {
  id: string;
  group_id: string;
  name: string;
  public_reference_url: string | null;
}

export type OfferDto = z.infer<typeof offerDtoSchema>;
export type RosterItem = z.infer<typeof rosterItemSchema>;

const GROUP_COLUMNS =
  "id, owner_id, public_slug, intent, visibility, payment_policy, fulfillment_policy, product_kind, lifecycle, moderation, min_units, max_units, current_offer_version_id, collection_deadline, confirmation_deadline, fulfillment_due_at, revision, created_at, updated_at";

const OFFER_COLUMNS =
  "id, group_id, version_no, title, description, unit_label, currency, pricing_kind, unit_price_minor, reference_price_minor, extra_per_unit_minor, extra_per_participant_minor, supplier_reference_id, supplier_snapshot, supplier_acceptance_source, supplier_acceptance_at, delivery_terms, cancellation_terms, created_at";

/* ------------------------------------------------------- shared helpers */

export async function fetchGroupRow(
  client: PoolClient,
  groupId: string,
): Promise<GroupRow | null> {
  const res = await client.query<GroupRow>(
    `SELECT ${GROUP_COLUMNS} FROM groups WHERE id = $1`,
    [groupId],
  );
  return res.rows[0] ?? null;
}

export async function fetchOfferRow(
  client: PoolClient,
  offerId: string,
): Promise<OfferRow | null> {
  const res = await client.query<OfferRow>(
    `SELECT ${OFFER_COLUMNS} FROM offer_versions WHERE id = $1`,
    [offerId],
  );
  return res.rows[0] ?? null;
}

export async function fetchCurrentOffer(
  client: PoolClient,
  group: GroupRow,
): Promise<{ offer: OfferRow | null; supplier: SupplierRow | null }> {
  if (!group.current_offer_version_id) return { offer: null, supplier: null };
  const offer = await fetchOfferRow(client, group.current_offer_version_id);
  if (!offer) return { offer: null, supplier: null };
  let supplier: SupplierRow | null = null;
  if (offer.supplier_reference_id) {
    const res = await client.query<SupplierRow>(
      `SELECT id, group_id, name, public_reference_url FROM supplier_references WHERE id = $1`,
      [offer.supplier_reference_id],
    );
    supplier = res.rows[0] ?? null;
  }
  return { offer, supplier };
}

export function offerDtoFromRow(offer: OfferRow, supplier: SupplierRow | null): OfferDto {
  const snapshot = offer.supplier_snapshot;
  return offerDtoSchema.parse({
    id: offer.id,
    versionNo: offer.version_no,
    title: offer.title,
    description: offer.description,
    unitLabel: offer.unit_label,
    pricingKind: offer.pricing_kind,
    currency: "EGP",
    unitPriceMinor: offer.unit_price_minor === null ? null : minorToString(offer.unit_price_minor),
    referencePriceMinor:
      offer.reference_price_minor === null ? null : minorToString(offer.reference_price_minor),
    extraPerUnitMinor: minorToString(offer.extra_per_unit_minor),
    extraPerParticipantMinor: minorToString(offer.extra_per_participant_minor),
    supplierName: supplier?.name ?? snapshot?.name ?? null,
    supplierReferenceUrl: supplier?.public_reference_url ?? snapshot?.publicReferenceUrl ?? null,
    supplierAcceptanceSource: offer.supplier_acceptance_source,
    supplierAcceptanceAt: offer.supplier_acceptance_at?.toISOString() ?? null,
    deliveryTerms: offer.delivery_terms,
    cancellationTerms: offer.cancellation_terms,
    createdAt: offer.created_at.toISOString(),
  });
}

/** SUM(quantity) over RESERVED/CONFIRMED participations whose acceptance
 *  is the current offer version. Interest / waitlist / pending never count. */
export async function reservedUnits(
  client: PoolClient,
  groupId: string,
  currentOfferVersionId: string | null,
): Promise<number> {
  if (!currentOfferVersionId) return 0;
  const res = await client.query<{ total: string }>(
    `SELECT COALESCE(SUM(quantity), 0) AS total FROM participations
      WHERE group_id = $1 AND state IN ('RESERVED', 'CONFIRMED')
        AND accepted_offer_version_id = $2`,
    [groupId, currentOfferVersionId],
  );
  return Number(res.rows[0].total);
}

/** Distinct participants holding a reservation (units != people). */
export async function reservedParticipantCount(
  client: PoolClient,
  groupId: string,
  currentOfferVersionId: string | null,
): Promise<number> {
  if (!currentOfferVersionId) return 0;
  const res = await client.query<{ n: string }>(
    `SELECT COUNT(DISTINCT user_id) AS n FROM participations
      WHERE group_id = $1 AND state IN ('RESERVED', 'CONFIRMED')
        AND accepted_offer_version_id = $2`,
    [groupId, currentOfferVersionId],
  );
  return Number(res.rows[0].n);
}

/**
 * Executed-order totals (B02 final closure, §4). Once a group is
 * executed, its participations move to ORDERED / NOT_SELECTED, so the
 * live reservation counts above read 0 — a misleading zero on an
 * ORDERED / FULFILLING / COMPLETED group. The executed order is the
 * authoritative historical quantity: its frozen quantity_total and
 * its fulfillment-item count (one item per selected participant).
 * Returns null when the group was never executed.
 */
export async function executedOrderTotals(
  client: PoolClient,
  groupId: string,
): Promise<{ quantityTotal: number; participantCount: number } | null> {
  const res = await client.query<{ quantity_total: number; n: string }>(
    `SELECT o.quantity_total, COUNT(fi.id) AS n
       FROM fulfillment_orders o
       LEFT JOIN fulfillment_items fi ON fi.order_id = o.id
      WHERE o.group_id = $1
      GROUP BY o.id, o.quantity_total`,
    [groupId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return { quantityTotal: row.quantity_total, participantCount: Number(row.n) };
}

/** The units + participant counts a group display shows. Before
 *  execution these are the live reservation counts; after execution
 *  they are the frozen order totals (see executedOrderTotals). */
async function displayCounts(
  client: PoolClient,
  groupId: string,
  currentOfferVersionId: string | null,
): Promise<{ reservedUnits: number; participantCount: number }> {
  const order = await executedOrderTotals(client, groupId);
  if (order) {
    return { reservedUnits: order.quantityTotal, participantCount: order.participantCount };
  }
  return {
    reservedUnits: await reservedUnits(client, groupId, currentOfferVersionId),
    participantCount: await reservedParticipantCount(client, groupId, currentOfferVersionId),
  };
}

/** Authorized group detail DTO. `now` drives effectiveLifecycle() —
 *  reads derive expiry and never write. */
export async function buildGroupDetail(
  client: PoolClient,
  group: GroupRow,
  now: Date,
): Promise<GroupDetailDto> {
  const { offer, supplier } = await fetchCurrentOffer(client, group);
  const { reservedUnits: reserved, participantCount } = await displayCounts(
    client,
    group.id,
    group.current_offer_version_id,
  );
  return groupDetailDtoSchema.parse({
    id: group.id,
    slug: group.public_slug,
    ownerId: group.owner_id,
    intent: group.intent,
    visibility: group.visibility,
    paymentPolicy: group.payment_policy,
    fulfillmentPolicy: group.fulfillment_policy,
    productKind: group.product_kind,
    lifecycle: effectiveLifecycle(
      group.lifecycle as GroupLifecycle,
      group.collection_deadline,
      group.confirmation_deadline,
      now,
    ),
    moderation: group.moderation,
    minUnits: group.min_units,
    maxUnits: group.max_units,
    reservedUnits: reserved,
    participantCount,
    currentOfferVersionId: group.current_offer_version_id,
    currentOffer: offer ? offerDtoFromRow(offer, supplier) : null,
    collectionDeadline: group.collection_deadline.toISOString(),
    confirmationDeadline: group.confirmation_deadline?.toISOString() ?? null,
    fulfillmentDueAt: group.fulfillment_due_at?.toISOString() ?? null,
    revision: group.revision,
    createdAt: group.created_at.toISOString(),
    updatedAt: group.updated_at.toISOString(),
  });
}

/** Public-safe projection of a published group. The caller must already
 *  have decided the group is publicly viewable (PUBLIC_LINK + ACTIVE +
 *  not DRAFT); this builder only shapes the DTO. */
export async function buildPublicGroupDto(
  client: PoolClient,
  group: GroupRow,
  now: Date,
): Promise<PublicGroupDto> {
  const effective = effectiveLifecycle(
    group.lifecycle as GroupLifecycle,
    group.collection_deadline,
    group.confirmation_deadline,
    now,
  );
  const { offer } = await fetchCurrentOffer(client, group);
  if (!offer) {
    throw new ApiError("NOT_FOUND", "Group not found");
  }
  const { reservedUnits: reserved, participantCount } = await displayCounts(
    client,
    group.id,
    group.current_offer_version_id,
  );
  return publicGroupDtoSchema.parse({
    id: group.id,
    currentOfferVersionId: group.current_offer_version_id,
    slug: group.public_slug,
    title: offer.title,
    ...(offer.description ? { description: offer.description } : {}),
    pricingKind: offer.pricing_kind,
    unitPriceMinor:
      offer.unit_price_minor === null ? null : minorToString(offer.unit_price_minor),
    extraPerUnitMinor: minorToString(offer.extra_per_unit_minor),
    extraPerParticipantMinor: minorToString(offer.extra_per_participant_minor),
    referencePriceMinor:
      offer.reference_price_minor === null ? null : minorToString(offer.reference_price_minor),
    currency: "EGP",
    minUnits: group.min_units,
    maxUnits: group.max_units,
    reservedUnits: reserved,
    participantCount,
    lifecycle: effective,
    collectionDeadline: group.collection_deadline.toISOString(),
    paymentPolicy: group.payment_policy,
    fulfillmentPolicy: group.fulfillment_policy,
    ...(offer.supplier_acceptance_source
      ? { supplierAcceptanceSource: offer.supplier_acceptance_source }
      : {}),
    // Commercial terms are part of the public offer: guests must see
    // them before login (frictionless auth), exactly as the
    // authorized view already does.
    deliveryTerms: offer.delivery_terms,
    cancellationTerms: offer.cancellation_terms,
  });
}

/* ------------------------------------------------------------ the views */

/**
 * Loads the actor's OWN participation for a group, when the caller can
 * provide one. Injected (rather than imported) so this module stays
 * free of the participation service — the page and the API route pass
 * `getMyParticipationForGroup` from `@/modules/participation/service`.
 * Only ever called for eligible actors; it must return null (never
 * another participant's row) when the actor holds no participation.
 */
export type ParticipationLoader = (
  actor: Actor,
  groupId: string,
) => Promise<ParticipationDto | null>;

/** One role-scoped view of a group. Exactly one shape per audience;
 *  the page and the API route render/return the shape they are given. */
export type GroupView =
  | { kind: "public"; group: PublicGroupViewDto }
  | { kind: "owner"; group: AuthorizedGroupDetailDto }
  | { kind: "member"; group: AuthorizedGroupDetailDto }
  | { kind: "pending"; detail: MinimalGroupDetail }
  | { kind: "not-found" };

/** Eligible for member/owner/pending views: a verified, non-suspended
 *  account with a local user id. Guests, unverified accounts, and
 *  suspended accounts are never eligible — they see the public view of
 *  a public group at most, and not-found otherwise. */
export function isActorEligible(
  actor: Actor | null | undefined,
): actor is Actor & { userId: string } {
  return Boolean(actor?.userId && actor.verified && !actor.suspended);
}

/**
 * Participation states that carry CURRENT-offer access (B02c §5 rule
 * 2). Terminal states — WITHDRAWN, REJECTED, EXPIRED, CANCELLED,
 * NOT_SELECTED — never do: a member in one of those states keeps
 * their own history (their participation row, confirmations, orders,
 * payment records) but sees no current or future offer of the group.
 * ORDERED is active: an executed member must keep access to the
 * executed offer, payment instructions and fulfillment until the
 * order is settled.
 */
export const ACTIVE_PARTICIPATION_STATES = [
  "INTERESTED",
  "RESERVED",
  "WAITLISTED",
  "CONFIRMED",
  "ORDERED",
] as const;

export function isActiveParticipationState(state: string | null): boolean {
  return (
    state !== null &&
    (ACTIVE_PARTICIPATION_STATES as readonly string[]).includes(state)
  );
}

/**
 * Membership recheck for protected participant writes (B02c §5 rule
 * 7): inside the group-locked transaction, the actor's membership
 * must be APPROVED right now — a membership revoked (or never
 * granted) since the page loaded must not authorize a join, an
 * acceptance, an amendment or a confirmation. Neutral NOT_FOUND, like
 * every other membership gate: a revoked member learns nothing about
 * the group from the failure.
 *
 * Deliberately NOT used for post-execution obligation/dispute
 * actions (payment reports, receipt confirmation, issue reporting,
 * payment-instruction reads of an ORDERED member): those are
 * authorized by the executed ORDERED participation itself, because
 * rule 4 requires them to survive — and the authorized revoke
 * operation is refused once execution exists, so the two rules
 * compose instead of conflicting.
 */
export async function requireActiveMembership(
  client: PoolClient,
  groupId: string,
  userId: string,
): Promise<void> {
  const res = await client.query<{ status: string }>(
    `SELECT status FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
    [groupId, userId],
  );
  if (res.rows[0]?.status !== "APPROVED") {
    throw new ApiError("NOT_FOUND", "Group not found");
  }
}

async function loadMyParticipation(
  actor: Actor,
  groupId: string,
  loadParticipation: ParticipationLoader | undefined,
): Promise<ParticipationDto | null> {
  if (!loadParticipation) return null;
  return loadParticipation(actor, groupId);
}

/** The access decision over an already-loaded group row. Pure except
 *  for the membership/participation lookups and the injected
 *  participation loader. */
export async function resolveGroupView(
  client: PoolClient,
  group: GroupRow,
  actor: Actor | null | undefined,
  loadParticipation?: ParticipationLoader,
): Promise<GroupView> {
  const now = new Date();
  const effective = effectiveLifecycle(
    group.lifecycle as GroupLifecycle,
    group.collection_deadline,
    group.confirmation_deadline,
    now,
  );
  const eligible = isActorEligible(actor);

  // (2) Owner — any lifecycle, any moderation.
  if (eligible && group.owner_id === actor.userId) {
    const detail = await buildGroupDetail(client, group, now);
    const myParticipation = await loadMyParticipation(actor, group.id, loadParticipation);
    return {
      kind: "owner",
      group: authorizedGroupDetailDtoSchema.parse({
        ...detail,
        role: "OWNER",
        myParticipation,
      }),
    };
  }

  let membership: string | null = null;
  let participationState: string | null = null;
  if (eligible) {
    const membershipRes = await client.query<{ status: string }>(
      `SELECT status FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
      [group.id, actor.userId],
    );
    membership = membershipRes.rows[0]?.status ?? null;
    const participationRes = await client.query<{ state: string }>(
      `SELECT state FROM participations WHERE group_id = $1 AND user_id = $2`,
      [group.id, actor.userId],
    );
    participationState = participationRes.rows[0]?.state ?? null;
  }

  // (3) Approved member with an ACTIVE participation — any
  // lifecycle EXCEPT DRAFT, any moderation. Membership alone is not
  // enough (B02c §5 rule 2): a withdrawn / terminal member keeps
  // APPROVED membership but no longer sees the current offer. And a
  // DRAFT is owner-only by definition (rule 8): no join path exists
  // while DRAFT, so an approved member in a draft can only come from
  // inconsistent data — the read fails closed instead of surfacing it.
  if (
    eligible &&
    group.lifecycle !== "DRAFT" &&
    membership === "APPROVED" &&
    isActiveParticipationState(participationState)
  ) {
    const detail = await buildGroupDetail(client, group, now);
    const myParticipation = await loadMyParticipation(actor, group.id, loadParticipation);
    return {
      kind: "member",
      group: authorizedGroupDetailDtoSchema.parse({
        ...detail,
        role: "PARTICIPANT",
        myParticipation,
      }),
    };
  }

  // (4) Pending applicant — minimal shape only. A revoked membership
  // or a rejected participation is NOT pending: it falls through.
  // DRAFT is owner-only (rule 8): a pending row in a draft can only
  // come from inconsistent data (redeem requires COLLECTING).
  if (
    eligible &&
    group.lifecycle !== "DRAFT" &&
    membership !== "REVOKED" &&
    participationState !== "REJECTED" &&
    (participationState === "PENDING_APPROVAL" ||
      (membership === "PENDING" && participationState === null))
  ) {
    return {
      kind: "pending",
      detail: minimalGroupDetailSchema.parse({
        id: group.id,
        slug: group.public_slug,
        lifecycle: effective,
        moderation: group.moderation,
        myParticipationState: participationState ?? "PENDING_APPROVAL",
      }),
    };
  }

  // (5) Public group, published and active — every lifecycle except DRAFT.
  if (
    group.visibility === "PUBLIC_LINK" &&
    group.moderation === "ACTIVE" &&
    group.lifecycle !== "DRAFT"
  ) {
    const pub = await buildPublicGroupDto(client, group, now);
    const myParticipation =
      eligible && loadParticipation
        ? await loadParticipation(actor, group.id)
        : null;
    return {
      kind: "public",
      group: publicGroupViewDtoSchema.parse({ ...pub, myParticipation }),
    };
  }

  // (6) Neutral not-found: private for a stranger, draft for a
  // non-owner, suspended public group, revoked/rejected applicant,
  // withdrawn/terminal member on a private group.
  return { kind: "not-found" };
}

async function fetchGroupBySlug(
  client: PoolClient,
  slug: string,
): Promise<GroupRow | null> {
  const res = await client.query<GroupRow>(
    `SELECT ${GROUP_COLUMNS} FROM groups WHERE public_slug = $1`,
    [slug],
  );
  return res.rows[0] ?? null;
}

/** Resolve the role-scoped view of a group by its public slug — the
 *  entry point for /g/[slug] and the public API. */
export async function getGroupViewBySlug(
  slug: string,
  actor: Actor | null | undefined,
  loadParticipation?: ParticipationLoader,
): Promise<GroupView> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupBySlug(client, slug);
    if (!group) return { kind: "not-found" };
    return resolveGroupView(client, group, actor, loadParticipation);
  } finally {
    client.release();
  }
}

/** Resolve the role-scoped view of a group by id — the entry point for
 *  GET /api/v1/groups/:id. */
export async function getGroupViewById(
  groupId: string,
  actor: Actor | null | undefined,
  loadParticipation?: ParticipationLoader,
): Promise<GroupView> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    const group = await fetchGroupRow(client, groupId);
    if (!group) return { kind: "not-found" };
    return resolveGroupView(client, group, actor, loadParticipation);
  } finally {
    client.release();
  }
}

/** The public projection for a slug, or null — the unauthenticated
 *  public read (GET /api/v1/groups/public/:slug). Kept as a thin
 *  wrapper so the public endpoint does not need an actor. */
export async function getPublicGroupProjection(
  slug: string,
): Promise<PublicGroupDto | null> {
  const view = await getGroupViewBySlug(slug, null);
  if (view.kind !== "public") return null;
  const { myParticipation: _mine, ...pub } = view.group;
  void _mine; // stripped: the public projection carries no participation.
  return publicGroupDtoSchema.parse(pub);
}
