-- The documentation of the procedures (#346, GoBD marginals 151 to 155): what
-- the business wrote itself, one row, and the versions made of it and of the
-- settings, one row each.
--
-- **A version stays as it was written**: an audit asks how things were done
-- then. The application may neither change nor delete one, and a trigger
-- refuses whoever could.
--
-- **The businesses that are there** get their first version with the first
-- comparison after the start.
--
-- **Fits the version before it**, which knows neither table.
CREATE TABLE "procedure_notes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"paper" text,
	"controls" text,
	"outside" text,
	"operation" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "procedure_notes_once" UNIQUE("tenant_id")
);
--> statement-breakpoint
ALTER TABLE "procedure_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "procedure_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"content" text NOT NULL,
	"business" text NOT NULL,
	"changed" text[] NOT NULL,
	"program" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "procedure_versions_number" UNIQUE("tenant_id","number"),
	CONSTRAINT "procedure_versions_number_counts" CHECK ("procedure_versions"."number" > 0)
);
--> statement-breakpoint
ALTER TABLE "procedure_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "procedure_notes" ADD CONSTRAINT "procedure_notes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "procedure_versions" ADD CONSTRAINT "procedure_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "procedure_notes" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("procedure_notes"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("procedure_notes"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "procedure_versions" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("procedure_versions"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("procedure_versions"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "procedure_notes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "procedure_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "procedure_notes" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT ON "procedure_versions" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "procedure_notes"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "procedure_versions"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE FUNCTION "procedure_version_stays_as_written"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION 'Eine Fassung der Verfahrensdokumentation wird weder geändert noch gelöscht.'
		USING ERRCODE = 'OG001';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "procedure_versions_stay_as_written" BEFORE UPDATE OR DELETE ON "procedure_versions"
	FOR EACH ROW EXECUTE FUNCTION "procedure_version_stays_as_written"();
