-- Takes back 0108: the guarantee of durability goes from the articles, with its two checks.
--
-- It stops while a document was fixed with version 15 of its content or a
-- later one: a snapshot never changes, and the version before reads only up to
-- version 14 (opengewerk#1229). Which they are, this shows:
--
--   select document_id from document_snapshots where (content ->> 'version')::int >= 15;
--
-- Everything is one block, so that however the rollback runs its statements,
-- nothing changes when the check fails.
DO $$
DECLARE
	forced boolean := (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'public.document_snapshots'::regclass);
BEGIN
	IF forced THEN
		ALTER TABLE document_snapshots NO FORCE ROW LEVEL SECURITY;
	END IF;

	IF EXISTS (SELECT 1 FROM document_snapshots WHERE (content ->> 'version')::int >= 15) THEN
		RAISE EXCEPTION 'Es gibt Belege, die mit Fassung 15 ihres Inhalts oder einer neueren festgeschrieben wurden. Die Fassung davor kann sie nicht lesen, und ein festgeschriebener Beleg ändert sich nicht; die Rücknahme von 0108 bricht deshalb ab. Welche Belege es sind, zeigt die Abfrage in der Rücknahme von 0108.';
	END IF;

	IF forced THEN
		ALTER TABLE document_snapshots FORCE ROW LEVEL SECURITY;
	END IF;

	ALTER TABLE "articles" DROP CONSTRAINT "articles_durability_fits";
	ALTER TABLE "articles" DROP CONSTRAINT "articles_durability_whole";
	ALTER TABLE "articles" DROP COLUMN "durability_model";
	ALTER TABLE "articles" DROP COLUMN "durability_producer";
	ALTER TABLE "articles" DROP COLUMN "durability_half_years";
END
$$;
