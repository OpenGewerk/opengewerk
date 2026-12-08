-- Payment terms of a customer and the cash discount (#329): a customer's own
-- term and discount between the business's setting and a document's own, a
-- document's own discount, and the discount granted with an allocation of a
-- payment, which settles the invoice together with the amount.
--
-- An issued document carries the payment term it froze, with the cash
-- discount, as it carries its totals since 0159: its head shows what it went
-- out with and not what its customer has today. The documents issued before
-- get theirs here, under the same care for FORCE as in 0159.
ALTER TABLE "customers" ADD COLUMN "payment_term_days" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "cash_discount_hundredths" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "cash_discount_days" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "cash_discount_hundredths" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "cash_discount_days" integer;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD COLUMN "discount_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD COLUMN "discount_split" jsonb;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "issued_payment_term" jsonb;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_payment_term_days" CHECK ("customers"."payment_term_days" is null
        or "customers"."payment_term_days" between 0 and 365);--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_cash_discount" CHECK (("customers"."cash_discount_hundredths" is null) = ("customers"."cash_discount_days" is null)
        and ("customers"."cash_discount_hundredths" is null
          or ("customers"."cash_discount_hundredths" between 1 and 2000
            and "customers"."cash_discount_days" between 1 and 365)))--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_cash_discount" CHECK (("documents"."cash_discount_hundredths" is null) = ("documents"."cash_discount_days" is null)
        and ("documents"."cash_discount_hundredths" is null
          or ("documents"."cash_discount_hundredths" = 0 and "documents"."cash_discount_days" = 0)
          or ("documents"."cash_discount_hundredths" between 1 and 2000
            and "documents"."cash_discount_days" between 1 and 365)))--> statement-breakpoint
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
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "document_stays_fixed"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	bookkeeping text[] := ARRAY['status', 'updated_at', 'updated_by', 'device_id',
		'version', 'change_sequence'];
	issuing text[] := ARRAY['status', 'updated_at', 'updated_by', 'device_id',
		'version', 'change_sequence', 'number', 'issued_at', 'issued_by'];
	totalling text[] := ARRAY['issued_totals', 'issued_payment_term', 'updated_at',
		'updated_by', 'device_id', 'version', 'change_sequence'];
BEGIN
	-- Emptied with its customer once nothing holds it (#845), never deleted.
	IF tg_op = 'UPDATE' AND old.customer_id = new.customer_id
	   AND public.customer_erasing(old.customer_id) THEN
		RETURN new;
	END IF;

	IF tg_op = 'DELETE' THEN
		IF old.status = 'signed' THEN
			RAISE EXCEPTION 'Ein unterschriebener Beleg wird nicht gelöscht.'
				USING ERRCODE = 'OG001';
		END IF;
		IF old.status <> 'draft' THEN
			RAISE EXCEPTION 'Ein festgeschriebener Beleg wird nicht gelöscht, sondern storniert.'
				USING ERRCODE = 'OG001';
		END IF;
		RETURN old;
	END IF;
	IF old.status = 'draft' THEN
		RETURN new;
	END IF;
	-- The totals and the payment term of the snapshot, written once it exists
	-- (#1035, #329): exactly those, and with them nothing but the bookkeeping.
	IF new.issued_totals IS DISTINCT FROM old.issued_totals
	   OR new.issued_payment_term IS DISTINCT FROM old.issued_payment_term THEN
		IF to_jsonb(new) - totalling IS DISTINCT FROM to_jsonb(old) - totalling
		   OR new.issued_totals IS DISTINCT FROM (
				SELECT s.content -> 'totals' FROM public.document_snapshots s
				WHERE s.tenant_id = new.tenant_id AND s.document_id = new.id
			)
		   OR new.issued_payment_term IS DISTINCT FROM (
				SELECT nullif(s.content -> 'paymentTerm', 'null'::jsonb) FROM public.document_snapshots s
				WHERE s.tenant_id = new.tenant_id AND s.document_id = new.id
			) THEN
			RAISE EXCEPTION 'Die Summen und das Zahlungsziel eines festgeschriebenen Belegs sind die seines Stands bei der Ausstellung und ändern sich nicht.'
				USING ERRCODE = 'OG001';
		END IF;
		RETURN new;
	END IF;
	IF old.status = 'signed' THEN
		IF new.status = 'issued' AND to_jsonb(new) - issuing IS NOT DISTINCT FROM to_jsonb(old) - issuing THEN
			RETURN new;
		END IF;
		RAISE EXCEPTION 'Ein unterschriebener Beleg wird nicht mehr geändert. Festschreiben lässt er sich noch.'
			USING ERRCODE = 'OG001';
	END IF;
	IF old.status = 'issued' AND new.status = 'cancelled' THEN
		IF to_jsonb(new) - bookkeeping IS DISTINCT FROM to_jsonb(old) - bookkeeping THEN
			RAISE EXCEPTION 'Beim Stornieren darf sich außer dem Status nichts ändern.'
				USING ERRCODE = 'OG001';
		END IF;
		RETURN new;
	END IF;
	RAISE EXCEPTION 'Ein festgeschriebener Beleg wird nicht geändert, sondern storniert und neu ausgestellt.'
		USING ERRCODE = 'OG001';
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "document_takes_its_issued_totals"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- Only where it changes something: an update that changes nothing meets the
	-- last refusal of `document_stays_fixed`, and the snapshot would not be
	-- written. The payment term goes with the totals (#329); a snapshot that
	-- states none leaves the column empty.
	UPDATE public.documents
		SET issued_totals = new.content -> 'totals',
			issued_payment_term = nullif(new.content -> 'paymentTerm', 'null'::jsonb)
		WHERE tenant_id = new.tenant_id AND id = new.document_id
			AND (issued_totals IS DISTINCT FROM new.content -> 'totals'
				OR issued_payment_term IS DISTINCT FROM nullif(new.content -> 'paymentTerm', 'null'::jsonb));
	RETURN NULL;
END;
$$;--> statement-breakpoint
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_snapshots" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "documents" d
	SET "issued_payment_term" = nullif(s.content -> 'paymentTerm', 'null'::jsonb)
	FROM "document_snapshots" s
	WHERE s.tenant_id = d.tenant_id AND s.document_id = d.id
		AND d.status IN ('issued', 'cancelled')
		AND d.issued_payment_term IS DISTINCT FROM nullif(s.content -> 'paymentTerm', 'null'::jsonb);--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "audit_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_snapshots" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_issued_payment_term" CHECK ("documents"."issued_payment_term" is null or "documents"."status" in ('issued', 'cancelled'));
