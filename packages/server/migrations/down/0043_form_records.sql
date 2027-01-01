-- Rolling filled forms back to how 0042 left them.
--
-- What it costs an installation that runs it: every protocol, which is a
-- record of a test that was done. The rollback therefore stops while there is
-- a single one. The four units go from the enum of the rule engine; no setting
-- of a business carries one.
--
-- Run as the superuser, like every rollback. The audit log keeps its entries
-- about the table, the same choice as in every earlier rollback.
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "form_records") THEN
		RAISE EXCEPTION 'Es gibt Prüfprotokolle. Sie halten fest, was geprüft wurde; die Rücknahme bricht ab, damit sie nicht verloren gehen.';
	END IF;
END
$$;--> statement-breakpoint
DROP TABLE "form_records";--> statement-breakpoint
DROP FUNCTION "form_record_stays_signed"();--> statement-breakpoint
DROP TYPE "form_record_status";--> statement-breakpoint

-- The type is made anew without what 0043 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TYPE "public"."rule_unit" RENAME TO "rule_unit_before";--> statement-breakpoint
CREATE TYPE "public"."rule_unit" AS ENUM('basis_points', 'cents', 'days', 'flag', 'minutes', 'years');--> statement-breakpoint
ALTER TABLE "tenant_parameters" ALTER COLUMN "unit" TYPE "public"."rule_unit" USING "unit"::text::"public"."rule_unit";--> statement-breakpoint
DROP TYPE "public"."rule_unit_before";--> statement-breakpoint
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."rule_unit" OWNER TO %I', owner);
END
$$;
