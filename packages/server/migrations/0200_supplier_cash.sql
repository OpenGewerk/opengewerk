-- An invoice of a supplier paid out of the cash (opengewerk#1324): a line of
-- the cash book of the new kind `supplier`, which names the payment it is part
-- of. A payment has one line, and only such a line names one.
--
-- The payments get the key the line points to first. The foreign key is added
-- with no table under FORCE, as 0193 does, and every value is empty here. The
-- conditions change for the kind alone, and every row there is fits them.
--
-- **Fits the version before it**: it writes neither the column nor the kind.
ALTER TABLE "cash_entries" DROP CONSTRAINT "cash_entries_kind_known";--> statement-breakpoint
ALTER TABLE "cash_entries" DROP CONSTRAINT "cash_entries_direction";--> statement-breakpoint
ALTER TABLE "cash_entries" ADD COLUMN "incoming_payment_id" uuid;--> statement-breakpoint
ALTER TABLE "incoming_payments" ADD CONSTRAINT "incoming_payments_tenant_id_key" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "incoming_payments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cash_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_incoming_payment_in_tenant" FOREIGN KEY ("tenant_id","incoming_payment_id") REFERENCES "public"."incoming_payments"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "incoming_payments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_incoming_payment" UNIQUE("tenant_id","incoming_payment_id");--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_supplier" CHECK (("cash_entries"."kind" = 'supplier') = ("cash_entries"."incoming_payment_id" is not null));--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_kind_known" CHECK ("cash_entries"."kind" in ('invoice', 'receipt', 'contribution', 'withdrawal', 'from_bank', 'to_bank', 'handover', 'supplier', 'reversal'));--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_direction" CHECK ("cash_entries"."kind" in ('supplier', 'reversal')
        or ("cash_entries"."kind" in ('withdrawal', 'to_bank') and "cash_entries"."amount_cents" < 0)
        or ("cash_entries"."kind" in ('invoice', 'receipt', 'contribution', 'from_bank', 'handover') and "cash_entries"."amount_cents" > 0));
