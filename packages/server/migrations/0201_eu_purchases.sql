-- What the business buys in another country of the EU (opengewerk#1325): goods
-- at either rate and services, whose tax it owes itself, and goods at the zero
-- rate of section 12 (3) UStG (opengewerk#1347). Four more taxes a
-- part of an invoice may have, and every part there is fits the new condition.
--
-- **Fits the version before it**, which writes none of them and shows one
-- without its name.
ALTER TABLE "incoming_invoice_positions" DROP CONSTRAINT "incoming_invoice_positions_tax_known";--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" ADD CONSTRAINT "incoming_invoice_positions_tax_known" CHECK ("incoming_invoice_positions"."tax" in ('standard', 'reduced', 'reverse_charge', 'eu_standard', 'eu_reduced', 'eu_zero', 'eu_service', 'none'));
