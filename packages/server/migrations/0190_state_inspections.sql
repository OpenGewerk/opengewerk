-- The inspections of a state's ordinance at a site (#1293, Feature-Gliederung 3.2).
--
-- **`sites`** gains `federal_state` and `building_kind`: the state the office
-- chose where the postal code does not say it or says the wrong one, and the
-- kind of special building the inspection rules of the states name. Empty for
-- every site there is, which reads its state from the postal code and names no
-- kind.
--
-- **The new table** `site_state_duties`: an inspection the office took over at
-- a site, with what the ordinance said on that day, the day of the last
-- inspection and, optionally, the installation of the same site it hangs on.
-- A deadline of the engine follows each (`state_inspection.recurring`). It
-- goes to no device and so carries no columns of the sync; a row is removed by
-- marking it, and the application may add and change one, never delete it.
-- The keys to the site and the installation are added on a new table, so
-- nothing needs row level security lifted.
--
-- Everything down to the policy comes from the schema; FORCE, the grant and
-- the trigger are written by hand.
--
-- **Fits the version before it**: it reads neither the table nor the two
-- columns, and writes a site without them, which leaves them empty.
CREATE TABLE "site_state_duties" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"site_id" uuid NOT NULL,
	"installation_id" uuid,
	"state" text NOT NULL,
	"rule_key" text NOT NULL,
	"rule_valid_from" date NOT NULL,
	"building_kind" text NOT NULL,
	"system_kind" text NOT NULL,
	"interval_months" integer NOT NULL,
	"interval_from_ordinance" boolean NOT NULL,
	"inspector" text NOT NULL,
	"recurring_by_skilled_person" boolean DEFAULT false NOT NULL,
	"retention_years" integer,
	"source" text NOT NULL,
	"law" text NOT NULL,
	"last_inspected_on" date,
	"taken_over_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "site_state_duties_state" CHECK ("site_state_duties"."state" in ('DE-SH', 'DE-HH', 'DE-NI', 'DE-HB', 'DE-NW', 'DE-HE', 'DE-RP', 'DE-BW', 'DE-BY', 'DE-SL', 'DE-BE', 'DE-BB', 'DE-MV', 'DE-SN', 'DE-ST', 'DE-TH')),
	CONSTRAINT "site_state_duties_building_kind" CHECK ("site_state_duties"."building_kind" in ('high_rise', 'retail', 'assembly', 'hospital', 'care', 'accommodation', 'school', 'garage', 'industrial_hall', 'exhibition', 'escape_stairway', 'special', 'any')),
	CONSTRAINT "site_state_duties_system_kind" CHECK ("site_state_duties"."system_kind" in ('ventilation', 'garage_ventilation', 'co_warning', 'smoke_extraction', 'natural_smoke_extraction', 'pressurisation', 'automatic_extinguishing', 'manual_extinguishing', 'fire_alarm', 'manual_fire_alarm', 'alarm', 'manual_alarm', 'safety_power_supply', 'safety_lighting', 'electrical_installation', 'lightning_protection', 'hold_open_device', 'door_locking', 'sliding_door', 'smoke_curtain', 'fire_door', 'fire_damper', 'portable_extinguisher')),
	CONSTRAINT "site_state_duties_inspector" CHECK ("site_state_duties"."inspector" in ('certified_expert', 'recognised_expert', 'skilled_person')),
	CONSTRAINT "site_state_duties_interval" CHECK ("site_state_duties"."interval_months" between 1 and 240),
	CONSTRAINT "site_state_duties_retention" CHECK ("site_state_duties"."retention_years" is null or "site_state_duties"."retention_years" between 1 and 100),
	CONSTRAINT "site_state_duties_texts_fit" CHECK (char_length("site_state_duties"."rule_key") between 1 and 100
        and char_length("site_state_duties"."source") between 1 and 500
        and char_length("site_state_duties"."law") between 1 and 2000)
);
--> statement-breakpoint
ALTER TABLE "site_state_duties" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "federal_state" text;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "building_kind" text;--> statement-breakpoint
ALTER TABLE "site_state_duties" ADD CONSTRAINT "site_state_duties_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_state_duties" ADD CONSTRAINT "site_state_duties_site_in_tenant" FOREIGN KEY ("tenant_id","site_id") REFERENCES "public"."sites"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_state_duties" ADD CONSTRAINT "site_state_duties_installation_in_tenant" FOREIGN KEY ("tenant_id","installation_id") REFERENCES "public"."installations"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_state_duties_site_idx" ON "site_state_duties" USING btree ("tenant_id","site_id");--> statement-breakpoint
CREATE UNIQUE INDEX "site_state_duties_one_living" ON "site_state_duties" USING btree ("tenant_id","site_id","state","rule_key","system_kind") WHERE "site_state_duties"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_federal_state" CHECK ("sites"."federal_state" is null or "sites"."federal_state" in ('DE-SH', 'DE-HH', 'DE-NI', 'DE-HB', 'DE-NW', 'DE-HE', 'DE-RP', 'DE-BW', 'DE-BY', 'DE-SL', 'DE-BE', 'DE-BB', 'DE-MV', 'DE-SN', 'DE-ST', 'DE-TH'));--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_building_kind" CHECK ("sites"."building_kind" is null or "sites"."building_kind" in ('high_rise', 'retail', 'assembly', 'hospital', 'care', 'accommodation', 'school', 'garage', 'industrial_hall', 'exhibition', 'escape_stairway', 'special'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "site_state_duties" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("site_state_duties"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("site_state_duties"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "site_state_duties" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "site_state_duties" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "site_state_duties"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();
