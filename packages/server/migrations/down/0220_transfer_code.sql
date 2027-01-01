-- Takes back 0220 (#1466, #1468). It stops while a document was fixed with
-- version 21 of its content or a later one, which the version before cannot
-- read (opengewerk#1229). Which they are, this shows:
--
--   select document_id from document_snapshots where (content ->> 'version')::int >= 21;
--
-- The value of tenant_parameter_key stays, and so does a setting stored under
-- it: the version before does not read it. It goes with the rollback of 0125,
-- which makes the type anew (#1525). Run as the superuser, like every rollback.
DO $$
BEGIN
	ALTER TABLE "document_snapshots" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "document_snapshots" WHERE ("content" ->> 'version')::int >= 21) THEN
		RAISE EXCEPTION 'Es gibt Belege, die mit Fassung 21 ihres Inhalts oder einer neueren festgeschrieben wurden. Die Fassung davor kann sie nicht lesen, und ein festgeschriebener Beleg ändert sich nicht; die Rücknahme von 0220 bricht deshalb ab. Welche Belege es sind, zeigt die Abfrage in der Rücknahme von 0220.';
	END IF;

	ALTER TABLE "document_snapshots" FORCE ROW LEVEL SECURITY;
END
$$;
