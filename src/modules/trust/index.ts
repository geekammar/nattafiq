/**
 * Trust & safety module — B00: report taxonomy only.
 * Report/moderation commands arrive in B01/B02.
 */
export const REPORT_REASON_CODES = [
  "UNALLOWED_PAYMENT_REQUEST",
  "FAKE_OFFER",
  "TERMS_CHANGED",
  "NOT_DELIVERED",
  "PROHIBITED_CONTENT",
  "SPAM",
  "OTHER",
] as const;

export type ReportReasonCode = (typeof REPORT_REASON_CODES)[number];

/** A suspended group still allows: reading one's own agreement, reporting,
 *  and recording receipt of a prior order. It blocks commercial writes. */
export const SUSPENDED_GROUP_ALLOWED_ACTIONS = [
  "read_own_agreement",
  "submit_report",
  "record_receipt",
] as const;
