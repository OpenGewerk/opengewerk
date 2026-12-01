-- Gives a payment its invoice back, as 0167 left it (#327).
--
-- Only a payment with exactly one allocation, on an invoice, can say which
-- invoice it was for; one spread over several invoices, one with a refund or
-- a credit left over has no single invoice to go back to. The rollback stops
-- while there is such a payment, so that no payment loses where it went.
--
-- A payment from before #327 that 0167 spread over a progress invoice, its
-- final invoice and a credit, because it was recorded on the progress invoice
-- after the final invoice had taken that off, stops the rollback as well,
-- unless all of it went to one of them.
--
-- The trigger of 0167 that keeps a payment as it was written compares no
-- `document_id`, so it lets the column be filled in again here.
--
-- Run as the superuser with the application stopped, like every rollback, so
-- that nothing is written between the check and the change.
DO $$
BEGIN
	IF EXISTS (
		SELECT 1 FROM "payments" p
		WHERE (SELECT count(*) FROM "payment_allocations" a WHERE a.payment_id = p.id) <> 1
			OR EXISTS (SELECT 1 FROM "payment_allocations" a
				WHERE a.payment_id = p.id AND (a.kind <> 'invoice' OR a.amount_cents <> p.amount_cents
					OR a.allocated_on <> p.received_on))
	) THEN
		RAISE EXCEPTION 'Es gibt Zahlungen, die nicht genau eine Rechnung bezahlen. Die Rücknahme bricht ab, damit nicht verloren geht, wohin sie gingen.';
	END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "document_id" uuid;--> statement-breakpoint
UPDATE "payments" p SET "document_id" = a.document_id
	FROM "payment_allocations" a WHERE a.payment_id = p.id;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_document_in_tenant" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payments_document_idx" ON "payments" USING btree ("tenant_id","document_id");
