-- Takes back 0198 (#342): the VAT returns a business handed in.
--
-- What was returned to the tax office stands nowhere else, and the figures
-- worked out again later may be others. The rollback therefore stops while
-- there is a single return. The months it closed stay closed.
--
-- The values of tenant_parameter_key stay, and so do the settings stored under
-- them: the version before does not read them. They go with the rollback of
-- 0125, which makes the type anew (#1525).
--
-- Run as the superuser, like every rollback. The audit log keeps its entries
-- about the table, the same choice as in every earlier rollback.
LOCK TABLE "vat_returns" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "vat_returns") THEN
		RAISE EXCEPTION 'Es gibt abgegebene Umsatzsteuer-Voranmeldungen. Was dem Finanzamt gemeldet wurde, steht nirgends sonst; die Rücknahme von 0198 bricht ab, damit keine verloren geht.';
	END IF;
END
$$;--> statement-breakpoint
DROP TABLE IF EXISTS "vat_returns";--> statement-breakpoint
DROP FUNCTION IF EXISTS "vat_return_of_closed_months"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "payment_allocations_in_open_month" ON "payment_allocations";--> statement-breakpoint
DROP FUNCTION IF EXISTS "payment_allocation_in_open_month"();--> statement-breakpoint
-- As 0165 made it.
CREATE OR REPLACE FUNCTION "lock_journal_year"(p_tenant uuid, p_year integer) RETURNS void
	LANGUAGE sql
	SET search_path = pg_catalog, public, pg_temp
AS $$
	SELECT pg_advisory_xact_lock(hashtextextended('journal-year:' || p_tenant::text || ':' || p_year::text, 0));
$$;--> statement-breakpoint
-- The closing of a month as 0165 has it.
CREATE OR REPLACE FUNCTION "journal_period_as_closed"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.lock_journal_year(new.tenant_id, new.year);

	IF (make_date(new.year, new.month, 1) + interval '1 month')::date
		> (now() AT TIME ZONE 'Europe/Berlin')::date
	THEN
		RAISE EXCEPTION 'Ein Monat wird erst festgeschrieben, wenn er vorbei ist.'
			USING ERRCODE = 'OG019';
	END IF;

	new.locked_by := nullif(current_setting('app.user_id', true), '');
	new.locked_at := now();

	RETURN new;
END;
$$;
