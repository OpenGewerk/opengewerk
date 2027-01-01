-- Takes back 0114 (#303). Appliances and their test protocols are records a
-- business keeps, and a signed protocol is evidence: this rollback deletes
-- none of them. While there is one, it stops, the way the rollback of 0034
-- stops at a line it would have to change. Which they are, this shows:
--
--   select id, site_id, designation from appliances;
--   select id, appliance_id, status from form_records where appliance_id is not null;
--
-- The owner sees no row of a table under FORCE, so the check looks past the
-- policy, and in one statement with switching it off and on again: if the
-- check stops, nothing of it stays changed. The three units go from
-- `rule_unit`, where no setting of a business carries one.
DO $$
BEGIN
	ALTER TABLE "appliances" NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE "form_records" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "appliances")
		OR EXISTS (SELECT 1 FROM "form_records" WHERE "appliance_id" IS NOT NULL) THEN
		RAISE EXCEPTION 'Es gibt Geräte oder Prüfprotokolle an Geräten (#303). Die Rücknahme von 0114 löscht keine Nachweise und bricht deshalb ab; wer sie trotzdem braucht, sichert die Datenbank und entfernt die Geräte und ihre Protokolle vorher selbst. Welche es sind, zeigen die Abfragen in der Rücknahme von 0114.';
	END IF;

	ALTER TABLE "form_records" FORCE ROW LEVEL SECURITY;
END
$$;--> statement-breakpoint
ALTER TABLE "form_records" DROP CONSTRAINT "form_records_one_subject";--> statement-breakpoint
ALTER TABLE "form_records" DROP CONSTRAINT "form_records_appliance_in_tenant";--> statement-breakpoint
DROP INDEX "form_records_appliance_idx";--> statement-breakpoint
ALTER TABLE "form_records" DROP COLUMN "appliance_id";--> statement-breakpoint
ALTER TABLE "form_records" ALTER COLUMN "installation_id" SET NOT NULL;--> statement-breakpoint
DROP TABLE "appliances";--> statement-breakpoint
DROP TYPE "public"."appliance_mobility";--> statement-breakpoint
DROP TYPE "public"."appliance_protection_class";--> statement-breakpoint

-- The type is made anew without what 0114 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TYPE "public"."rule_unit" RENAME TO "rule_unit_before";--> statement-breakpoint
CREATE TYPE "public"."rule_unit" AS ENUM('basis_points', 'cents', 'days', 'flag', 'minutes', 'years', 'kiloohms', 'milliseconds', 'volts', 'factor', 'months', 'decidegrees_celsius', 'kilowatts', 'kilograms_co2e', 'tonnes_co2e', 'count_per_100_ml', 'month_day', 'days_from_easter', 'kilograms', 'wednesday_before');--> statement-breakpoint
ALTER TABLE "tenant_parameters" ALTER COLUMN "unit" TYPE "public"."rule_unit" USING "unit"::text::"public"."rule_unit";--> statement-breakpoint
DROP TYPE "public"."rule_unit_before";--> statement-breakpoint
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."rule_unit" OWNER TO %I', owner);
END
$$;
