-- Takes back 0179. A customer's own payment term and discount, a document's
-- own discount and every discount granted with a payment are gone with their
-- columns; an invoice settled with a discount is open again by its amount.
CREATE OR REPLACE FUNCTION "payment_allocation_stays_fixed"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF (new.id, new.tenant_id, new.payment_id, new.kind, new.document_id, new.amount_cents,
		new.allocated_on, new.created_at)
		IS DISTINCT FROM
		(old.id, old.tenant_id, old.payment_id, old.kind, old.document_id, old.amount_cents,
		old.allocated_on, old.created_at)
		OR old.split IS NOT NULL
		OR new.split IS NULL
	THEN
		RAISE EXCEPTION 'Eine Zuordnung ändert sich nicht. Eine falsch erfasste Zahlung wird storniert.'
			USING ERRCODE = 'OG021';
	END IF;

	RETURN new;
END;
$$;--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_discount_split";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_discount_on_invoice";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_discount_not_negative";--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_cash_discount";--> statement-breakpoint
ALTER TABLE "customers" DROP CONSTRAINT "customers_cash_discount";--> statement-breakpoint
ALTER TABLE "customers" DROP CONSTRAINT "customers_payment_term_days";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP COLUMN "discount_split";--> statement-breakpoint
ALTER TABLE "payment_allocations" DROP COLUMN "discount_cents";--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN "cash_discount_days";--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN "cash_discount_hundredths";--> statement-breakpoint
ALTER TABLE "customers" DROP COLUMN "cash_discount_days";--> statement-breakpoint
ALTER TABLE "customers" DROP COLUMN "cash_discount_hundredths";--> statement-breakpoint
ALTER TABLE "customers" DROP COLUMN "payment_term_days";
