-- The booking of the tax on a service from the EU on a day of its own (#1349).
-- It arises with the service, that on goods and building work with the
-- invoice: one invoice may have both, and each gets its booking.
ALTER TABLE "incoming_invoices" ADD COLUMN "service_tax_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_service_tax_in_tenant" FOREIGN KEY ("tenant_id","service_tax_entry_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_service_tax_booking" UNIQUE("tenant_id","service_tax_entry_id");--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_service_tax_beside_booking" CHECK ("incoming_invoices"."service_tax_entry_id" is null or "incoming_invoices"."journal_entry_id" is not null);
