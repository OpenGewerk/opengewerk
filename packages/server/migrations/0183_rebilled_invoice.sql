-- A recurring invoice whose contract ended within its period was put right
-- with a Rechnungskorrektur over the rest (#1040). When the end moves later
-- after it, an invoice bills the days between the old and the new end again
-- (#1239): `rebilled_invoice_id` names the recurring invoice it bills again,
-- so that the notice there knows which end stands. Only an invoice carries it.
--
-- OpenGewerk sets the period such an invoice bills; the office cannot move it
-- in the draft (the trigger below, #1249), since which end stands is read from
-- it. For other days the draft is deleted and made again.
--
-- **Fits the version before it**: the column is empty on every row, and the
-- version before neither reads nor writes it.
ALTER TABLE "documents" ADD COLUMN "rebilled_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_rebilled_invoice_in_tenant" FOREIGN KEY ("tenant_id","rebilled_invoice_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_rebilled_invoice_idx" ON "documents" USING btree ("rebilled_invoice_id") WHERE "documents"."rebilled_invoice_id" is not null;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_rebilled_by_an_invoice" CHECK ("documents"."rebilled_invoice_id" is null or "documents"."kind" = 'final_invoice');--> statement-breakpoint
CREATE OR REPLACE FUNCTION "document_rebill_period_fixed"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF new.rebilled_invoice_id IS DISTINCT FROM old.rebilled_invoice_id
		OR (old.rebilled_invoice_id IS NOT NULL AND (
			new.service_from IS DISTINCT FROM old.service_from
			OR new.service_until IS DISTINCT FROM old.service_until)) THEN
		RAISE EXCEPTION 'Den Zeitraum einer Rechnung über den Unterschied legt OpenGewerk fest. Für andere Tage den Entwurf löschen und neu anlegen.'
			USING ERRCODE = 'OG022';
	END IF;

	RETURN new;
END
$$;--> statement-breakpoint
CREATE TRIGGER "documents_rebill_period_fixed" BEFORE UPDATE ON "documents"
	FOR EACH ROW EXECUTE FUNCTION "document_rebill_period_fixed"();
