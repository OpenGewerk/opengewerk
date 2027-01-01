-- Takes back 0121 (#293). The times of the on-call plan and the moments of
-- emergency calls are records the business keeps: while there is one, this
-- rollback stops. The settings of the surcharge go with their rows, and the
-- values of tenant_parameter_key with them.

DO $$
BEGIN
	ALTER TABLE on_call_shifts NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE jobs NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM on_call_shifts) OR EXISTS (SELECT 1 FROM jobs WHERE emergency_at IS NOT NULL) THEN
		RAISE EXCEPTION 'Es gibt schon Zeiten der Rufbereitschaft oder Notdiensteinsätze. Die Rücknahme von 0121 würde sie löschen und bricht deshalb ab.';
	END IF;

	ALTER TABLE jobs FORCE ROW LEVEL SECURITY;
END
$$;

ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;
SELECT set_config('app.reason', 'migration', true);
UPDATE "tenant_roles" SET "rights" = array_remove("rights", 'job.on_call');
SELECT set_config('app.reason', '', true);
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;

DROP TABLE "on_call_shifts";
ALTER TABLE "jobs" DROP COLUMN "emergency_at";

-- The type is made anew without what 0121 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TABLE "tenant_parameters" NO FORCE ROW LEVEL SECURITY;
SELECT set_config('app.reason', 'migration', true);
DELETE FROM "tenant_parameters" WHERE "key"::text LIKE 'emergency.%';
SELECT set_config('app.reason', '', true);
ALTER TABLE "tenant_parameters" FORCE ROW LEVEL SECURITY;
ALTER TYPE "public"."tenant_parameter_key" RENAME TO "tenant_parameter_key_before";
CREATE TYPE "public"."tenant_parameter_key" AS ENUM('small_business.claimed', 'invoice.payment_term_days', 'e_invoice.transition_claimed', 'cash_accounting.permitted', 'report.mail_on_signature', 'material.markup_basis_points', 'material.markup_on_metal', 'delivery_note.mail_on_signature');
ALTER TABLE "tenant_parameters" ALTER COLUMN "key" TYPE "public"."tenant_parameter_key" USING "key"::text::"public"."tenant_parameter_key";
DROP TYPE "public"."tenant_parameter_key_before";
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."tenant_parameter_key" OWNER TO %I', owner);
END
$$;
