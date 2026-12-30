-- What a customer owes of a refund that stayed when its payment was reversed
-- (opengewerk#1319), as a kind of booking of its own. The booking of such a
-- refund holds tax or revenue an invoice correction gave back, so it is reversed
-- with the payment, and the money gone from the bank is booked anew as a
-- claim. A refund has one regular booking at most, which is why the claim
-- cannot be a second one.
--
-- Every row there is fits the new conditions. **Fits the version before it**,
-- which writes no booking of the new kind and shows one without its name.
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_kind_known";--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_claim" ON "journal_entries" USING btree ("tenant_id","allocation_id") WHERE "journal_entries"."kind" = 'claim';--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_claim_of_refund" CHECK ("journal_entries"."kind" <> 'claim' or "journal_entries"."allocation_id" is not null);--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_kind_known" CHECK ("journal_entries"."kind" in ('regular', 'opening', 'manual', 'claim', 'reversal'));
