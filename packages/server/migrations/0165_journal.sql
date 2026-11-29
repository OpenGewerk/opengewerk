-- The journal of a business (opengewerk#321): bookings by double entry on the
-- accounts of its chart, and the months it has closed.
--
-- **`journal_entries`**: a booking, written with its lines and sealed in the
-- same transaction. Sealing is the one change it gets, from no `posted_at` to
-- one, and the trigger on it checks that debit and credit are equal; a
-- trigger at the end of the transaction refuses a booking left open. After it
-- nothing changes the booking and nothing removes it, for every role, the
-- owner of the tables included; a correction is a reversal, which names the
-- booking it cancels and turns its lines round. The number runs within the
-- year of the booking without holes, drawn under a lock of the business and
-- the year.
--
-- **`journal_lines`**: inserted with their booking and never changed. A line
-- on an own account holds it with a key, so the account stays while
-- something is booked on it.
--
-- **`journal_periods`**: a month the business has closed. After it the month
-- takes no booking, and it does not open again. Closing takes the same lock
-- as a booking, so no booking slips in while a month is closed.
--
-- A booking holds the chart of the business with a key on its choice, so the
-- chart does not change once something is booked on it (opengewerk#320).
--
-- Every row is unchangeable from the moment it is entered, which is what
-- Rz. 85 of the GoBD asks for (BMF, 28.11.2019). The GoBD set no day for
-- closing a month; the owner closes it by hand (decided on 29.11.2026).
--
-- **The rights** `journal.read` and `journal.write` go to the owner of every
-- business, as the code gives them to the owner. Row level security is
-- lifted on `tenant_roles` for the statement: an installation migrates as the
-- owner, and under FORCE the owner finds no row (0029, 0095).
--
-- The tables, keys and policies come from the schema. What follows them is
-- written by hand: FORCE, the grants, the audit triggers, the triggers of the
-- journal and the rights. No other row is touched; a version of the
-- application from before this migration reads none of the three tables and
-- neither right.
--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"chart" text NOT NULL,
	"year" integer DEFAULT 0 NOT NULL,
	"number" integer DEFAULT 0 NOT NULL,
	"kind" text NOT NULL,
	"booked_on" date NOT NULL,
	"document_date" date NOT NULL,
	"text" text NOT NULL,
	"document_id" uuid,
	"reverses_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"posted_at" timestamp with time zone,
	CONSTRAINT "journal_entries_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "journal_entries_chart_known" CHECK ("journal_entries"."chart" in ('skr03', 'skr04')),
	CONSTRAINT "journal_entries_kind_known" CHECK ("journal_entries"."kind" in ('regular', 'opening', 'reversal')),
	CONSTRAINT "journal_entries_reversal_names_its_entry" CHECK (("journal_entries"."kind" = 'reversal') = ("journal_entries"."reverses_id" is not null)),
	CONSTRAINT "journal_entries_year_of_day" CHECK ("journal_entries"."year" = extract(year from "journal_entries"."booked_on")::integer),
	CONSTRAINT "journal_entries_number_positive" CHECK ("journal_entries"."number" > 0),
	CONSTRAINT "journal_entries_text_given" CHECK (length(btrim("journal_entries"."text")) between 1 and 60 and "journal_entries"."text" = btrim("journal_entries"."text"))
);
--> statement-breakpoint
ALTER TABLE "journal_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "journal_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"account" text NOT NULL,
	"side" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"tax_key" text,
	"own_account_id" uuid,
	CONSTRAINT "journal_lines_account_digits" CHECK ("journal_lines"."account" ~ '^[0-9]{4}$'),
	CONSTRAINT "journal_lines_side_known" CHECK ("journal_lines"."side" in ('debit', 'credit')),
	CONSTRAINT "journal_lines_amount_within" CHECK ("journal_lines"."amount_cents" > 0 and "journal_lines"."amount_cents" <= 999999999999),
	CONSTRAINT "journal_lines_tax_key_digits" CHECK ("journal_lines"."tax_key" ~ '^[0-9]{1,4}$'),
	CONSTRAINT "journal_lines_position_positive" CHECK ("journal_lines"."position" > 0)
);
--> statement-breakpoint
ALTER TABLE "journal_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "journal_periods" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"month" integer NOT NULL,
	"locked_by" text,
	"locked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_periods_month_known" CHECK ("journal_periods"."month" between 1 and 12)
);
--> statement-breakpoint
ALTER TABLE "journal_periods" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_in_chart_of_tenant" FOREIGN KEY ("tenant_id","chart") REFERENCES "public"."chart_choices"("tenant_id","chart") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_document_in_tenant" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reverses_in_tenant" FOREIGN KEY ("tenant_id","reverses_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_in_tenant" FOREIGN KEY ("tenant_id","entry_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Before the key that points at it; drizzle-kit writes it after the keys.
ALTER TABLE "own_accounts" ADD CONSTRAINT "own_accounts_tenant_id_key" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_own_account_in_tenant" FOREIGN KEY ("tenant_id","own_account_id") REFERENCES "public"."own_accounts"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_periods" ADD CONSTRAINT "journal_periods_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_number" ON "journal_entries" USING btree ("tenant_id","year","number");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_reversal" ON "journal_entries" USING btree ("reverses_id") WHERE "journal_entries"."reverses_id" is not null;--> statement-breakpoint
CREATE INDEX "journal_entries_booked_idx" ON "journal_entries" USING btree ("tenant_id","booked_on");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_lines_position" ON "journal_lines" USING btree ("entry_id","position");--> statement-breakpoint
CREATE INDEX "journal_lines_account_idx" ON "journal_lines" USING btree ("tenant_id","account");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_periods_month" ON "journal_periods" USING btree ("tenant_id","year","month");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "journal_entries" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("journal_entries"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("journal_entries"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "journal_lines" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("journal_lines"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("journal_lines"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "journal_periods" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("journal_periods"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("journal_periods"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "journal_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_periods" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- A booking is inserted and sealed, a line and a closed month only inserted.
-- No DELETE: nothing in the journal goes.
GRANT SELECT, INSERT ON "journal_entries" TO "opengewerk_app";--> statement-breakpoint
GRANT UPDATE ("posted_at") ON "journal_entries" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT ON "journal_lines" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT ON "journal_periods" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "journal_entries"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "journal_lines"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "journal_periods"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint

