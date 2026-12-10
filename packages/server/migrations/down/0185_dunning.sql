-- Takes back 0185 (#328). It stops while a reminder was made: its fee and
-- interest may be booked and paid, and without the kind of document the
-- business could not read it. Which they are, this shows:
--
--   select id, number, status from documents where kind = 'dunning_notice';
--
-- The values `dunning_notice` of document_kind and `dunning` of
-- number_range_key stay, PostgreSQL cannot take one back; no row uses them.
DO $$
BEGIN
	ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "documents" WHERE "kind"::text = 'dunning_notice') THEN
		RAISE EXCEPTION 'Es gibt Mahnungen. Die Rücknahme von 0185 würde ihre Daten löschen, und die Fassung davor kennt die Belegart nicht; sie bricht deshalb ab. Welche es sind, zeigt die Abfrage in der Rücknahme von 0185.';
	END IF;

	ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;
	DROP TABLE "dunning_notice_invoices";
	DROP TABLE "dunning_notices";
	DROP FUNCTION "dunning_notice_stays_fixed"();
	DROP TABLE "dunning_holds";
	DROP TABLE "customer_dunning";
	DROP TABLE "dunning_levels";
END
$$;
