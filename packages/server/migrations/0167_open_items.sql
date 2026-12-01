-- Open items, #327. A payment becomes money a customer paid, with the account
-- it came in on, and `payment_allocations` says where it went: an amount on an
-- invoice, or paid back from the customer's credit. What no allocation takes
-- is the customer's credit (decided by Moritz on 30.11.2026). Each payment and
-- each allocation books into the journal of #321, which names them in
-- `payment_id` and `allocation_id`.
--
-- The payments recorded at an invoice since #189 become the same payments
-- (decided on 30.11.2026): each gets its customer and one allocation on its
-- invoice, on the day it came in. 0168 then takes `document_id` away. Their
-- part of the invoice, net and tax by rate (`split`), stays empty here: it is
-- worked out from what the invoice billed, which the content of older
-- versions holds only through `currentContent`, so the server fills it in
-- once, in the order the payments came in, and books those that came after
-- the business chose its chart (`journal` 'pending'). Those from before stay
-- outside the journal, as the documents from before do.
--
-- A booked payment is never removed: one recorded by mistake is reversed and
-- its row stays. So `payments` takes an UPDATE of the reversal and of the
-- state of its booking, and `payment_allocations` one of an empty `split`;
-- the triggers below refuse every other change. DELETE stays granted for the
-- erasure of a customer, which takes only payments outside the journal; the
-- keys of the journal hold the others.
--
-- Everything down to the policy comes from the schema. What follows it is
-- written by hand: the data of the payments from before, the grants, FORCE,
-- the audit trigger, the triggers that keep both tables fixed, and the seal of
-- a booking, which now compares the two new columns as well. An installation
-- migrates as the owner of the tables, under FORCE, where the update would
-- meet no row and a new key would find no row it points at: the tables it
-- touches go without FORCE for it and get it back right after.

CREATE TABLE "payment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"document_id" uuid,
	"amount_cents" integer NOT NULL,
	"allocated_on" date NOT NULL,
	"split" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_allocations_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "payment_allocations_amount_positive" CHECK ("payment_allocations"."amount_cents" > 0),
	CONSTRAINT "payment_allocations_kind_known" CHECK ("payment_allocations"."kind" in ('invoice', 'refund')),
	CONSTRAINT "payment_allocations_invoice_names_document" CHECK (("payment_allocations"."kind" = 'invoice') = ("payment_allocations"."document_id" is not null)),
	CONSTRAINT "payment_allocations_refund_without_split" CHECK ("payment_allocations"."kind" = 'invoice' or "payment_allocations"."split" is null)
);
--> statement-breakpoint
ALTER TABLE "payment_allocations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "document_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "payment_id" uuid;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "allocation_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "customer_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "account" text DEFAULT 'bank' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "journal" text DEFAULT 'booked' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reversed_on" date;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reversed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_allocations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_snapshots" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customers" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chart_choices" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
-- Whose money it was: the customer of the invoice it was recorded on. And
-- whether it books: only what was recorded once the business kept a journal.
UPDATE "payments" p
	SET "customer_id" = d.customer_id,
		"journal" = CASE WHEN EXISTS (
				SELECT 1 FROM "chart_choices" c
				WHERE c.tenant_id = p.tenant_id AND c.created_at <= p.created_at
			) THEN 'pending' ELSE 'outside' END
	FROM "documents" d
	WHERE d.tenant_id = p.tenant_id AND d.id = p.document_id;--> statement-breakpoint
-- Where it went: the invoice it was recorded on. Except a payment recorded on
-- a progress invoice after an issued final invoice had taken that one off
-- (`late`): the final invoice took off what had come in on it by then and
-- asks for the rest itself. Such a payment first makes up, on the progress
-- invoice, what the final invoice took off as received there and the
-- payments recorded before it no longer add up to, because one was removed
-- and recorded anew; then it goes to the final invoice, up to what that asks
-- beyond the payments recorded on it; what is left is the customer's credit.
-- Whole on the progress invoice it would book its tax or revenue a second
-- time, whole on the final invoice it could be more than that asks. A final
-- invoice froze since content version 4 what it bills, since version 10 what
-- came in on each progress invoice; before that it took off what one billed.
INSERT INTO "payment_allocations"
		("tenant_id", "payment_id", "kind", "document_id", "amount_cents", "allocated_on", "created_at")
