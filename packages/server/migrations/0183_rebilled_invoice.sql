-- A recurring invoice whose contract ended within its period was put right
-- with a Rechnungskorrektur over the rest (#1040). When the end moves later
-- after it, an invoice bills the days between the old and the new end again
-- (#1239): `rebilled_invoice_id` names the recurring invoice it bills again,
-- so that the notice there knows which end stands. Only an invoice carries it.
--
-- **Fits the version before it**: the column is empty on every row, and the
-- version before neither reads nor writes it.
ALTER TABLE "documents" ADD COLUMN "rebilled_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_rebilled_invoice_in_tenant" FOREIGN KEY ("tenant_id","rebilled_invoice_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_rebilled_invoice_idx" ON "documents" USING btree ("rebilled_invoice_id") WHERE "documents"."rebilled_invoice_id" is not null;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_rebilled_by_an_invoice" CHECK ("documents"."rebilled_invoice_id" is null or "documents"."kind" = 'final_invoice');