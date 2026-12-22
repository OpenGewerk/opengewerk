-- What the business pays on top of the wage, and the nights its people spent
-- away (opengewerk#347): twelve settings and one small table, written by
-- whoever keeps absences and gone with the year of the person they are in.
--
-- **Fits the version before it**, which reads neither the settings nor the
-- table.
--
-- PostgreSQL cannot take a value of an enum back, so its rollback keeps the
-- twelve; IF NOT EXISTS lets this migration run again after it.
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.night_basis_points';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.night_late_basis_points';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.sunday_basis_points';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.holiday_basis_points';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.high_holiday_basis_points';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.emergency_basis_points';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.night_from_minute';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.night_until_minute';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.only_highest';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.eves';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.away_day_cents';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'wage.away_night_cents';--> statement-breakpoint
CREATE TABLE "nights_away" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"night_of" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "nights_away_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "nights_away" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "nights_away" ADD CONSTRAINT "nights_away_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nights_away" ADD CONSTRAINT "nights_away_of_somebody_here" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "nights_away_once" ON "nights_away" USING btree ("tenant_id","person_id","night_of");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "nights_away" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("nights_away"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("nights_away"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "nights_away" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "nights_away" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "nights_away"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "nights_away"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();
