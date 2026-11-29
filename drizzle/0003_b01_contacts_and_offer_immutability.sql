ALTER TABLE "supplier_references" ADD COLUMN "private_contact_key_version" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "contact_private_key_version" integer;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."prevent_offer_version_mutation"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'offer_versions are immutable: publish a new version instead' USING ERRCODE = 'check_violation';
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "offer_versions_immutable" BEFORE UPDATE OR DELETE ON "public"."offer_versions" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_offer_version_mutation"();
--> statement-breakpoint
DO $$
BEGIN
  -- The migrator owns the tables it creates, so it can grant. 0003
  -- creates no NEW tables or sequences; these re-assert the runtime
  -- role's DML on the two tables this migration touches, so B01 never
  -- needs the manual SQL-Editor grant step B00 needed for its tables.
  -- In CI the role does not exist, so the grant is conditional
  -- (checked via pg_roles) and the migration stays self-sufficient.
  -- The trigger function needs no grant: EXECUTE on functions is
  -- PUBLIC by default and triggers fire in the caller's context.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nattafiq_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."users" TO "nattafiq_app";
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."supplier_references" TO "nattafiq_app";
  END IF;
END
$$;
