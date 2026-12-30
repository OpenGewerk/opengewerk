-- Takes back 0212 (#1473): the tax on goods from outside the EU. An approved
-- invoice is never changed, and the version before does not know this tax, so
-- the rollback stops while a part of an invoice has it.
--
-- Run as the superuser, like every rollback.
LOCK TABLE "incoming_invoices", "incoming_invoice_positions" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "incoming_invoice_positions" WHERE "tax" = 'import') THEN
		RAISE EXCEPTION 'Es gibt Eingangsrechnungen mit Einfuhrumsatzsteuer. Die Rücknahme von 0212 bricht ab.';
	END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" DROP CONSTRAINT "incoming_invoice_positions_amounts";--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" DROP CONSTRAINT "incoming_invoice_positions_tax_known";--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" ADD CONSTRAINT "incoming_invoice_positions_amounts" CHECK ("incoming_invoice_positions"."net_cents" > 0 and "incoming_invoice_positions"."tax_cents" >= 0 and ("incoming_invoice_positions"."tax" in ('standard', 'reduced') or "incoming_invoice_positions"."tax_cents" = 0));--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" ADD CONSTRAINT "incoming_invoice_positions_tax_known" CHECK ("incoming_invoice_positions"."tax" in ('standard', 'reduced', 'reverse_charge', 'eu_standard', 'eu_reduced', 'eu_zero', 'eu_service', 'none'));--> statement-breakpoint
ALTER TABLE "incoming_invoices" DROP CONSTRAINT "incoming_invoices_amounts";--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_amounts" CHECK ("incoming_invoices"."net_cents" > 0 and "incoming_invoices"."tax_cents" >= 0 and "incoming_invoices"."gross_cents" = "incoming_invoices"."net_cents" + "incoming_invoices"."tax_cents");
