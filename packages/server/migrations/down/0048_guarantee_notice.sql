-- Rolling back the notice on the legal guarantee, #431.
--
-- What it costs an installation that runs it: the row of the notice is gone in
-- every business; a document that carried it keeps it in its snapshot, and the
-- PDF it kept keeps the page.
--
-- PostgreSQL does not take a value out of an enum, so the type is rebuilt
-- without it, the way 0029 does it. The data goes first, while the type still
-- knows every value.
--
-- It stops while a document was fixed with version 12 of its content or a
-- later one: a snapshot never changes, and the version before reads only up to
-- version 11 (opengewerk#1229). Which they are, this shows:
--
--   select document_id from document_snapshots where (content ->> 'version')::int >= 12;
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

	IF EXISTS (SELECT 1 FROM document_snapshots WHERE (content ->> 'version')::int >= 12) THEN
		RAISE EXCEPTION 'Es gibt Belege, die mit Fassung 12 ihres Inhalts oder einer neueren festgeschrieben wurden. Die Fassung davor kann sie nicht lesen, und ein festgeschriebener Beleg ändert sich nicht; die Rücknahme von 0048 bricht deshalb ab. Welche Belege es sind, zeigt die Abfrage in der Rücknahme von 0048.';
	END IF;

	IF forced THEN
		ALTER TABLE document_snapshots FORCE ROW LEVEL SECURITY;
	END IF;

	DELETE FROM "instructions" WHERE "template" = 'guarantee_notice';

	ALTER TABLE "instructions" ALTER COLUMN "template" SET DATA TYPE text;
	DROP TYPE "public"."instruction_template";
	CREATE TYPE "public"."instruction_template" AS ENUM('withdrawal', 'withdrawal_form', 'early_start', 'withdrawal_notes');
	ALTER TABLE "instructions" ALTER COLUMN "template" SET DATA TYPE "public"."instruction_template" USING "template"::"public"."instruction_template";
END
$$;

-- The superuser who runs this made the type, and it would stay theirs: the
-- next update runs as the owner of the tables and could not change it (#1525).
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."instruction_template" OWNER TO %I', owner);
END
$$;
