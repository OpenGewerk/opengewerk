-- Takes back 0110 (#288). The absences, the days of leave of a year and the
-- holiday settings go, with their two types; the value `wednesday_before`
-- goes from `rule_unit`, where no setting of a business carries it. The right
-- "Abwesenheiten pflegen" stays in the roles that have it, where it asks for
-- nothing any more.
DROP TABLE "absences";--> statement-breakpoint
DROP TABLE "leave_entitlements";--> statement-breakpoint
DROP TABLE "holiday_settings";--> statement-breakpoint
DROP TYPE "public"."absence_kind";--> statement-breakpoint
DROP TYPE "public"."absence_state";--> statement-breakpoint

-- The type is made anew without what 0110 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TYPE "public"."rule_unit" RENAME TO "rule_unit_before";--> statement-breakpoint
CREATE TYPE "public"."rule_unit" AS ENUM('basis_points', 'cents', 'days', 'flag', 'minutes', 'years', 'kiloohms', 'milliseconds', 'volts', 'factor', 'months', 'decidegrees_celsius', 'kilowatts', 'kilograms_co2e', 'tonnes_co2e', 'count_per_100_ml', 'month_day', 'days_from_easter', 'kilograms');--> statement-breakpoint
ALTER TABLE "tenant_parameters" ALTER COLUMN "unit" TYPE "public"."rule_unit" USING "unit"::text::"public"."rule_unit";--> statement-breakpoint
DROP TYPE "public"."rule_unit_before";--> statement-breakpoint
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."rule_unit" OWNER TO %I', owner);
END
$$;
