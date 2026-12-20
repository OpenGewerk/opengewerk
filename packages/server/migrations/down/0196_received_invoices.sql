-- Takes back 0196 (#337): the e-invoices a business received, and the two
-- rights that go with them.
--
-- The originals lie in the store of files and their rows in `files`, but which
-- of them is an invoice, when it came and who took it in stands nowhere else,
-- and the business has to keep it. The rollback therefore stops while there is
-- a single one.
--
-- Run as the superuser, like every rollback. The audit log keeps its entries
-- about the table, the same choice as in every earlier rollback.
LOCK TABLE "received_invoices" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "received_invoices") THEN
		RAISE EXCEPTION 'Es gibt empfangene E-Rechnungen. Wann sie kamen, steht nirgends sonst; die Rücknahme von 0196 bricht ab, damit keine verloren geht.';
	END IF;
END
$$;--> statement-breakpoint
DROP TABLE IF EXISTS "received_invoices";--> statement-breakpoint
DROP FUNCTION IF EXISTS "received_invoices_stay"();--> statement-breakpoint
ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_remove(array_remove("rights", 'incoming_invoice.read'), 'incoming_invoice.write')
 WHERE 'incoming_invoice.read' = ANY ("rights") OR 'incoming_invoice.write' = ANY ("rights");--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
