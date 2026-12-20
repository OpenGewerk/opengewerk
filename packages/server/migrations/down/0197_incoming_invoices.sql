-- Takes back 0197 (#338): the incoming invoices with their parts and payments,
-- and the right to approve them.
--
-- The bookings stay in the journal, but what they book, whom the business owes
-- it and what it paid stands nowhere else. The rollback therefore stops while
-- there is a single invoice.
--
-- The deadlines of the kind `incoming_invoice.payment` stay in their table;
-- the version before knows no such kind and passes them over.
--
-- Run as the superuser, like every rollback. The audit log keeps its entries
-- about the tables, the same choice as in every earlier rollback.
LOCK TABLE "incoming_invoices", "incoming_invoice_positions", "incoming_payments" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "incoming_invoices") THEN
		RAISE EXCEPTION 'Es gibt erfasste Eingangsrechnungen. Wem der Betrieb was schuldet, steht nirgends sonst; die Rücknahme von 0197 bricht ab, damit keine verloren geht.';
	END IF;
END
$$;--> statement-breakpoint
DROP TABLE IF EXISTS "incoming_payments";--> statement-breakpoint
DROP TABLE IF EXISTS "incoming_invoice_positions";--> statement-breakpoint
DROP TABLE IF EXISTS "incoming_invoices";--> statement-breakpoint
DROP FUNCTION IF EXISTS "incoming_payment_settled"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "incoming_invoice_position_open"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "incoming_invoice_settled"();--> statement-breakpoint
ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_remove("rights", 'incoming_invoice.approve')
 WHERE 'incoming_invoice.approve' = ANY ("rights");--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
