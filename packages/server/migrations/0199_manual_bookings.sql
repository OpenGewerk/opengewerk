-- A booking by hand (opengewerk#341): what no document and no payment books,
-- such as depreciation, wages or the tax paid to the tax office. It may name
-- the customer its text is about, as an opening does (#1291).
--
-- Only the two conditions that list the kinds change, and every row there is
-- fits both, so nothing is left to check later. **Fits the version before it**,
-- which writes no booking of the new kind and shows one without its name.
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_kind_known";--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_customer_of_opening";--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_kind_known" CHECK ("journal_entries"."kind" in ('regular', 'opening', 'manual', 'reversal'));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_customer_of_opening" CHECK ("journal_entries"."customer_id" is null or "journal_entries"."kind" in ('opening', 'manual'));
