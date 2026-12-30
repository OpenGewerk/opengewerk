-- The data access of a tax audit (#345, section 147 (6) AO).
--
-- An audit names the days it looks at and how long the auditor has access.
-- The role Betriebsprüfung reads an open audit and nothing else: the routes
-- it has take the days from this table and not from the request.
--
-- **The businesses that are there** get the role, the owner both rights and
-- the bookkeeping the one to set an audit up. A business without roles is
-- left to the start, which writes all of them.
--
-- **Fits the version before it**, which knows neither table nor role.
CREATE TABLE "tax_audits" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"from_day" date NOT NULL,
	"until_day" date NOT NULL,
	"open_until" date NOT NULL,
	"closed_at" timestamp with time zone,
	"exported_at" timestamp with time zone,
	"exported_by" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "tax_audits_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "tax_audits_in_order" CHECK ("tax_audits"."from_day" <= "tax_audits"."until_day"),
	CONSTRAINT "tax_audits_exported_together" CHECK (("tax_audits"."exported_at" is null) = ("tax_audits"."exported_by" is null))
);
--> statement-breakpoint
ALTER TABLE "tax_audits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tax_audits" ADD CONSTRAINT "tax_audits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tax_audits" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("tax_audits"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tax_audits"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "tax_audits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "tax_audits" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "tax_audits"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "tax_audits"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
CREATE TRIGGER "tax_audits_record_author" BEFORE INSERT ON "tax_audits"
	FOR EACH ROW EXECUTE FUNCTION "record_note_author"();--> statement-breakpoint
ALTER TABLE "tenants" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_append("rights", 'tax_audit.manage')
 WHERE "key" IN ('owner', 'bookkeeping') AND NOT ('tax_audit.manage' = ANY ("rights"));--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_append("rights", 'tax_audit.read')
 WHERE "key" = 'owner' AND NOT ('tax_audit.read' = ANY ("rights"));--> statement-breakpoint
INSERT INTO "tenant_roles" ("tenant_id", "key", "label", "leads", "second_factor", "rights")
SELECT "tenants"."id", 'tax_auditor', 'Betriebsprüfung', false, true, ARRAY['tax_audit.read']::text[]
  FROM "tenants"
 WHERE EXISTS (SELECT 1 FROM "tenant_roles" WHERE "tenant_roles"."tenant_id" = "tenants"."id")
 ORDER BY "tenants"."id"
ON CONFLICT ("tenant_id", "key") DO NOTHING;--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
