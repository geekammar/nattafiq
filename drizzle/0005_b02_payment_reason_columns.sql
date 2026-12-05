ALTER TABLE "external_payment_records" ADD COLUMN "dispute_reason_code" text;--> statement-breakpoint
ALTER TABLE "external_payment_records" ADD COLUMN "resolve_reason" text;--> statement-breakpoint
ALTER TABLE "fulfillment_items" ADD COLUMN "issue_details" text;