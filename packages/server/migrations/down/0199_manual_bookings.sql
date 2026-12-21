-- Takes back 0199 (#341): the bookings by hand. The journal never loses a
-- booking, and the conditions from before know no such kind, so the rollback
-- stops while there is one.
--
-- Run as the superuser, like every rollback.
LOCK TABLE "journal_entries" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "journal_entries" WHERE "kind" = 'manual') THEN
		RAISE EXCEPTION 'Es gibt Buchungen von Hand. Das Journal verliert keine Buchung; die Rücknahme von 0199 bricht ab.';
	END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_kind_known";--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_customer_of_opening";--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_kind_known" CHECK ("journal_entries"."kind" in ('regular', 'opening', 'reversal'));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_customer_of_opening" CHECK ("journal_entries"."customer_id" is null or "journal_entries"."kind" = 'opening');