-- The lock of a business and a year: the number of a booking is drawn under
-- it, and closing a month takes it before it writes, so that a booking and
-- the closing of its month come one after the other and a booking that read
-- the month as open cannot commit after it was closed. Held until the
-- transaction ends.
CREATE FUNCTION "lock_journal_year"(p_tenant uuid, p_year integer) RETURNS void
	LANGUAGE sql
	SET search_path = pg_catalog, public, pg_temp
AS $$
	SELECT pg_advisory_xact_lock(hashtextextended('journal-year:' || p_tenant::text || ':' || p_year::text, 0));
$$;--> statement-breakpoint

-- What a booking gets from the database and not from the request: its year
-- and number, who entered it and when. And what it is refused for before it
-- is written: a month that is closed, a reversal of a reversal.
CREATE FUNCTION "journal_entry_as_entered"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_month integer := extract(month from new.booked_on)::integer;
	v_reverses_kind text;
	v_reverses_sealed timestamptz;
	v_reverses_day date;
BEGIN
	new.year := extract(year from new.booked_on)::integer;

	PERFORM public.lock_journal_year(new.tenant_id, new.year);

	-- Read after the lock: a closing that committed while this waited is seen.
	IF EXISTS (
		SELECT 1 FROM public.journal_periods
		WHERE tenant_id = new.tenant_id AND year = new.year AND month = v_month
	) THEN
		RAISE EXCEPTION 'Der Monat %/% ist festgeschrieben und nimmt keine Buchung mehr an.',
			lpad(v_month::text, 2, '0'), new.year
			USING ERRCODE = 'OG018';
	END IF;

	IF new.reverses_id IS NOT NULL THEN
		-- The key lets a row point at itself; a reversal cancels another booking.
		IF new.reverses_id = new.id THEN
			RAISE EXCEPTION 'Ein Storno hebt eine andere Buchung auf.' USING ERRCODE = 'OG017';
		END IF;

		SELECT kind, posted_at, booked_on INTO v_reverses_kind, v_reverses_sealed, v_reverses_day
		FROM public.journal_entries
		WHERE tenant_id = new.tenant_id AND id = new.reverses_id;

		-- Found, in this business, and written before: one inserted later in
		-- the same statement passes the key at its end, but is not sealed.
		-- The key stays behind this, for a booking of another business.
		IF NOT FOUND THEN
			RAISE EXCEPTION 'Die Buchung, die storniert wird, gibt es nicht.' USING ERRCODE = 'OG017';
		END IF;

		IF v_reverses_kind = 'reversal' THEN
			RAISE EXCEPTION 'Ein Storno wird nicht storniert.' USING ERRCODE = 'OG017';
		END IF;

		-- Only a booking that is sealed: one still open could take lines after
		-- its reversal was sealed, which then cancels it no longer.
		IF v_reverses_sealed IS NULL THEN
			RAISE EXCEPTION 'Storniert wird eine versiegelte Buchung.' USING ERRCODE = 'OG017';
		END IF;

		IF new.booked_on < v_reverses_day THEN
			RAISE EXCEPTION 'Ein Storno steht nicht vor der Buchung, die es aufhebt.' USING ERRCODE = 'OG017';
		END IF;
	END IF;

	SELECT coalesce(max(number), 0) + 1 INTO new.number
	FROM public.journal_entries
	WHERE tenant_id = new.tenant_id AND year = new.year;

	new.created_by := nullif(current_setting('app.user_id', true), '');
	new.created_at := now();
	new.posted_at := NULL;

	RETURN new;