WITH "late" AS (
	SELECT DISTINCT ON (p.id)
		p.id, p.tenant_id, p.amount_cents, p.received_on, p.created_at,
		pd.id AS progress_id, f.id AS final_id, s.created_at AS final_issued_at,
		coalesce((d -> 'received' ->> 'grossCents')::integer, (d -> 'billed' ->> 'grossCents')::integer, 0) AS taken_off,
		coalesce((s.content -> 'billed' ->> 'grossCents')::integer, 0) AS final_billed
	FROM "payments" p
	JOIN "documents" pd ON pd.tenant_id = p.tenant_id AND pd.id = p.document_id
	JOIN "documents" f ON f.tenant_id = p.tenant_id AND f.kind = 'final_invoice' AND f.status = 'issued'
		AND f.deleted_at IS NULL AND f.customer_id = pd.customer_id
	JOIN "document_snapshots" s ON s.tenant_id = f.tenant_id AND s.document_id = f.id
		AND s.created_at < p.created_at
	CROSS JOIN LATERAL jsonb_array_elements(
		CASE jsonb_typeof(s.content -> 'deductions') WHEN 'array' THEN s.content -> 'deductions' ELSE '[]'::jsonb END
	) d
	WHERE d ->> 'number' = pd.number
	ORDER BY p.id, s.created_at
), "on_progress" AS (
	SELECT l.*,
		least(l.amount_cents, greatest(0,
			greatest(0, l.taken_off - coalesce((
				SELECT sum(e.amount_cents) FROM "payments" e
				WHERE e.tenant_id = l.tenant_id AND e.document_id = l.progress_id
					AND e.created_at < l.final_issued_at
			), 0))
			- coalesce(sum(l.amount_cents) OVER (
				PARTITION BY l.tenant_id, l.final_id, l.progress_id ORDER BY l.created_at, l.id
				ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
			), 0)
		)) AS progress_cents
	FROM "late" l
), "on_final" AS (
	SELECT o.*,
		least(o.amount_cents - o.progress_cents, greatest(0,
			greatest(0, o.final_billed - coalesce((
				SELECT sum(e.amount_cents) FROM "payments" e
				WHERE e.tenant_id = o.tenant_id AND e.document_id = o.final_id
			), 0))
			- coalesce(sum(o.amount_cents - o.progress_cents) OVER (
				PARTITION BY o.tenant_id, o.final_id ORDER BY o.created_at, o.id
				ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
			), 0)
		)) AS final_cents
	FROM "on_progress" o
)
SELECT p.tenant_id, p.id, 'invoice', p.document_id, p.amount_cents, p.received_on, p.created_at
	FROM "payments" p
	WHERE NOT EXISTS (SELECT 1 FROM "late" l WHERE l.id = p.id)
UNION ALL
SELECT o.tenant_id, o.id, 'invoice', o.progress_id, o.progress_cents, o.received_on, o.created_at
	FROM "on_final" o WHERE o.progress_cents > 0
UNION ALL
SELECT o.tenant_id, o.id, 'invoice', o.final_id, o.final_cents, o.received_on, o.created_at
	FROM "on_final" o WHERE o.final_cents > 0;--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "customer_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_id_key" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_in_tenant" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."payments"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_document_in_tenant" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_allocations_payment_idx" ON "payment_allocations" USING btree ("tenant_id","payment_id");--> statement-breakpoint
