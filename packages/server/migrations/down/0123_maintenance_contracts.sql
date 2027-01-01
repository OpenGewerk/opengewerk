-- Takes back 0123 (#294). A maintenance contract is what the office agreed
-- with a customer, and a service job made by one is work: this rollback
-- deletes neither. While there is one, it stops. Which they are, this shows:
--
--   select id, number, designation from maintenance_contracts;
--   select id, number, maintenance_due_on from jobs where maintenance_contract_id is not null;
--
-- The number range of the contracts goes, with the pattern and the next number
-- a business set for it, as 0037 does it for the jobs.

DO $$
BEGIN
	ALTER TABLE "maintenance_contracts" NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE "jobs" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "maintenance_contracts")
		OR EXISTS (SELECT 1 FROM "jobs" WHERE "maintenance_contract_id" IS NOT NULL) THEN
		RAISE EXCEPTION 'Es gibt schon Wartungsverträge. Die Rücknahme von 0123 würde sie löschen und bricht deshalb ab.';
	END IF;

	ALTER TABLE "maintenance_contracts" FORCE ROW LEVEL SECURITY;
	ALTER TABLE "jobs" FORCE ROW LEVEL SECURITY;
END
$$;

ALTER TABLE "jobs" DROP CONSTRAINT "jobs_maintenance_visit";
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_maintenance_visit_key";
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_maintenance_contract_in_tenant";
ALTER TABLE "jobs" DROP COLUMN "maintenance_due_on";
ALTER TABLE "jobs" DROP COLUMN "maintenance_contract_id";
DROP TABLE "maintenance_contracts";

-- The type is made anew without what 0123 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TYPE "public"."number_range_key" RENAME TO "number_range_key_before";
CREATE TYPE "public"."number_range_key" AS ENUM('job', 'quote', 'order_confirmation', 'delivery_note', 'report', 'invoice');
ALTER TABLE "number_ranges" NO FORCE ROW LEVEL SECURITY;
SELECT set_config('app.reason', 'migration', true);
DELETE FROM "number_ranges" WHERE "key"::text <> ALL (enum_range(NULL::"public"."number_range_key")::text[]);
SELECT set_config('app.reason', '', true);
ALTER TABLE "number_ranges" FORCE ROW LEVEL SECURITY;
ALTER TABLE "number_ranges" ALTER COLUMN "key" TYPE "public"."number_range_key" USING "key"::text::"public"."number_range_key";
DROP TYPE "public"."number_range_key_before";
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."number_range_key" OWNER TO %I', owner);
END
$$;
