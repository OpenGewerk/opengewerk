-- Takes back 0186 (#1261). It stops while a reminder was cancelled: the
-- cancellation reversed its booking, and without the kind of document the
-- business could not read it. Which they are, this shows:
--
--   select id, number from documents where kind = 'dunning_cancellation';
--
-- The value `dunning_cancellation` of document_kind stays, PostgreSQL cannot
-- take one back; no row uses it.
DO $$
BEGIN
	ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "documents" WHERE "kind"::text = 'dunning_cancellation') THEN
		RAISE EXCEPTION 'Es gibt Stornos von Mahnungen. Die Fassung davor kennt die Belegart nicht; die Rücknahme von 0186 bricht deshalb ab. Welche es sind, zeigt die Abfrage in der Rücknahme von 0186.';
	END IF;

	ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;
	DROP TRIGGER "documents_reminder_cancellation_only_from_its_reminder" ON "documents";
	DROP FUNCTION "reminder_cancellation_only_from_its_reminder"();
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "document_lines_not_on_dunning_notice"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF EXISTS (SELECT 1 FROM public.documents d
	            WHERE d.tenant_id = new.tenant_id AND d.id = new.document_id AND d.kind::text = 'dunning_notice') THEN
		RAISE EXCEPTION 'Eine Mahnung hat keine Positionen; was sie verlangt, sagt das Mahnwesen.'
			USING ERRCODE = 'OG023';
	END IF;

	RETURN new;
END;
$$;
