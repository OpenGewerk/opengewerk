-- A Rechnungskorrektur gives back to a payment what it took off an invoice
-- the payment had paid (#330): an allocation of the kind `release`, naming
-- the invoice and the correction, with the part of the invoice it stands for
-- in `split`. What it gives back is the customer's credit again, as an
-- overpayment is (#327). Decided by Moritz on 09.12.2026. A refund or a
-- setting off out of such a credit keeps in `returned_split` the part of
-- releases it gives back: under cash accounting their tax comes off only
-- with the money.
--
-- **Fits the version before it**: it writes no release, and the version
-- before writes none either; its checks hold every row there is.
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_kind_known";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_invoice_names_document";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_refund_without_split";--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD COLUMN "correction_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD COLUMN "returned_split" jsonb;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_correction_in_tenant" FOREIGN KEY ("tenant_id","correction_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_release_names_correction" CHECK (("payment_allocations"."kind" = 'release') = ("payment_allocations"."correction_id" is not null));--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_release_with_split" CHECK ("payment_allocations"."kind" <> 'release' or "payment_allocations"."split" is not null);--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_returned_from_credit" CHECK ("payment_allocations"."kind" <> 'release' or "payment_allocations"."returned_split" is null);--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_kind_known" CHECK ("payment_allocations"."kind" in ('invoice', 'refund', 'release'));--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_invoice_names_document" CHECK (("payment_allocations"."kind" in ('invoice', 'release')) = ("payment_allocations"."document_id" is not null));--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_refund_without_split" CHECK ("payment_allocations"."kind" <> 'refund' or "payment_allocations"."split" is null);--> statement-breakpoint
CREATE OR REPLACE FUNCTION "payment_allocation_stays_fixed"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF (new.id, new.tenant_id, new.payment_id, new.kind, new.document_id, new.amount_cents,
		new.allocated_on, new.created_at, new.discount_cents, new.discount_split,
		new.correction_id, new.returned_split)
		IS DISTINCT FROM
		(old.id, old.tenant_id, old.payment_id, old.kind, old.document_id, old.amount_cents,
		old.allocated_on, old.created_at, old.discount_cents, old.discount_split,
		old.correction_id, old.returned_split)
		OR old.split IS NOT NULL
		OR new.split IS NULL
	THEN
		RAISE EXCEPTION 'Eine Zuordnung ändert sich nicht. Eine falsch erfasste Zahlung wird storniert.'
			USING ERRCODE = 'OG021';
	END IF;

	RETURN new;
END;
$$;
