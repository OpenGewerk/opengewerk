-- Takes the open items out again, back to how 0166 left things.
--
-- A payment goes back to being an amount on one invoice, which 0168's
-- rollback has given it again. What the payments booked into the journal
-- cannot be taken back: a booking is never removed (§ 147 AO). So the
-- rollback stops while a booking names a payment, and while a payment is
-- reversed, which the table before 0167 cannot say, and while a payment does
-- not go whole to the one invoice it names, which the table before 0167 would
-- show as paid in full. A rollback of a business that has booked payments is
-- for a test database.
--
-- Run as the superuser with the application stopped, like every rollback, so
-- that nothing is written between the check and the drop. The audit log keeps its entries
-- about the allocations, the same choice as in every earlier rollback.
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "journal_entries" WHERE "payment_id" IS NOT NULL)
		OR EXISTS (SELECT 1 FROM "payments" WHERE "reversed_at" IS NOT NULL OR "document_id" IS NULL)
		OR EXISTS (
			SELECT 1 FROM "payments" p
			WHERE (SELECT count(*) FROM "payment_allocations" a WHERE a.payment_id = p.id) <> 1
				OR NOT EXISTS (SELECT 1 FROM "payment_allocations" a
					WHERE a.payment_id = p.id AND a.kind = 'invoice'
						AND a.document_id = p.document_id AND a.amount_cents = p.amount_cents
						AND a.allocated_on = p.received_on)
		)
	THEN
		RAISE EXCEPTION 'Es gibt gebuchte, stornierte oder verteilte Zahlungen. Die Rücknahme bricht ab, damit die Bücher stimmen.';
	END IF;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "payments_stay_fixed" ON "payments";--> statement-breakpoint
DROP FUNCTION IF EXISTS "payment_stays_fixed"();--> statement-breakpoint
DROP INDEX IF EXISTS "journal_entries_payment";--> statement-breakpoint
DROP INDEX IF EXISTS "journal_entries_allocation";--> statement-breakpoint
DROP INDEX IF EXISTS "journal_entries_returned";--> statement-breakpoint
DROP INDEX IF EXISTS "journal_entries_payment_idx";--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT IF EXISTS "journal_entries_allocation_with_payment";--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT IF EXISTS "journal_entries_payment_in_tenant";--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT IF EXISTS "journal_entries_allocation_in_tenant";--> statement-breakpoint
DROP TABLE IF EXISTS "payment_allocations";--> statement-breakpoint
DROP FUNCTION IF EXISTS "payment_allocation_stays_fixed"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "payment_allocation_goes_unbooked"();--> statement-breakpoint
-- The seal of 0165, which knows neither column. The column is dropped after
-- it, since the seal of 0167 names it.
CREATE OR REPLACE FUNCTION "journal_entry_sealed_once"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_lines integer;
	v_debit bigint;
	v_credit bigint;
BEGIN
	IF tg_op = 'DELETE'
		OR old.posted_at IS NOT NULL
		OR new.posted_at IS NULL
		OR (new.id, new.tenant_id, new.chart, new.year, new.number, new.kind, new.booked_on,
			new.document_date, new.text, new.document_id, new.reverses_id, new.created_by, new.created_at)
			IS DISTINCT FROM
			(old.id, old.tenant_id, old.chart, old.year, old.number, old.kind, old.booked_on,
			old.document_date, old.text, old.document_id, old.reverses_id, old.created_by, old.created_at)
	THEN
		RAISE EXCEPTION 'Eine Buchung ändert sich nicht mehr. Eine Korrektur ist ein Storno.'
			USING ERRCODE = 'OG016';
	END IF;

	SELECT count(*),
		coalesce(sum(amount_cents) FILTER (WHERE side = 'debit'), 0),
		coalesce(sum(amount_cents) FILTER (WHERE side = 'credit'), 0)
	INTO v_lines, v_debit, v_credit
	FROM public.journal_lines
	WHERE tenant_id = new.tenant_id AND entry_id = new.id;

	IF v_lines < 2 OR v_debit = 0 OR v_credit = 0 THEN
		RAISE EXCEPTION 'Eine Buchung hat Zeilen im Soll und im Haben.' USING ERRCODE = 'OG017';
	END IF;

	IF v_debit <> v_credit THEN
		RAISE EXCEPTION 'Soll und Haben einer Buchung sind nicht gleich.' USING ERRCODE = 'OG017';
	END IF;

	IF new.reverses_id IS NOT NULL AND (
		EXISTS (
			(SELECT account, CASE side WHEN 'debit' THEN 'credit' ELSE 'debit' END, amount_cents, tax_key
			FROM public.journal_lines WHERE tenant_id = new.tenant_id AND entry_id = new.reverses_id)
			EXCEPT ALL
			(SELECT account, side, amount_cents, tax_key
			FROM public.journal_lines WHERE tenant_id = new.tenant_id AND entry_id = new.id)
		)
		OR EXISTS (
			(SELECT account, side, amount_cents, tax_key
			FROM public.journal_lines WHERE tenant_id = new.tenant_id AND entry_id = new.id)
			EXCEPT ALL
			(SELECT account, CASE side WHEN 'debit' THEN 'credit' ELSE 'debit' END, amount_cents, tax_key
			FROM public.journal_lines WHERE tenant_id = new.tenant_id AND entry_id = new.reverses_id)
		)
	) THEN
		RAISE EXCEPTION 'Ein Storno kehrt genau die Zeilen der Buchung um, die es aufhebt.'
			USING ERRCODE = 'OG017';
	END IF;

	new.posted_at := now();

	RETURN new;
END;
$$;--> statement-breakpoint
ALTER TABLE "journal_entries" DROP COLUMN IF EXISTS "payment_id";--> statement-breakpoint
ALTER TABLE "journal_entries" DROP COLUMN IF EXISTS "allocation_id";--> statement-breakpoint
-- The one booking per document of 0166; dropping the column took the narrower one of 0167.
DROP INDEX IF EXISTS "journal_entries_document";--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_document" ON "journal_entries" USING btree ("tenant_id","document_id") WHERE "journal_entries"."document_id" is not null and "journal_entries"."kind" = 'regular';--> statement-breakpoint
REVOKE UPDATE ("journal", "reversed_on", "reversed_at") ON "payments" FROM "opengewerk_app";--> statement-breakpoint
DROP INDEX IF EXISTS "payments_customer_idx";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT IF EXISTS "payments_customer_in_tenant";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT IF EXISTS "payments_tenant_id_key";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT IF EXISTS "payments_account_known";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT IF EXISTS "payments_journal_known";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT IF EXISTS "payments_reversed_together";--> statement-breakpoint
ALTER TABLE "payments" DROP COLUMN IF EXISTS "customer_id";--> statement-breakpoint
ALTER TABLE "payments" DROP COLUMN IF EXISTS "account";--> statement-breakpoint
ALTER TABLE "payments" DROP COLUMN IF EXISTS "journal";--> statement-breakpoint
ALTER TABLE "payments" DROP COLUMN IF EXISTS "reversed_on";--> statement-breakpoint
ALTER TABLE "payments" DROP COLUMN IF EXISTS "reversed_at";--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "document_id" SET NOT NULL;
