-- Takes back 0106. The setting stays in its enum, as a value cannot be taken
-- out of one (0066); its rows go, so that nothing reads one.
--
-- It stops while a document was fixed with version 14 of its content or a
-- later one: a snapshot never changes, and the version before reads only up to
-- version 13 (opengewerk#1229). Which they are, this shows:
--
--   select document_id from document_snapshots where (content ->> 'version')::int >= 14;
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
