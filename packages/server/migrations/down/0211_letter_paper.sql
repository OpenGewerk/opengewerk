-- Takes back 0211 (#1411). It stops while a document was fixed with version 20
-- of its content or a later one, which the version before cannot read
-- (opengewerk#1229). Which they are, this shows:
--
--   select document_id from document_snapshots where (content ->> 'version')::int >= 20;
--
-- It stops as well while a business has a letter paper, in use or as a draft:
-- its documents would come out with another head from one day to the next, and
-- the picture would be gone from the settings. The owner takes it off under
-- "Einstellungen", "Briefkopf". Whose it is, this shows:
--
--   select tenant_id from letterheads
--    where paper_file_id is not null or paper_draft_file_id is not null;
--
-- Run as the superuser, like every rollback.
DO $$
BEGIN
	ALTER TABLE "document_snapshots" NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE "letterheads" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "document_snapshots" WHERE ("content" ->> 'version')::int >= 20) THEN
		RAISE EXCEPTION 'Es gibt Belege, die mit Fassung 20 ihres Inhalts oder einer neueren festgeschrieben wurden. Die Fassung davor kann sie nicht lesen, und ein festgeschriebener Beleg ändert sich nicht; die Rücknahme von 0211 bricht deshalb ab. Welche Belege es sind, zeigt die Abfrage in der Rücknahme von 0211.';
	END IF;

	IF EXISTS (SELECT 1 FROM "letterheads" WHERE "paper_file_id" IS NOT NULL OR "paper_draft_file_id" IS NOT NULL) THEN
		RAISE EXCEPTION 'Es gibt Betriebe mit einem eigenen Briefpapier. Die Rücknahme von 0211 würde es entfernen und bricht deshalb ab. Welche Betriebe es sind, zeigt die Abfrage in der Rücknahme von 0211.';
	END IF;

	ALTER TABLE "document_snapshots" FORCE ROW LEVEL SECURITY;
	ALTER TABLE "letterheads" FORCE ROW LEVEL SECURITY;

	CREATE OR REPLACE FUNCTION "application_file_named_by_a_value"(p_tenant uuid, p_hash text) RETURNS boolean
		LANGUAGE sql
		STABLE
		SET search_path = pg_catalog, public, pg_temp
	AS $body$
	SELECT EXISTS (
		SELECT 1 FROM public.article_imports
		 WHERE tenant_id = p_tenant
		   AND files @> jsonb_build_array(jsonb_build_object('sha256', p_hash))
	) OR EXISTS (
		SELECT 1 FROM public.document_snapshots
		 WHERE tenant_id = p_tenant
		   AND content #>> '{issuer,logo,sha256}' = p_hash
	);
$body$;

	DROP INDEX "document_snapshots_paper";
	ALTER TABLE "letterheads"
		DROP CONSTRAINT "letterheads_paper_whole",
		DROP CONSTRAINT "letterheads_paper_draft_whole",
		DROP CONSTRAINT "letterheads_paper_in_tenant",
		DROP CONSTRAINT "letterheads_paper_draft_in_tenant",
		DROP COLUMN "paper_file_id",
		DROP COLUMN "paper_layout",
		DROP COLUMN "paper_draft_file_id",
		DROP COLUMN "paper_draft_layout";
END
$$;
