-- Payment terms of a customer and the cash discount (#329): a customer's own
-- term and discount between the business's setting and a document's own, a
-- document's own discount, and the discount granted with an allocation of a
-- payment, which settles the invoice together with the amount.
ALTER TABLE "customers" ADD COLUMN "payment_term_days" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "cash_discount_hundredths" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "cash_discount_days" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "cash_discount_hundredths" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "cash_discount_days" integer;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD COLUMN "discount_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD COLUMN "discount_split" jsonb;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_payment_term_days" CHECK ("customers"."payment_term_days" is null
        or "customers"."payment_term_days" between 0 and 365);--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_cash_discount" CHECK (("customers"."cash_discount_hundredths" is null and "customers"."cash_discount_days" is null)
        or ("customers"."cash_discount_hundredths" between 1 and 2000
          and "customers"."cash_discount_days" between 1 and 365));--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_cash_discount" CHECK (("documents"."cash_discount_hundredths" is null and "documents"."cash_discount_days" is null)
        or ("documents"."cash_discount_hundredths" = 0 and "documents"."cash_discount_days" = 0)
        or ("documents"."cash_discount_hundredths" between 1 and 2000
          and "documents"."cash_discount_days" between 1 and 365));--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_discount_not_negative" CHECK ("payment_allocations"."discount_cents" >= 0);--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_discount_on_invoice" CHECK ("payment_allocations"."kind" = 'invoice' or "payment_allocations"."discount_cents" = 0);--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_discount_split" CHECK (("payment_allocations"."discount_cents" = 0) = ("payment_allocations"."discount_split" is null));--> statement-breakpoint
-- An allocation still changes in one way only, the part of its invoice it
-- pays filled in once (0167); the discount granted with it is fixed from the
-- start, like its amount.
CREATE OR REPLACE FUNCTION "payment_allocation_stays_fixed"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF (new.id, new.tenant_id, new.payment_id, new.kind, new.document_id, new.amount_cents,
		new.allocated_on, new.created_at, new.discount_cents, new.discount_split)
		IS DISTINCT FROM
		(old.id, old.tenant_id, old.payment_id, old.kind, old.document_id, old.amount_cents,
		old.allocated_on, old.created_at, old.discount_cents, old.discount_split)
		OR old.split IS NOT NULL
		OR new.split IS NULL
	THEN
		RAISE EXCEPTION 'Eine Zuordnung ändert sich nicht. Eine falsch erfasste Zahlung wird storniert.'
			USING ERRCODE = 'OG021';
	END IF;

	RETURN new;
END;
$$;