END;
$$;--> statement-breakpoint

CREATE TRIGGER "journal_entries_as_entered" BEFORE INSERT ON "journal_entries"
	FOR EACH ROW EXECUTE FUNCTION "journal_entry_as_entered"();--> statement-breakpoint

-- The one change a booking gets: sealed, once, with nothing else changing.
-- The seal is where the database checks the booking as a whole: lines on both
-- sides, debit and credit equal, and a reversal that turns exactly the lines
-- of the booking it cancels round. Every other change and every removal is
-- refused, whoever asks.
CREATE FUNCTION "journal_entry_sealed_once"() RETURNS trigger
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

CREATE TRIGGER "journal_entries_sealed_once" BEFORE UPDATE OR DELETE ON "journal_entries"
	FOR EACH ROW EXECUTE FUNCTION "journal_entry_sealed_once"();--> statement-breakpoint

-- At the end of the transaction that wrote it, a booking is sealed, or the
-- transaction does not commit.
CREATE FUNCTION "journal_entry_posted_at_end"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM public.journal_entries
		WHERE tenant_id = new.tenant_id AND id = new.id AND posted_at IS NOT NULL
	) THEN
		RAISE EXCEPTION 'Eine Buchung wird mit ihren Zeilen versiegelt, bevor ihre Transaktion endet.'
			USING ERRCODE = 'OG017';
	END IF;

	RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE CONSTRAINT TRIGGER "journal_entries_posted_at_end" AFTER INSERT ON "journal_entries"
	DEFERRABLE INITIALLY DEFERRED
	FOR EACH ROW EXECUTE FUNCTION "journal_entry_posted_at_end"();--> statement-breakpoint

-- A line goes only into a booking that is not sealed yet, which is one the
-- same transaction wrote: no line is added to a booking afterwards. And it
-- holds the own account it is booked on, from the chart of its booking; what
-- the request says about that is overwritten.
CREATE FUNCTION "journal_line_as_entered"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_chart text;
	v_sealed timestamptz;
