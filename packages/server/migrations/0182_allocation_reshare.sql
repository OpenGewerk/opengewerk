-- After a Rechnungskorrektur the payments of an invoice keep what they paid,
-- but its parts by rate follow the invoice as it asks after the correction
-- (#1236): an allocation of the kind `reshare`, naming the invoice and the
-- correction, with an amount of nought and in `split` the difference by rate,
-- net and tax, which adds up to nought gross. Under cash accounting and for a
-- progress invoice it moves the revenue and the tax due between the rates.
--
-- **Fits the version before it**: it writes no reshare, and the version
-- before writes none either; its checks hold every row there is.
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_amount_positive";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_kind_known";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_invoice_names_document";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_release_names_correction";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_release_with_split";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_returned_from_credit";--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_amount_positive" CHECK (("payment_allocations"."kind" <> 'reshare' and "payment_allocations"."amount_cents" > 0) or ("payment_allocations"."kind" = 'reshare' and "payment_allocations"."amount_cents" = 0));--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_kind_known" CHECK ("payment_allocations"."kind" in ('invoice', 'refund', 'release', 'reshare'));--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_invoice_names_document" CHECK (("payment_allocations"."kind" in ('invoice', 'release', 'reshare')) = ("payment_allocations"."document_id" is not null));--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_release_names_correction" CHECK (("payment_allocations"."kind" in ('release', 'reshare')) = ("payment_allocations"."correction_id" is not null));--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_release_with_split" CHECK ("payment_allocations"."kind" not in ('release', 'reshare') or "payment_allocations"."split" is not null);--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_returned_from_credit" CHECK ("payment_allocations"."kind" not in ('release', 'reshare') or "payment_allocations"."returned_split" is null);