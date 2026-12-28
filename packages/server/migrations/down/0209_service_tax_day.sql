-- Takes back 0209 (#1349): the booking of the tax on a service from the EU on
-- a day of its own. The version before knows one such booking for an invoice.
-- It would read this one as a booking by hand and leave it standing when the
-- invoice is cancelled, so the rollback stops while an invoice has one.
--
-- Run as the superuser, like every rollback. The audit log keeps its entries
-- about the column, the same choice as in every earlier rollback.
LOCK TABLE "incoming_invoices" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "incoming_invoices" WHERE "service_tax_entry_id" IS NOT NULL) THEN
		RAISE EXCEPTION 'Es gibt Eingangsrechnungen, deren Steuer auf eine EU-Leistung an einem eigenen Tag gebucht ist. Die Rücknahme von 0209 bricht ab.';
	END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "incoming_invoices" DROP CONSTRAINT "incoming_invoices_service_tax_beside_booking";--> statement-breakpoint
ALTER TABLE "incoming_invoices" DROP CONSTRAINT "incoming_invoices_service_tax_booking";--> statement-breakpoint
ALTER TABLE "incoming_invoices" DROP CONSTRAINT "incoming_invoices_service_tax_in_tenant";--> statement-breakpoint
ALTER TABLE "incoming_invoices" DROP COLUMN "service_tax_entry_id";
