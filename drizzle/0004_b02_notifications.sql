CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"event_type" text NOT NULL,
	"group_id" uuid,
	"participation_id" uuid,
	"dedupe_key" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"deep_link" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_dedupe_key_unique" ON "notifications" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "notifications_user_created_idx" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_endpoint_unique" ON "push_subscriptions" USING btree ("endpoint");--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_idx" ON "push_subscriptions" USING btree ("user_id");--> statement-breakpoint
DO $$
BEGIN
  -- The migrator owns the tables it creates, so it can grant. These
  -- grants give the runtime role DML on the two new B02 tables, so B02
  -- never needs the manual SQL-Editor grant step B00 needed for its
  -- tables. In CI the role does not exist, so the grant is conditional
  -- (checked via pg_roles) and the migration stays self-sufficient.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nattafiq_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."notifications" TO "nattafiq_app";
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."push_subscriptions" TO "nattafiq_app";
  END IF;
END
$$;
