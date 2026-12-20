-- Incoming invoices (opengewerk#338): what a supplier asks for, its parts with
-- account, tax and job, and the payments out of the bank.
--
-- **What the database holds itself.** An invoice changes while it waits and
-- not after: approved, only its cancellation is left and the count its
-- payments bring it, and turned down nothing is. Its parts follow the invoice. A payment is written once and can be
-- cancelled once. Triggers say so to whoever owns the tables as well, and
-- nothing is ever removed but a part of an invoice that still waits: an
-- invoice is kept for eight years (section 14b UStG).
--
-- **The right** `incoming_invoice.approve` goes to the owner and the
-- bookkeeping of every business, as the code gives it to these roles. Row
-- level security is lifted on `tenant_roles` for the statement, as in 0196.
--
-- The tables, their keys and the policies come from the schema; what follows
-- them is written by hand. **Fits the version before it**, which reads neither
-- the tables nor the right.
CREATE TABLE "incoming_invoice_positions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"account" text NOT NULL,
	"tax" text NOT NULL,
	"net_cents" bigint NOT NULL,
	"tax_cents" bigint NOT NULL,
	"job_id" uuid,
	CONSTRAINT "incoming_invoice_positions_place" UNIQUE("tenant_id","invoice_id","position"),
	CONSTRAINT "incoming_invoice_positions_tax_known" CHECK ("incoming_invoice_positions"."tax" in ('standard', 'reduced', 'reverse_charge', 'none')),
	CONSTRAINT "incoming_invoice_positions_account_shaped" CHECK ("incoming_invoice_positions"."account" ~ '^[0-9]{4}$'),
	CONSTRAINT "incoming_invoice_positions_amounts" CHECK ("incoming_invoice_positions"."net_cents" > 0 and "incoming_invoice_positions"."tax_cents" >= 0 and ("incoming_invoice_positions"."tax" in ('standard', 'reduced') or "incoming_invoice_positions"."tax_cents" = 0))
);
--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incoming_invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"received_invoice_id" uuid,
	"file_sha256" text,
	"file_name" text,
	"number" text NOT NULL,
	"number_key" text NOT NULL,
	"credit_note" boolean NOT NULL,
	"issued_on" date NOT NULL,
	"supplied_on" date,
	"received_on" date NOT NULL,
	"due_on" date,
	"discounts" jsonb NOT NULL,
	"particulars" text[] NOT NULL,
	"net_cents" bigint NOT NULL,
	"tax_cents" bigint NOT NULL,
	"gross_cents" bigint NOT NULL,
	"state" text DEFAULT 'entered' NOT NULL,
	"reason" text,
	"journal_entry_id" uuid,
	"own_tax_entry_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	CONSTRAINT "incoming_invoices_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "incoming_invoices_booking" UNIQUE("tenant_id","journal_entry_id"),
	CONSTRAINT "incoming_invoices_own_tax_booking" UNIQUE("tenant_id","own_tax_entry_id"),
	CONSTRAINT "incoming_invoices_state_known" CHECK ("incoming_invoices"."state" in ('entered', 'approved', 'rejected', 'cancelled')),
	CONSTRAINT "incoming_invoices_number_given" CHECK (char_length(btrim("incoming_invoices"."number")) between 1 and 60),
	CONSTRAINT "incoming_invoices_amounts" CHECK ("incoming_invoices"."net_cents" > 0 and "incoming_invoices"."tax_cents" >= 0 and "incoming_invoices"."gross_cents" = "incoming_invoices"."net_cents" + "incoming_invoices"."tax_cents"),
	CONSTRAINT "incoming_invoices_came_after" CHECK ("incoming_invoices"."received_on" >= "incoming_invoices"."issued_on"),
	CONSTRAINT "incoming_invoices_file_named" CHECK (("incoming_invoices"."file_sha256" is null) = ("incoming_invoices"."file_name" is null)),
	CONSTRAINT "incoming_invoices_booked_when_approved" CHECK (("incoming_invoices"."state" in ('approved', 'cancelled')) = ("incoming_invoices"."journal_entry_id" is not null)),
	CONSTRAINT "incoming_invoices_own_tax_beside_booking" CHECK ("incoming_invoices"."own_tax_entry_id" is null or "incoming_invoices"."journal_entry_id" is not null),
	CONSTRAINT "incoming_invoices_reason_given" CHECK ("incoming_invoices"."state" not in ('rejected', 'cancelled') or coalesce(char_length(btrim("incoming_invoices"."reason")), 0) between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "incoming_invoices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incoming_payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"amount_cents" bigint NOT NULL,
	"discount_cents" bigint NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" text,
	CONSTRAINT "incoming_payments_booking" UNIQUE("tenant_id","journal_entry_id"),
	CONSTRAINT "incoming_payments_amounts" CHECK ("incoming_payments"."amount_cents" > 0 and "incoming_payments"."discount_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "incoming_payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" ADD CONSTRAINT "incoming_invoice_positions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" ADD CONSTRAINT "incoming_invoice_positions_invoice_in_tenant" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."incoming_invoices"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" ADD CONSTRAINT "incoming_invoice_positions_job_in_tenant" FOREIGN KEY ("tenant_id","job_id") REFERENCES "public"."jobs"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_supplier_in_tenant" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_received_in_tenant" FOREIGN KEY ("tenant_id","received_invoice_id") REFERENCES "public"."received_invoices"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_file_in_tenant" FOREIGN KEY ("tenant_id","file_sha256") REFERENCES "public"."files"("tenant_id","sha256") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_booking_in_tenant" FOREIGN KEY ("tenant_id","journal_entry_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_invoices" ADD CONSTRAINT "incoming_invoices_own_tax_in_tenant" FOREIGN KEY ("tenant_id","own_tax_entry_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_payments" ADD CONSTRAINT "incoming_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_payments" ADD CONSTRAINT "incoming_payments_invoice_in_tenant" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."incoming_invoices"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_payments" ADD CONSTRAINT "incoming_payments_booking_in_tenant" FOREIGN KEY ("tenant_id","journal_entry_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incoming_invoice_positions_job_idx" ON "incoming_invoice_positions" USING btree ("tenant_id","job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "incoming_invoices_once" ON "incoming_invoices" USING btree ("tenant_id","supplier_id","number_key","credit_note") WHERE "incoming_invoices"."state" in ('entered', 'approved');--> statement-breakpoint
CREATE UNIQUE INDEX "incoming_invoices_once_per_file" ON "incoming_invoices" USING btree ("tenant_id","received_invoice_id") WHERE "incoming_invoices"."received_invoice_id" is not null and "incoming_invoices"."state" in ('entered', 'approved');--> statement-breakpoint
CREATE INDEX "incoming_invoices_state_idx" ON "incoming_invoices" USING btree ("tenant_id","state","due_on");--> statement-breakpoint
CREATE INDEX "incoming_payments_invoice_idx" ON "incoming_payments" USING btree ("tenant_id","invoice_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "incoming_invoice_positions" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("incoming_invoice_positions"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("incoming_invoice_positions"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "incoming_invoices" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("incoming_invoices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("incoming_invoices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "incoming_payments" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("incoming_payments"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("incoming_payments"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "incoming_invoices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "incoming_invoice_positions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "incoming_payments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "incoming_invoices" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "incoming_invoice_positions" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "incoming_payments" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "incoming_invoices"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "incoming_invoice_positions"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "incoming_payments"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
-- Who entered it and who paid it, from the request and from nothing else.
CREATE TRIGGER "incoming_invoices_record_author" BEFORE INSERT ON "incoming_invoices"
	FOR EACH ROW EXECUTE FUNCTION "record_note_author"();--> statement-breakpoint
CREATE TRIGGER "incoming_payments_record_author" BEFORE INSERT ON "incoming_payments"
	FOR EACH ROW EXECUTE FUNCTION "record_note_author"();--> statement-breakpoint
CREATE FUNCTION "incoming_invoice_settled"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF tg_op = 'UPDATE'
		AND (new.id, new.tenant_id, new.created_by, new.created_at)
			IS NOT DISTINCT FROM (old.id, old.tenant_id, old.created_by, old.created_at)
		AND (
			(old.state = 'entered' AND new.state IN ('entered', 'approved', 'rejected'))
			OR (old.state = 'approved' AND new.state = 'cancelled'
				AND to_jsonb(new) - ARRAY['state', 'reason', 'version']
					= to_jsonb(old) - ARRAY['state', 'reason', 'version'])
			-- A payment counts the invoice up and changes nothing else of it.
			OR (old.state = 'approved'
				AND to_jsonb(new) - 'version' = to_jsonb(old) - 'version')
		)
	THEN
		RETURN new;
	END IF;

	RAISE EXCEPTION 'Über eine Eingangsrechnung ist entschieden, oder sie soll gelöscht werden: Beides ändert sie nicht mehr.'
		USING ERRCODE = 'check_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "incoming_invoices_settled" BEFORE UPDATE OR DELETE ON "incoming_invoices"
	FOR EACH ROW EXECUTE FUNCTION "incoming_invoice_settled"();--> statement-breakpoint
-- The parts of an invoice change only with one that waits. An invoice of
-- another business is not seen here and refused by the key.
CREATE FUNCTION "incoming_invoice_position_open"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_tenant uuid := CASE WHEN tg_op = 'DELETE' THEN old.tenant_id ELSE new.tenant_id END;
	v_invoice uuid := CASE WHEN tg_op = 'DELETE' THEN old.invoice_id ELSE new.invoice_id END;
BEGIN
	-- Behind whoever decides on it at the moment: the state it has afterwards counts.
	PERFORM 1 FROM public.incoming_invoices
	WHERE tenant_id = v_tenant AND id = v_invoice
	FOR SHARE;

	IF tg_op <> 'UPDATE' AND NOT EXISTS (
		SELECT 1 FROM public.incoming_invoices
		WHERE tenant_id = v_tenant AND id = v_invoice AND state <> 'entered'
	) THEN
		RETURN CASE WHEN tg_op = 'DELETE' THEN old ELSE new END;
	END IF;

	RAISE EXCEPTION 'Die Beträge einer Eingangsrechnung stehen fest, sobald über sie entschieden ist.'
		USING ERRCODE = 'check_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "incoming_invoice_positions_open" BEFORE INSERT OR UPDATE OR DELETE ON "incoming_invoice_positions"
	FOR EACH ROW EXECUTE FUNCTION "incoming_invoice_position_open"();--> statement-breakpoint
CREATE FUNCTION "incoming_payment_settled"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF tg_op = 'INSERT' THEN
		-- Behind whoever cancels it at the moment, as with its positions.
		PERFORM 1 FROM public.incoming_invoices
		WHERE tenant_id = new.tenant_id AND id = new.invoice_id
		FOR SHARE;

		IF new.cancelled_at IS NULL AND new.cancelled_by IS NULL AND NOT EXISTS (
			SELECT 1 FROM public.incoming_invoices
			WHERE tenant_id = new.tenant_id AND id = new.invoice_id AND state <> 'approved'
		) THEN
			RETURN new;
		END IF;

		RAISE EXCEPTION 'Bezahlt wird nur eine freigegebene Eingangsrechnung.'
			USING ERRCODE = 'check_violation';
	END IF;

	IF tg_op = 'UPDATE' AND old.cancelled_at IS NULL AND new.cancelled_at IS NOT NULL
		AND to_jsonb(new) - ARRAY['cancelled_at', 'cancelled_by']
			= to_jsonb(old) - ARRAY['cancelled_at', 'cancelled_by']
	THEN
		RETURN new;
	END IF;

	RAISE EXCEPTION 'Eine Zahlung bleibt, wie sie gebucht ist, und lässt sich nur einmal stornieren.'
		USING ERRCODE = 'check_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "incoming_payments_settled" BEFORE INSERT OR UPDATE OR DELETE ON "incoming_payments"
	FOR EACH ROW EXECUTE FUNCTION "incoming_payment_settled"();--> statement-breakpoint

ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_append("rights", 'incoming_invoice.approve')
 WHERE "key" IN ('owner', 'bookkeeping') AND NOT ('incoming_invoice.approve' = ANY ("rights"));--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
