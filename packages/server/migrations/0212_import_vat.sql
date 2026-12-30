-- The tax on goods from outside the EU (opengewerk#1473): one more tax a part of
-- an invoice may have. Such a part is the tax alone, without a net amount, and an
-- invoice may consist of it. Every part and every invoice there is fits the new
-- conditions.
--
-- **Fits the version before it**, which writes none of them.
ALTER TABLE "incoming_invoice_positions" DROP CONSTRAINT "incoming_invoice_positions_tax_known";--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" DROP CONSTRAINT "incoming_invoice_positions_amounts";--> statement-breakpoint
ALTER TABLE "incoming_invoices" DROP CONSTRAINT "incoming_invoices_amounts";--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" ADD CONSTRAINT "incoming_invoice_positions_tax_known" CHECK ("incoming_invoice_positions"."tax" in ('standard', 'reduced', 'reverse_charge', 'eu_standard', 'eu_reduced', 'eu_zero', 'eu_service', 'import', 'none'));--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" ADD CONSTRAINT "incoming_invoice_positions_amounts" CHECK (("incoming_invoice_positions"."tax" = 'import' and "incoming_invoice_positions"."net_cents" = 0 and "incoming_invoice_positions"."tax_cents" > 0) or ("incoming_invoice_positions"."tax" <> 'import' and "incoming_invoice_positions"."net_cents" > 0 and "incoming_invoice_positions"."tax_cents" >= 0 and ("incoming_invoice_positions"."tax" in ('standard', 'reduced') or "incoming_invoice_positions"."tax_cents" = 0)));--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_amounts" CHECK ("incoming_invoices"."net_cents" >= 0 and "incoming_invoices"."tax_cents" >= 0 and "incoming_invoices"."gross_cents" > 0 and "incoming_invoices"."gross_cents" = "incoming_invoices"."net_cents" + "incoming_invoices"."tax_cents");
