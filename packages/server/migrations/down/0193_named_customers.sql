-- Takes back 0193 (#1291): which customer a line of the cash book or an
-- opening booking is about goes with its column, and an answer under Art. 15
-- DSGVO finds these lines no more. Both tables are never changed, so nothing
-- brings it back later. Write down first what is there:
--
--   select tenant_id, id, number, "on", text, customer_id from cash_entries where customer_id is not null;
--   select tenant_id, id, year, number, text, customer_id from journal_entries where customer_id is not null;
--
-- With the business and the key of the line, which both tables keep: two
-- businesses on one instance may have the same number, day and text.
--
-- It stops while a line of the cash book names a customer. The version before
-- counts no such line as a contact, and its deletion concept could take the
-- file of a customer who was here last week. Only the operator can tell
-- whether that matters, and takes the key out by hand then, as the superuser
-- past the triggers.
DO $$
BEGIN
	ALTER TABLE "cash_entries" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "cash_entries" WHERE "customer_id" IS NOT NULL) THEN
		RAISE EXCEPTION 'Im Kassenbuch nennen Zeilen ihren Kunden. Die Fassung davor zählt sie nicht als Kontakt und könnte einen Kunden zu früh zum Löschen vorschlagen; die Rücknahme von 0193 bricht ab. Welche es sind, zeigt die Abfrage in der Rücknahme.';
	END IF;

	ALTER TABLE "cash_entries" FORCE ROW LEVEL SECURITY;
END
$$;

-- The seal of 0180 first, which does not name the column, then the columns.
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
			new.document_date, new.text, new.document_id, new.payment_id, new.allocation_id,
			new.reverses_id, new.created_by, new.created_at, new.cash_accounting)
			IS DISTINCT FROM
			(old.id, old.tenant_id, old.chart, old.year, old.number, old.kind, old.booked_on,
			old.document_date, old.text, old.document_id, old.payment_id, old.allocation_id,
			old.reverses_id, old.created_by, old.created_at, old.cash_accounting)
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
$$;
ALTER TABLE "cash_entries" DROP CONSTRAINT "cash_entries_customer";
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_customer_of_opening";
DROP INDEX "cash_entries_customer_idx";
DROP INDEX "journal_entries_customer_idx";
ALTER TABLE "cash_entries" DROP CONSTRAINT "cash_entries_customer_in_tenant";
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_customer_in_tenant";
ALTER TABLE "cash_entries" DROP COLUMN "customer_id";
ALTER TABLE "journal_entries" DROP COLUMN "customer_id";
