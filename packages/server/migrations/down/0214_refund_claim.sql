-- Takes back 0214 (#1319): the claims out of refunds. The journal never loses a
-- booking, and the condition from before knows no such kind, so the rollback
-- stops while there is one.
--
-- Run as the superuser, like every rollback.
LOCK TABLE "journal_entries" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "journal_entries" WHERE "kind" = 'claim') THEN
		RAISE EXCEPTION 'Es gibt Forderungen aus Rückzahlungen im Journal. Das Journal verliert keine Buchung; die Rücknahme von 0214 bricht ab.';
	END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_kind_known";--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_claim_of_refund";--> statement-breakpoint
DROP INDEX "journal_entries_claim";--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_kind_known" CHECK ("journal_entries"."kind" in ('regular', 'opening', 'manual', 'reversal'));