BEGIN
	SELECT chart, posted_at INTO v_chart, v_sealed FROM public.journal_entries
	WHERE tenant_id = new.tenant_id AND id = new.entry_id;

	-- A booking this transaction does not see is one that another transaction
	-- is still writing, or none of this business. A line goes only into the
	-- booking written here: left to the key, a line could follow a booking that
	-- commits sealed between this check and the key's.
	IF NOT FOUND THEN
		RAISE EXCEPTION 'Eine Zeile kommt mit ihrer Buchung, in derselben Transaktion.'
			USING ERRCODE = 'OG017';
	END IF;

	IF v_sealed IS NOT NULL THEN
		RAISE EXCEPTION 'Eine Buchung ändert sich nicht mehr. Eine Korrektur ist ein Storno.'
			USING ERRCODE = 'OG016';
	END IF;

	SELECT id INTO new.own_account_id FROM public.own_accounts
	WHERE tenant_id = new.tenant_id AND chart = v_chart AND number = new.account;

	RETURN new;
END;
$$;--> statement-breakpoint

CREATE TRIGGER "journal_lines_as_entered" BEFORE INSERT ON "journal_lines"
	FOR EACH ROW EXECUTE FUNCTION "journal_line_as_entered"();--> statement-breakpoint

CREATE FUNCTION "journal_line_stays"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION 'Eine Buchung ändert sich nicht mehr. Eine Korrektur ist ein Storno.'
		USING ERRCODE = 'OG016';
END;
$$;--> statement-breakpoint

CREATE TRIGGER "journal_lines_stay" BEFORE UPDATE OR DELETE ON "journal_lines"
	FOR EACH ROW EXECUTE FUNCTION "journal_line_stays"();--> statement-breakpoint

-- Closing a month: only one that is over, in Germany, under the lock of its
-- year, with who closed it and when from the database.
CREATE FUNCTION "journal_period_as_closed"() RETURNS trigger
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
$$;--> statement-breakpoint

CREATE TRIGGER "journal_periods_as_closed" BEFORE INSERT ON "journal_periods"
	FOR EACH ROW EXECUTE FUNCTION "journal_period_as_closed"();--> statement-breakpoint

CREATE FUNCTION "journal_period_stays"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION 'Ein festgeschriebener Monat bleibt festgeschrieben.' USING ERRCODE = 'OG020';
END;
$$;--> statement-breakpoint

CREATE TRIGGER "journal_periods_stay" BEFORE UPDATE OR DELETE ON "journal_periods"
	FOR EACH ROW EXECUTE FUNCTION "journal_period_stays"();--> statement-breakpoint

-- TRUNCATE never touches the rows one by one, so the row triggers do not see
-- it; it gets a trigger of its own, as the audit log has.
CREATE FUNCTION "journal_not_emptied"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION 'Das Journal wird nicht geleert.' USING ERRCODE = 'OG016';
END;
$$;--> statement-breakpoint

CREATE TRIGGER "journal_entries_not_emptied" BEFORE TRUNCATE ON "journal_entries"
	FOR EACH STATEMENT EXECUTE FUNCTION "journal_not_emptied"();--> statement-breakpoint
CREATE TRIGGER "journal_lines_not_emptied" BEFORE TRUNCATE ON "journal_lines"
	FOR EACH STATEMENT EXECUTE FUNCTION "journal_not_emptied"();--> statement-breakpoint
CREATE TRIGGER "journal_periods_not_emptied" BEFORE TRUNCATE ON "journal_periods"
	FOR EACH STATEMENT EXECUTE FUNCTION "journal_not_emptied"();--> statement-breakpoint

-- An own account keeps its number and its chart. A line of the journal names
-- its account by the number, and a reversal finds the own account again by
-- it; renumbered, a reversal would land on whatever account took the number
-- next. The business changes the name, nothing else (#320 offers no more).
REVOKE UPDATE ON "own_accounts" FROM "opengewerk_app";--> statement-breakpoint
GRANT UPDATE ("name", "updated_at") ON "own_accounts" TO "opengewerk_app";--> statement-breakpoint

ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_append("rights", 'journal.read')
 WHERE "key" = 'owner' AND NOT ('journal.read' = ANY ("rights"));--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_append("rights", 'journal.write')
 WHERE "key" = 'owner' AND NOT ('journal.write' = ANY ("rights"));--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
