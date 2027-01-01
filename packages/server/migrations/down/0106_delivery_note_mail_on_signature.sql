-- Takes back 0106. The setting goes with its rows.
--
-- It stops while a document was fixed with version 14 of its content or a
-- later one: a snapshot never changes, and the version before reads only up to
-- version 13 (opengewerk#1229). Which they are, this shows:
--
--   select document_id from document_snapshots where (content ->> 'version')::int >= 14;
--
-- The check and the rows are one block, and the type comes after it, so that
-- however the rollback runs its statements, nothing changes when the check
-- fails.
DO $$
DECLARE
	forced boolean := (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'public.document_snapshots'::regclass);
BEGIN
	IF forced THEN
		ALTER TABLE document_snapshots NO FORCE ROW LEVEL SECURITY;
	END IF;

	IF EXISTS (SELECT 1 FROM document_snapshots WHERE (content ->> 'version')::int >= 14) THEN
		RAISE EXCEPTION 'Es gibt Belege, die mit Fassung 14 ihres Inhalts oder einer neueren festgeschrieben wurden. Die Fassung davor kann sie nicht lesen, und ein festgeschriebener Beleg ändert sich nicht; die Rücknahme von 0106 bricht deshalb ab. Welche Belege es sind, zeigt die Abfrage in der Rücknahme von 0106.';
	END IF;

	IF forced THEN
		ALTER TABLE document_snapshots FORCE ROW LEVEL SECURITY;
	END IF;

	ALTER TABLE "tenant_parameters" NO FORCE ROW LEVEL SECURITY;
	PERFORM set_config('app.reason', 'migration', true);
	DELETE FROM "tenant_parameters" WHERE "key" = 'delivery_note.mail_on_signature';
	PERFORM set_config('app.reason', '', true);
	ALTER TABLE "tenant_parameters" FORCE ROW LEVEL SECURITY;
END
$$;

-- The type is made anew without what 0106 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TYPE "public"."tenant_parameter_key" RENAME TO "tenant_parameter_key_before";
CREATE TYPE "public"."tenant_parameter_key" AS ENUM('small_business.claimed', 'invoice.payment_term_days', 'e_invoice.transition_claimed', 'cash_accounting.permitted', 'report.mail_on_signature', 'material.markup_basis_points', 'material.markup_on_metal');
ALTER TABLE "tenant_parameters" ALTER COLUMN "key" TYPE "public"."tenant_parameter_key" USING "key"::text::"public"."tenant_parameter_key";
DROP TYPE "public"."tenant_parameter_key_before";
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."tenant_parameter_key" OWNER TO %I', owner);
END
$$;
