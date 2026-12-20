-- VAT returns handed in (opengewerk#342), and the settings they go by: for how
-- many months a return is, the extension and the special prepayment for it.
--
-- **What the database holds itself.** A return is written once, for months that
-- are closed, and stays as it was handed in: neither changed nor removed,
-- whoever owns the table. The figures stand in it, so that what was returned
-- can be read when a later version works something out another way.
--
-- And a payment made due without any tax books nothing, so nothing kept it out
-- of a month that was closed while it was being written: it stood in neither
-- return. Like a booking, it now waits for the closing and is refused.
--
-- And the lock of a year comes after the counter of the sync and the chain of
-- the log, in the order a payment takes them: it writes its row, which locks
-- the two, and then books. What began with the journal took them the other way
-- round, a reversal, a booking by hand, the closing of a month, and beside a
-- payment the two waited for each other until PostgreSQL broke one off.
--
-- The table, its key and the policy come from the schema; what follows them is
-- written by hand, and `IF NOT EXISTS`, because the rollback leaves the values.
-- **Fits the version before it**, which reads neither the table nor the settings.
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'vat_return.months' BEFORE 'report.mail_on_signature';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'vat_return.extension' BEFORE 'report.mail_on_signature';--> statement-breakpoint
ALTER TYPE "public"."tenant_parameter_key" ADD VALUE IF NOT EXISTS 'vat_return.special_prepayment_cents' BEFORE 'report.mail_on_signature';--> statement-breakpoint
CREATE TABLE "vat_returns" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"month" integer NOT NULL,
	"months" integer NOT NULL,
	"filed_on" date NOT NULL,
	"payable_cents" bigint NOT NULL,
	"figures" jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vat_returns_period_known" CHECK (("vat_returns"."months" = 1 and "vat_returns"."month" between 1 and 12) or ("vat_returns"."months" = 3 and "vat_returns"."month" in (1, 4, 7, 10)))
);
--> statement-breakpoint
ALTER TABLE "vat_returns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "vat_returns" ADD CONSTRAINT "vat_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vat_returns_period" ON "vat_returns" USING btree ("tenant_id","year","month");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "vat_returns" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("vat_returns"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("vat_returns"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "vat_returns" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT ON "vat_returns" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "vat_returns"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
-- Who handed it in, from the request and from nothing else.
CREATE TRIGGER "vat_returns_record_author" BEFORE INSERT ON "vat_returns"
	FOR EACH ROW EXECUTE FUNCTION "record_note_author"();--> statement-breakpoint
-- A return of another business is not seen here and refused by the policy. The
-- months are counted as they stand for whoever writes: closed by the same
-- transaction, they are closed.
CREATE FUNCTION "vat_return_of_closed_months"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF tg_op <> 'INSERT' THEN
		RAISE EXCEPTION 'Eine abgegebene Voranmeldung bleibt, wie sie abgegeben ist.'
			USING ERRCODE = 'check_violation';
	END IF;

	IF (
		SELECT count(*) FROM public.journal_periods
		WHERE tenant_id = new.tenant_id AND year = new.year
			AND month BETWEEN new.month AND new.month + new.months - 1
	) <> new.months THEN
		RAISE EXCEPTION 'Abgegeben wird eine Voranmeldung nur für festgeschriebene Monate.'
			USING ERRCODE = 'check_violation';
	END IF;

	-- A month belongs to one return, also where a business went from quarters to
	-- months. Looked up once nobody else is writing one for this year.
	PERFORM public.lock_journal_year(new.tenant_id, new.year);

	IF EXISTS (
		SELECT 1 FROM public.vat_returns
		WHERE tenant_id = new.tenant_id AND year = new.year
			AND month <= new.month + new.months - 1 AND month + months - 1 >= new.month
	) THEN
		RAISE EXCEPTION 'Für einen dieser Monate ist schon eine Voranmeldung abgegeben.'
			USING ERRCODE = 'unique_violation', CONSTRAINT = 'vat_returns_period';
	END IF;

	RETURN new;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "vat_returns_as_filed" BEFORE INSERT OR UPDATE OR DELETE ON "vat_returns"
	FOR EACH ROW EXECUTE FUNCTION "vat_return_of_closed_months"();--> statement-breakpoint
-- TRUNCATE asks no trigger of the rows, as with the journal (0165).
CREATE TRIGGER "vat_returns_not_emptied" BEFORE TRUNCATE ON "vat_returns"
	FOR EACH STATEMENT EXECUTE FUNCTION "journal_not_emptied"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "lock_journal_year"(p_tenant uuid, p_year integer) RETURNS void
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- It takes the two in their order, for the tenant of the transaction alone;
	-- without one, as on the console, nothing runs beside it.
	IF p_tenant::text = current_setting('app.tenant_id', true) THEN
		PERFORM public.file_naming_lock(p_tenant);
	END IF;

	PERFORM pg_advisory_xact_lock(hashtextextended('journal-year:' || p_tenant::text || ':' || p_year::text, 0));
END;
$$;--> statement-breakpoint
-- As 0165 has it, but for the moment of the closing: that of the closing itself,
-- once it has the lock, and not the beginning of its transaction. A payment at
-- 0 % books no tax and finds its month by that moment. One that was through
-- while the closing still waited came before it, and belongs to the month.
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
	new.locked_at := clock_timestamp();

	RETURN new;
END;
$$;--> statement-breakpoint
-- The month an allocation counts in: its own, or the first after it that was
-- open when its transaction began, as `journalDays` reads it later. Closed
-- since then, the closing did not see this row, and no later month would.
CREATE FUNCTION "payment_allocation_in_open_month"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_month date := date_trunc('month', new.allocated_on)::date;
BEGIN
	WHILE EXISTS (
		SELECT 1 FROM public.journal_periods
		WHERE tenant_id = new.tenant_id AND year = extract(year from v_month)
			AND month = extract(month from v_month) AND locked_at <= now()
	) LOOP
		v_month := (v_month + interval '1 month')::date;
	END LOOP;

	PERFORM public.lock_journal_year(new.tenant_id, extract(year from v_month)::integer);

	-- Read after the lock, as with a booking (0165).
	IF EXISTS (
		SELECT 1 FROM public.journal_periods
		WHERE tenant_id = new.tenant_id AND year = extract(year from v_month)
			AND month = extract(month from v_month)
	) THEN
		RAISE EXCEPTION 'Der Monat % ist gerade festgeschrieben worden. Bitte noch einmal speichern, dann zählt die Zahlung im nächsten offenen Monat.',
			to_char(v_month, 'MM/YYYY')
			USING ERRCODE = 'OG018';
	END IF;

	RETURN NULL;
END;
$$;--> statement-breakpoint
-- After the row, and by its name behind `audit_changes`: the references and the
-- log have their locks by then, as for every other row.
CREATE TRIGGER "payment_allocations_in_open_month" AFTER INSERT ON "payment_allocations"
	FOR EACH ROW EXECUTE FUNCTION "payment_allocation_in_open_month"();
