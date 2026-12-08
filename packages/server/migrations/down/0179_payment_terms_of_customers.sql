-- Takes back 0179. A customer's own payment term and discount and a
-- document's own discount are gone with their columns. The frozen payment
-- term goes with its column; the snapshot still holds it.
--
-- A discount granted with a payment that still stands is booked: without its
-- column the invoice would be open again by its amount beside a booking that
-- settled it. While there is one, this rollback stops. Whoever wants to go
-- back reverses those payments first, which takes their bookings back too;
-- which they are, this shows:
--
--   select p.id, p.received_on, a.document_id, a.discount_cents
--     from payment_allocations a join payments p on p.id = a.payment_id
--    where a.discount_cents > 0 and p.reversed_at is null;
--
-- It stops as well while a document was fixed with version 17 of its
-- content: a snapshot never changes, and the version before cannot read it
-- (opengewerk#1229). Which they are, this shows:
--
--   select document_id from document_snapshots where content ->> 'version' = '17';
DO $$
BEGIN
	ALTER TABLE payments NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE payment_allocations NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE document_snapshots NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM document_snapshots WHERE content ->> 'version' = '17') THEN
		RAISE EXCEPTION 'Es gibt Belege, die mit Fassung 17 ihres Inhalts festgeschrieben wurden. Die Fassung davor kann sie nicht lesen, und ein festgeschriebener Beleg ändert sich nicht; die Rücknahme von 0179 bricht deshalb ab. Welche Belege es sind, zeigt die Abfrage in der Rücknahme von 0179.';
	END IF;

	IF EXISTS (
		SELECT 1 FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
		 WHERE a.discount_cents > 0 AND p.reversed_at IS NULL
	) THEN
		RAISE EXCEPTION 'Es gibt Zahlungen, mit denen Skonto gewährt wurde. Die Rücknahme von 0179 würde es löschen, und die Rechnungen stünden wieder um das Skonto offen; sie bricht deshalb ab. Welche Zahlungen es sind, zeigt die Abfrage in der Rücknahme von 0179.';
	END IF;

	ALTER TABLE payments FORCE ROW LEVEL SECURITY;
	ALTER TABLE payment_allocations FORCE ROW LEVEL SECURITY;
	ALTER TABLE document_snapshots FORCE ROW LEVEL SECURITY;
	-- In the same block as the check: however the rollback runs its
	-- statements, the discount goes only when the check passed.
	ALTER TABLE payment_allocations DROP CONSTRAINT payment_allocations_discount_split;
	ALTER TABLE payment_allocations DROP CONSTRAINT payment_allocations_discount_on_invoice;
	ALTER TABLE payment_allocations DROP CONSTRAINT payment_allocations_discount_not_negative;
	ALTER TABLE payment_allocations DROP COLUMN discount_split;
	ALTER TABLE payment_allocations DROP COLUMN discount_cents;
END
$$;--> statement-breakpoint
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
ALTER TABLE "documents" DROP CONSTRAINT "documents_cash_discount";--> statement-breakpoint
ALTER TABLE "customers" DROP CONSTRAINT "customers_cash_discount";--> statement-breakpoint
ALTER TABLE "customers" DROP CONSTRAINT "customers_payment_term_days";--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN "cash_discount_days";--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN "cash_discount_hundredths";--> statement-breakpoint
ALTER TABLE "customers" DROP COLUMN "cash_discount_days";--> statement-breakpoint
ALTER TABLE "customers" DROP COLUMN "cash_discount_hundredths";--> statement-breakpoint
ALTER TABLE "customers" DROP COLUMN "payment_term_days";--> statement-breakpoint
CREATE OR REPLACE FUNCTION "document_stays_fixed"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	bookkeeping text[] := ARRAY['status', 'updated_at', 'updated_by', 'device_id',
		'version', 'change_sequence'];
	issuing text[] := ARRAY['status', 'updated_at', 'updated_by', 'device_id',
		'version', 'change_sequence', 'number', 'issued_at', 'issued_by'];
	totalling text[] := ARRAY['issued_totals', 'updated_at', 'updated_by', 'device_id',
		'version', 'change_sequence'];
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
	-- The totals of the snapshot, written once it exists (#1035): exactly
	-- those, and with them nothing but the bookkeeping.
	IF new.issued_totals IS DISTINCT FROM old.issued_totals THEN
		IF to_jsonb(new) - totalling IS DISTINCT FROM to_jsonb(old) - totalling
		   OR new.issued_totals IS DISTINCT FROM (
				SELECT s.content -> 'totals' FROM public.document_snapshots s
				WHERE s.tenant_id = new.tenant_id AND s.document_id = new.id
			) THEN
			RAISE EXCEPTION 'Die Summen eines festgeschriebenen Belegs sind die seines Stands bei der Ausstellung und ändern sich nicht.'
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
	-- written. A snapshot without totals, which no version of the application
	-- writes, leaves the document as it is.
	UPDATE public.documents SET issued_totals = new.content -> 'totals'
		WHERE tenant_id = new.tenant_id AND id = new.document_id
			AND issued_totals IS DISTINCT FROM new.content -> 'totals';
	RETURN NULL;
END;
$$;--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_issued_payment_term";--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN "issued_payment_term";