CREATE INDEX "payment_allocations_document_idx" ON "payment_allocations" USING btree ("tenant_id","document_id");--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_payment_in_tenant" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."payments"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_allocation_in_tenant" FOREIGN KEY ("tenant_id","allocation_id") REFERENCES "public"."payment_allocations"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_customer_in_tenant" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chart_choices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_snapshots" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_allocations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_payment" ON "journal_entries" USING btree ("tenant_id","payment_id") WHERE "journal_entries"."payment_id" is not null and "journal_entries"."allocation_id" is null and "journal_entries"."kind" = 'regular';--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_allocation" ON "journal_entries" USING btree ("tenant_id","allocation_id") WHERE "journal_entries"."allocation_id" is not null and "journal_entries"."document_id" is null and "journal_entries"."kind" = 'regular';--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_returned" ON "journal_entries" USING btree ("tenant_id","document_id","allocation_id") WHERE "journal_entries"."document_id" is not null and "journal_entries"."allocation_id" is not null and "journal_entries"."kind" = 'regular';--> statement-breakpoint
DROP INDEX "journal_entries_document";--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_document" ON "journal_entries" USING btree ("tenant_id","document_id") WHERE "journal_entries"."document_id" is not null and "journal_entries"."allocation_id" is null and "journal_entries"."kind" = 'regular';--> statement-breakpoint
CREATE INDEX "journal_entries_payment_idx" ON "journal_entries" USING btree ("tenant_id","payment_id");--> statement-breakpoint
CREATE INDEX "payments_customer_idx" ON "payments" USING btree ("tenant_id","customer_id");--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_allocation_with_payment" CHECK ("journal_entries"."allocation_id" is null or "journal_entries"."payment_id" is not null);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_account_known" CHECK ("payments"."account" in ('bank'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_journal_known" CHECK ("payments"."journal" in ('booked', 'outside', 'pending'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reversed_together" CHECK (("payments"."reversed_on" is null) = ("payments"."reversed_at" is null));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_allocations" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("payment_allocations"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("payment_allocations"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "payment_allocations" TO "opengewerk_app";--> statement-breakpoint
GRANT UPDATE ("split") ON "payment_allocations" TO "opengewerk_app";--> statement-breakpoint
GRANT UPDATE ("journal", "reversed_on", "reversed_at") ON "payments" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "payment_allocations"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint

-- A payment changes in two ways only: its booking state goes from 'pending'
-- to booked or outside, once, and it is reversed, once, with day and time
-- together. Nothing else about it changes, whoever asks.
CREATE FUNCTION "payment_stays_fixed"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- Without `document_id`, which 0168 takes away.
	IF (new.id, new.tenant_id, new.customer_id, new.amount_cents, new.received_on, new.account,
		new.created_at)
		IS DISTINCT FROM
		(old.id, old.tenant_id, old.customer_id, old.amount_cents, old.received_on, old.account,
		old.created_at)
	THEN
		RAISE EXCEPTION 'Eine Zahlung ändert sich nicht. Eine falsch erfasste wird storniert.'
			USING ERRCODE = 'OG021';
	END IF;

	IF new.journal IS DISTINCT FROM old.journal AND old.journal <> 'pending' THEN
		RAISE EXCEPTION 'Eine Zahlung wird nur einmal gebucht.' USING ERRCODE = 'OG021';
	END IF;

	IF (new.reversed_on, new.reversed_at) IS DISTINCT FROM (old.reversed_on, old.reversed_at)
		AND old.reversed_at IS NOT NULL
	THEN
		RAISE EXCEPTION 'Eine Zahlung wird nur einmal storniert.' USING ERRCODE = 'OG021';
	END IF;

	RETURN new;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "payments_stay_fixed" BEFORE UPDATE ON "payments"
	FOR EACH ROW EXECUTE FUNCTION "payment_stays_fixed"();--> statement-breakpoint

-- An allocation changes in one way only: the part of its invoice it pays,
-- left empty by this migration, is filled in once.
CREATE FUNCTION "payment_allocation_stays_fixed"() RETURNS trigger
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
CREATE TRIGGER "payment_allocations_stay_fixed" BEFORE UPDATE ON "payment_allocations"
	FOR EACH ROW EXECUTE FUNCTION "payment_allocation_stays_fixed"();--> statement-breakpoint
-- An allocation goes only with a payment that booked nothing, as when its
-- customer is deleted: one of a payment with bookings would leave its invoice
-- open again while the money stays booked. Not every allocation has a booking
-- of its own (under accrual accounting an invoice books its tax itself), so
-- the bookings of the payment decide.
CREATE FUNCTION "payment_allocation_goes_unbooked"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF EXISTS (SELECT 1 FROM "journal_entries" WHERE "payment_id" = old.payment_id) THEN
		RAISE EXCEPTION 'Eine Zahlung ändert sich nicht. Eine falsch erfasste wird storniert.'
			USING ERRCODE = 'OG021';
	END IF;

	RETURN old;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "payment_allocations_go_unbooked" BEFORE DELETE ON "payment_allocations"
	FOR EACH ROW EXECUTE FUNCTION "payment_allocation_goes_unbooked"();--> statement-breakpoint

-- The seal of a booking as in 0165, with the payment and the allocation among
-- what never changes.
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
$$;
