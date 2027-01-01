-- Takes back 0066: its units go from `rule_unit`. No setting of a business
-- carries one; one that did would stop this.

-- The type is made anew without what 0066 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TYPE "public"."rule_unit" RENAME TO "rule_unit_before";--> statement-breakpoint
CREATE TYPE "public"."rule_unit" AS ENUM('basis_points', 'cents', 'days', 'flag', 'minutes', 'years', 'kiloohms', 'milliseconds', 'volts', 'factor');--> statement-breakpoint
ALTER TABLE "tenant_parameters" ALTER COLUMN "unit" TYPE "public"."rule_unit" USING "unit"::text::"public"."rule_unit";--> statement-breakpoint
DROP TYPE "public"."rule_unit_before";--> statement-breakpoint
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."rule_unit" OWNER TO %I', owner);
END
$$;
