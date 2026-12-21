-- Takes back 0201 (#1325): the taxes on what was bought in the EU. An approved
-- invoice is never changed, and the version before knows none of them, so the
-- rollback stops while a part of an invoice has one.
--
-- Run as the superuser, like every rollback.
LOCK TABLE "incoming_invoice_positions" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "incoming_invoice_positions" WHERE "tax" in ('eu_standard', 'eu_reduced', 'eu_zero', 'eu_service')) THEN
		RAISE EXCEPTION 'Es gibt Eingangsrechnungen mit einem Einkauf in der EU. Die Rücknahme von 0201 bricht ab.';
	END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" DROP CONSTRAINT "incoming_invoice_positions_tax_known";--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" ADD CONSTRAINT "incoming_invoice_positions_tax_known" CHECK ("incoming_invoice_positions"."tax" in ('standard', 'reduced', 'reverse_charge', 'none'));
