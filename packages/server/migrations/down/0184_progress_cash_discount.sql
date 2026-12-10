-- Takes back 0184, which changed no table. It stops while a document was fixed
-- with version 18 of its content or a later one: a snapshot never changes,
-- and the version before cannot read it (opengewerk#1229). Which they are,
-- this shows:
--
--   select document_id from document_snapshots where (content ->> 'version')::int >= 18;
DO $$
BEGIN
	ALTER TABLE document_snapshots NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM document_snapshots WHERE (content ->> 'version')::int >= 18) THEN
		RAISE EXCEPTION 'Es gibt Belege, die mit Fassung 18 ihres Inhalts oder einer neueren festgeschrieben wurden. Die Fassung davor kann sie nicht lesen, und ein festgeschriebener Beleg ändert sich nicht; die Rücknahme von 0184 bricht deshalb ab. Welche Belege es sind, zeigt die Abfrage in der Rücknahme von 0184.';
	END IF;

	ALTER TABLE document_snapshots FORCE ROW LEVEL SECURITY;
END
$$;
