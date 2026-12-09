-- Takes back 0183 (#1239). An invoice that bills a recurring invoice again
-- names it in `rebilled_invoice_id`, and the version before has no place for
-- it: while there is one, the rollback stops. Which they are, this shows:
--
--   select id, number, rebilled_invoice_id from documents where rebilled_invoice_id is not null;
--
-- Everything is one block, so that however the rollback runs its statements,
-- nothing changes when the check fails. Run as the superuser, like every
-- rollback.
DO $do$
DECLARE
	forced boolean := (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'public.documents'::regclass);
BEGIN
	IF forced THEN
		ALTER TABLE documents NO FORCE ROW LEVEL SECURITY;
	END IF;

	IF EXISTS (SELECT 1 FROM documents WHERE rebilled_invoice_id IS NOT NULL) THEN
		RAISE EXCEPTION 'Es gibt Rechnungen, die eine Dauerrechnung nach einem geänderten Vertragsende nachberechnen. Die Fassung davor kennt den Bezug nicht; die Rücknahme von 0183 bricht deshalb ab. Welche es sind, zeigt die Abfrage in der Rücknahme von 0183.';
	END IF;

	IF forced THEN
		ALTER TABLE documents FORCE ROW LEVEL SECURITY;
	END IF;

	DROP TRIGGER "documents_rebill_period_fixed" ON "documents";
	DROP FUNCTION "document_rebill_period_fixed"();
	ALTER TABLE "documents" DROP CONSTRAINT "documents_rebilled_by_an_invoice";
	DROP INDEX "documents_rebilled_invoice_idx";
	ALTER TABLE "documents" DROP CONSTRAINT "documents_rebilled_invoice_in_tenant";
	ALTER TABLE "documents" DROP COLUMN "rebilled_invoice_id";
END
$do$;
