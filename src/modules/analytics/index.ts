/**
 * Analytics module — B00: server-side event names only.
 * Events are emitted where a business transition happens (B01/B02),
 * deduplicated by dedupe_key, and never carry PII or tokens.
 * share_clicked is intent, not proof of delivery.
 */
export const PRODUCT_EVENTS = [
  "group_created",
  "group_published",
  "group_viewed",
  "share_clicked",
  "join_requested",
  "reservation_created",
  "reservation_cancelled",
  "interest_created",
  "offer_accepted",
  "confirmation_opened",
  "confirmation_completed",
  "threshold_reached",
  "order_recorded",
  "item_received",
  "group_completed",
  "group_closed_with_issues",
  "report_created",
] as const;

export type ProductEventName = (typeof PRODUCT_EVENTS)[number];

/** A "successful group" is one where all selected members confirm
 *  receipt — not merely a filled group. */
export const SUCCESSFUL_GROUP_DEFINITION =
  "all selected members confirm receipt";
