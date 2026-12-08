-- Takes back 0180: the taxation a booking was made under goes with its
-- column. The version before reads it from the lines of the booking, where
-- they tell it, and from the setting of today where they do not.
-- The seal of 0167 first, which does not name the column, then the column.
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
			new.reverses_id, new.created_by, new.created_at)
			IS DISTINCT FROM
			(old.id, old.tenant_id, old.chart, old.year, old.number, old.kind, old.booked_on,
			old.document_date, old.text, old.document_id, old.payment_id, old.allocation_id,
			old.reverses_id, old.created_by, old.created_at)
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
ALTER TABLE "journal_entries" DROP COLUMN "cash_accounting";
