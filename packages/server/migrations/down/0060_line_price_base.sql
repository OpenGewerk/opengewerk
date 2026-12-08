-- Takes back 0060. Runs as the superuser, like every down migration.
-- Fails on the old check when a line with a price unit other than one exists:
-- such a line would add up wrong without the column, and it stays until it is
-- dealt with by hand.
--
-- It stops as well while a document was fixed with version 13 of its content
-- or a later one: a snapshot never changes, and the version before reads only
-- up to version 12 (opengewerk#1229). Which they are, this shows:
--
--   select document_id from document_snapshots where (content ->> 'version')::int >= 13;
--
-- Everything is one block, so that however the rollback runs its statements,
-- nothing changes when a check fails.
DO $$
DECLARE
	forced boolean := (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'public.document_snapshots'::regclass);
BEGIN
	IF forced THEN
		ALTER TABLE document_snapshots NO FORCE ROW LEVEL SECURITY;
	END IF;

	IF EXISTS (SELECT 1 FROM document_snapshots WHERE (content ->> 'version')::int >= 13) THEN
		RAISE EXCEPTION 'Es gibt Belege, die mit Fassung 13 ihres Inhalts oder einer neueren festgeschrieben wurden. Die Fassung davor kann sie nicht lesen, und ein festgeschriebener Beleg ändert sich nicht; die Rücknahme von 0060 bricht deshalb ab. Welche Belege es sind, zeigt die Abfrage in der Rücknahme von 0060.';
	END IF;

	IF forced THEN
		ALTER TABLE document_snapshots FORCE ROW LEVEL SECURITY;
	END IF;

	ALTER TABLE "document_lines" DROP CONSTRAINT IF EXISTS "document_lines_lump_sum_per_one";
	ALTER TABLE "document_lines" DROP CONSTRAINT IF EXISTS "document_lines_price_base_known";
	ALTER TABLE "document_lines" DROP CONSTRAINT IF EXISTS "document_lines_net_matches_quantity";
	ALTER TABLE "document_lines" ADD CONSTRAINT "document_lines_net_matches_quantity" CHECK ("document_lines"."net_cents" = sign("document_lines"."quantity_milli"::numeric * "document_lines"."unit_price_cents")
	        * round(abs("document_lines"."quantity_milli"::numeric * "document_lines"."unit_price_cents") / 1000));
	ALTER TABLE "document_lines" DROP COLUMN IF EXISTS "price_base";
END
$$;
