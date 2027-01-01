-- Takes back 0185 (#328). It stops while a reminder was made: its fee and
-- interest may be booked and paid, and without the kind of document the
-- business could not read it. Which they are, this shows:
--
--   select id, number, status from documents where kind = 'dunning_notice';
--
-- It stops as well while a document was fixed with version 19 of its content
-- or a later one, which the version before cannot read (opengewerk#1229):
--
--   select document_id from document_snapshots where (content ->> 'version')::int >= 19;
--
-- The values `dunning_notice` of document_kind and `dunning` of
-- number_range_key stay, where the next update finds them; no row uses them.
DO $$
BEGIN
	ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE "document_snapshots" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "document_snapshots" WHERE ("content" ->> 'version')::int >= 19) THEN
		RAISE EXCEPTION 'Es gibt Belege, die mit Fassung 19 ihres Inhalts oder einer neueren festgeschrieben wurden. Die Fassung davor kann sie nicht lesen, und ein festgeschriebener Beleg ändert sich nicht; die Rücknahme von 0185 bricht deshalb ab. Welche Belege es sind, zeigt die Abfrage in der Rücknahme von 0185.';
	END IF;

	IF EXISTS (SELECT 1 FROM "documents" WHERE "kind"::text = 'dunning_notice') THEN
		RAISE EXCEPTION 'Es gibt Mahnungen. Die Rücknahme von 0185 würde ihre Daten löschen, und die Fassung davor kennt die Belegart nicht; sie bricht deshalb ab. Welche es sind, zeigt die Abfrage in der Rücknahme von 0185.';
	END IF;

	ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;
	ALTER TABLE "document_snapshots" FORCE ROW LEVEL SECURITY;
	-- The number range of the reminders a business set goes as well: the
	-- version before knows no such range. Under FORCE the owner would touch
	-- no row, so for this one statement without.
	ALTER TABLE "number_ranges" NO FORCE ROW LEVEL SECURITY;
	DELETE FROM "number_ranges" WHERE "key"::text = 'dunning';
	ALTER TABLE "number_ranges" FORCE ROW LEVEL SECURITY;
	DROP TRIGGER "document_lines_not_on_dunning_notice" ON "document_lines";
	DROP FUNCTION "document_lines_not_on_dunning_notice"();
	DROP TRIGGER "dunning_notice_keeps_its_kind" ON "documents";
	DROP FUNCTION "dunning_notice_keeps_its_kind"();
	DROP TRIGGER "dunning_notice_made_in_dunning" ON "documents";
	DROP FUNCTION "dunning_notice_made_in_dunning"();
	DROP TABLE "dunning_notice_invoices";
	DROP TABLE "dunning_notices";
	DROP FUNCTION "dunning_notice_stays_fixed"();
	DROP TABLE "dunning_holds";
	DROP TABLE "customer_dunning";
	DROP TABLE "dunning_levels";
END
$$;
