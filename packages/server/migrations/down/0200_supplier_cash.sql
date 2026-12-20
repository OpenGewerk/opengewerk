-- Takes back 0200 (#1324): what suppliers got out of the cash. The cash book
-- never loses a line, and the version before knows no such kind, so the
-- rollback stops while there is one.
--
-- Run as the superuser, like every rollback.
LOCK TABLE "cash_entries" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "cash_entries" WHERE "kind" = 'supplier') THEN
		RAISE EXCEPTION 'Im Kassenbuch stehen Zahlungen an Lieferanten. Es verliert keine Zeile; die Rücknahme von 0200 bricht ab.';
	END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "cash_entries" DROP CONSTRAINT "cash_entries_direction";--> statement-breakpoint
ALTER TABLE "cash_entries" DROP CONSTRAINT "cash_entries_kind_known";--> statement-breakpoint
ALTER TABLE "cash_entries" DROP COLUMN "incoming_payment_id" CASCADE;--> statement-breakpoint
ALTER TABLE "incoming_payments" DROP CONSTRAINT "incoming_payments_tenant_id_key";--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_kind_known" CHECK ("cash_entries"."kind" in ('invoice', 'receipt', 'contribution', 'withdrawal', 'from_bank', 'to_bank', 'handover', 'reversal'));--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_direction" CHECK ("cash_entries"."kind" = 'reversal'
        or ("cash_entries"."kind" in ('withdrawal', 'to_bank') and "cash_entries"."amount_cents" < 0)
        or ("cash_entries"."kind" in ('invoice', 'receipt', 'contribution', 'from_bank', 'handover') and "cash_entries"."amount_cents" > 0));
