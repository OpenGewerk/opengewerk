-- Takes back 0160 (#1037). The day of the maintenance goes with its column,
-- and so does what a recurring invoice took from its contract; the snapshots
-- keep the day in their content, and the key of the period counts every
-- invoice again. A period laid out again after a cancellation has two
-- invoices, the cancelled one and the new one, and the old key cannot hold
-- that: the rollback says so before it changes anything.
--
-- It stops as well while a document was fixed with version 16 of its content
-- or a later one: a snapshot never changes, and the version before reads only
-- up to version 15 (opengewerk#1229). Which they are, this shows:
--
--   select document_id from document_snapshots where (content ->> 'version')::int >= 16;
--
-- Everything is one block, so that however the rollback runs its statements,
-- also by hand and not in one transaction, nothing changes when a check
-- fails. Run as the superuser, like every rollback.
DO $$
DECLARE
	forced boolean := (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'public.document_snapshots'::regclass);
BEGIN
	IF forced THEN
		ALTER TABLE document_snapshots NO FORCE ROW LEVEL SECURITY;
	END IF;

	IF EXISTS (SELECT 1 FROM document_snapshots WHERE (content ->> 'version')::int >= 16) THEN
		RAISE EXCEPTION 'Es gibt Belege, die mit Fassung 16 ihres Inhalts oder einer neueren festgeschrieben wurden. Die Fassung davor kann sie nicht lesen, und ein festgeschriebener Beleg ändert sich nicht; die Rücknahme von 0160 bricht deshalb ab. Welche Belege es sind, zeigt die Abfrage in der Rücknahme von 0160.';
	END IF;

	IF forced THEN
		ALTER TABLE document_snapshots FORCE ROW LEVEL SECURITY;
	END IF;

	IF EXISTS (
		SELECT 1 FROM "documents"
		WHERE "maintenance_contract_id" IS NOT NULL
		GROUP BY "maintenance_contract_id", "service_from"
		HAVING count(*) > 1
	) THEN
		RAISE EXCEPTION 'Ein Zeitraum eines Wartungsvertrags hat nach einem Storno zwei Dauerrechnungen; die Rücknahme von 0160 hält das nicht.';
	END IF;

	ALTER TABLE "maintenance_contracts" DROP CONSTRAINT IF EXISTS "maintenance_contracts_rate_day";
	ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_supply_on";
	ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_taken_over";
	DROP INDEX IF EXISTS "documents_maintenance_period_key";
	ALTER TABLE "maintenance_contracts" DROP COLUMN IF EXISTS "rate_day";
	ALTER TABLE "documents" DROP COLUMN IF EXISTS "supply_on";
	ALTER TABLE "documents" DROP COLUMN IF EXISTS "taken_over";
	ALTER TABLE "documents" ADD CONSTRAINT "documents_maintenance_period_key" UNIQUE("maintenance_contract_id","service_from");
END
$$;
