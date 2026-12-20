-- The customer a text of the books is about (#1291, decided by Moritz on
-- 17.12.2026). A line of the cash book without an invoice and an opening
-- booking carry a text somebody typed and no key to anybody: a name in it was
-- in no answer under Art. 15 DSGVO. Such a line may name its customer now,
-- and the answer follows the key, to its reversal as well.
--
-- Lines from before name nobody: both tables are never changed, so none of
-- them gets a customer afterwards.
--
-- The foreign keys are added with no table under FORCE, as 0179 does: a
-- migration runs as the owner, and under FORCE PostgreSQL checks the key
-- against what the policies show. Every value is empty here.
--
-- **Fits the version before it**: it writes neither column, and both take
-- nothing that is there.
ALTER TABLE "journal_entries" ADD COLUMN "customer_id" uuid;--> statement-breakpoint
ALTER TABLE "cash_entries" ADD COLUMN "customer_id" uuid;--> statement-breakpoint
ALTER TABLE "customers" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cash_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_customer_in_tenant" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_customer_in_tenant" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "journal_entries_customer_idx" ON "journal_entries" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE INDEX "cash_entries_customer_idx" ON "cash_entries" USING btree ("tenant_id","customer_id");--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_customer_of_opening" CHECK ("journal_entries"."customer_id" is null or "journal_entries"."kind" = 'opening');--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_customer" CHECK ("cash_entries"."customer_id" is null or "cash_entries"."kind" in ('receipt', 'contribution', 'withdrawal'));--> statement-breakpoint
-- The seal holds it as every other column: written with the booking, changed
-- by nobody after.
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
			new.reverses_id, new.created_by, new.created_at, new.cash_accounting, new.customer_id)
			IS DISTINCT FROM
			(old.id, old.tenant_id, old.chart, old.year, old.number, old.kind, old.booked_on,
			old.document_date, old.text, old.document_id, old.payment_id, old.allocation_id,
			old.reverses_id, old.created_by, old.created_at, old.cash_accounting, old.customer_id)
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
