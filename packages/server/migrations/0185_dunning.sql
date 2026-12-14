-- The Mahnwesen (#328, decided by Moritz on 07.12. and 10.12.2026).
--
-- **A reminder is a document** of the kind `dunning_notice`, with a number
-- range of its own (`MA-...`): its fee, the default interest and the flat sum
-- of section 288 (5) BGB are a claim without VAT, an open item, booked in the
-- journal, and paid like an invoice. Both enums gain a value; PostgreSQL
-- cannot take one back, so the rollback leaves them.
--
-- **New tables, on the server only and without the columns of the sync**:
-- `dunning_levels`, the levels of a business; `dunning_holds`, an invoice held
-- back from dunning; `customer_dunning`, whether a customer is dunned at all;
-- `dunning_notices` and `dunning_notice_invoices`, what a reminder asks for
-- while it is a draft. Each with FORCE, the grants it needs and the audit
-- trigger. What a reminder asks for changes only while it is a draft.
-- IF NOT EXISTS: the rollback leaves both values, which PostgreSQL cannot
-- take back, and the migration runs again after it.
ALTER TYPE "public"."document_kind" ADD VALUE IF NOT EXISTS 'dunning_notice';--> statement-breakpoint
ALTER TYPE "public"."number_range_key" ADD VALUE IF NOT EXISTS 'dunning';--> statement-breakpoint
CREATE TABLE "customer_dunning" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"mode" text NOT NULL,
	CONSTRAINT "customer_dunning_customer" UNIQUE("tenant_id","customer_id"),
	CONSTRAINT "customer_dunning_mode" CHECK ("customer_dunning"."mode" in ('proposed', 'automatic', 'none'))
);
--> statement-breakpoint
ALTER TABLE "customer_dunning" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dunning_holds" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dunning_holds_document" UNIQUE("tenant_id","document_id"),
	CONSTRAINT "dunning_holds_reason" CHECK (length(btrim("dunning_holds"."reason")) between 1 and 300)
);
--> statement-breakpoint
ALTER TABLE "dunning_holds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dunning_levels" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"after_days" integer NOT NULL,
	"term_days" integer NOT NULL,
	"fee_consumer_cents" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dunning_levels_position" UNIQUE("tenant_id","position"),
	CONSTRAINT "dunning_levels_position_positive" CHECK ("dunning_levels"."position" > 0),
	CONSTRAINT "dunning_levels_name" CHECK (length(btrim("dunning_levels"."name")) between 1 and 60),
	CONSTRAINT "dunning_levels_after_days" CHECK ("dunning_levels"."after_days" between 0 and 365),
	CONSTRAINT "dunning_levels_term_days" CHECK ("dunning_levels"."term_days" between 1 and 365),
	CONSTRAINT "dunning_levels_fees" CHECK ("dunning_levels"."fee_consumer_cents" between 0 and 100000)
);
--> statement-breakpoint
ALTER TABLE "dunning_levels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dunning_notice_invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	CONSTRAINT "dunning_notice_invoices_invoice" UNIQUE("tenant_id","document_id","invoice_id")
);
--> statement-breakpoint
ALTER TABLE "dunning_notice_invoices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dunning_notices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"level_position" integer NOT NULL,
	"level_name" text NOT NULL,
	"pay_until" date NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	CONSTRAINT "dunning_notices_document" UNIQUE("tenant_id","document_id"),
	CONSTRAINT "dunning_notices_level" CHECK ("dunning_notices"."level_position" > 0),
	CONSTRAINT "dunning_notices_text" CHECK (length("dunning_notices"."text") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "dunning_notices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_dunning" ADD CONSTRAINT "customer_dunning_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_dunning" ADD CONSTRAINT "customer_dunning_customer_in_tenant" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dunning_holds" ADD CONSTRAINT "dunning_holds_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dunning_holds" ADD CONSTRAINT "dunning_holds_document_in_tenant" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dunning_levels" ADD CONSTRAINT "dunning_levels_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dunning_notice_invoices" ADD CONSTRAINT "dunning_notice_invoices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dunning_notice_invoices" ADD CONSTRAINT "dunning_notice_invoices_notice_in_tenant" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dunning_notice_invoices" ADD CONSTRAINT "dunning_notice_invoices_invoice_in_tenant" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dunning_notices" ADD CONSTRAINT "dunning_notices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dunning_notices" ADD CONSTRAINT "dunning_notices_document_in_tenant" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_dunning" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("customer_dunning"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("customer_dunning"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "dunning_holds" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("dunning_holds"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("dunning_holds"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "dunning_levels" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("dunning_levels"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("dunning_levels"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "dunning_notice_invoices" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("dunning_notice_invoices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("dunning_notice_invoices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "dunning_notices" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("dunning_notices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("dunning_notices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "customer_dunning" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dunning_holds" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dunning_levels" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dunning_notice_invoices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dunning_notices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "customer_dunning" TO "opengewerk_app";--> statement-breakpoint
GRANT UPDATE ("mode") ON "customer_dunning" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "dunning_holds" TO "opengewerk_app";--> statement-breakpoint
GRANT UPDATE ("reason") ON "dunning_holds" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "dunning_levels" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "dunning_notice_invoices" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "dunning_notices" TO "opengewerk_app";--> statement-breakpoint
-- What the office changes of a draft; which document it belongs to never.
GRANT UPDATE ("level_position", "level_name", "pay_until", "text") ON "dunning_notices" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "customer_dunning"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "dunning_holds"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "dunning_levels"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "dunning_notice_invoices"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "dunning_notices"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
-- What a reminder asks for changes only while it is a draft: once issued, its
-- snapshot says what went out, and these rows say the same and stay. A
-- deletion of the draft takes them along (cascade).
CREATE FUNCTION "dunning_notice_stays_fixed"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_document uuid := CASE WHEN tg_op = 'DELETE' THEN old.document_id ELSE new.document_id END;
	v_tenant uuid := CASE WHEN tg_op = 'DELETE' THEN old.tenant_id ELSE new.tenant_id END;
BEGIN
	-- The deletion of its customer (0130) takes it along, fixed or not.
	IF tg_op = 'DELETE'
	   AND public.customer_erasing(public.customer_of_row(jsonb_build_object('document_id', v_document))) THEN
		RETURN old;
	END IF;

	IF EXISTS (SELECT 1 FROM public.documents d
	            WHERE d.tenant_id = v_tenant AND d.id = v_document AND d.status <> 'draft') THEN
		RAISE EXCEPTION 'Eine festgeschriebene Mahnung wird nicht geändert.'
			USING ERRCODE = 'OG001';
	END IF;

	RETURN CASE WHEN tg_op = 'DELETE' THEN old ELSE new END;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "dunning_notice_stays_fixed" BEFORE INSERT OR UPDATE OR DELETE ON "dunning_notices"
	FOR EACH ROW EXECUTE FUNCTION "dunning_notice_stays_fixed"();--> statement-breakpoint
CREATE TRIGGER "dunning_notice_stays_fixed" BEFORE INSERT OR UPDATE OR DELETE ON "dunning_notice_invoices"
	FOR EACH ROW EXECUTE FUNCTION "dunning_notice_stays_fixed"();--> statement-breakpoint
-- A reminder is made in the Mahnwesen and nowhere else: with the level, the
-- term and the invoices it names, written in the same transaction. A document
-- of the kind without them, made at the route of documents or through the
-- sync, or another draft turned into one, is refused when the transaction
-- ends; so is a reminder turned into another kind or moved to another
-- customer, whose invoices it would then ask of the wrong one, and a line on
-- one, which states nothing it asks for. The kind is compared as text: the
-- value is new in this transaction, and PostgreSQL takes it as a value of the
-- type only once that is committed.
CREATE FUNCTION "dunning_notice_made_in_dunning"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM public.dunning_notices n
	                WHERE n.tenant_id = new.tenant_id AND n.document_id = new.id) THEN
		RAISE EXCEPTION 'Eine Mahnung entsteht im Mahnwesen.'
			USING ERRCODE = 'OG023';
	END IF;

	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "dunning_notice_made_in_dunning" AFTER INSERT OR UPDATE OF "kind" ON "documents"
	DEFERRABLE INITIALLY DEFERRED
	FOR EACH ROW WHEN (new.kind::text = 'dunning_notice')
	EXECUTE FUNCTION "dunning_notice_made_in_dunning"();--> statement-breakpoint
-- Nor does its head change outside the Mahnwesen: date, texts, period,
-- taxation, terms and what it hangs on, which the screen of a reminder does
-- not show and the PDF prints. Its date moves only when it is issued, under
-- the mark `app.dating_reminder` the issuing sets for that one statement.
CREATE FUNCTION "dunning_notice_keeps_its_kind"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- The deletion of its customer (0130) empties its texts like any document's.
	IF public.customer_erasing(old.customer_id) THEN
		RETURN new;
	END IF;

	IF new.kind IS DISTINCT FROM old.kind
	   OR new.customer_id IS DISTINCT FROM old.customer_id
	   OR new.job_id IS DISTINCT FROM old.job_id
	   OR new.site_id IS DISTINCT FROM old.site_id
	   OR new.installation_id IS DISTINCT FROM old.installation_id
	   OR new.service_from IS DISTINCT FROM old.service_from
	   OR new.service_until IS DISTINCT FROM old.service_until
	   OR new.subject IS DISTINCT FROM old.subject
	   OR new.intro_text IS DISTINCT FROM old.intro_text
	   OR new.closing_text IS DISTINCT FROM old.closing_text
	   OR new.tax_treatment IS DISTINCT FROM old.tax_treatment
	   OR new.payment_term_days IS DISTINCT FROM old.payment_term_days
	   OR new.cash_discount_hundredths IS DISTINCT FROM old.cash_discount_hundredths
	   OR new.cash_discount_days IS DISTINCT FROM old.cash_discount_days
	   OR new.store_id IS DISTINCT FROM old.store_id
	   OR new.field_values IS DISTINCT FROM old.field_values
	   OR (new.document_date IS DISTINCT FROM old.document_date
	       AND coalesce(current_setting('app.dating_reminder', true), '') <> 'on') THEN
		RAISE EXCEPTION 'Kopf, Kunde und Belegart einer Mahnung legt das Mahnwesen fest.'
			USING ERRCODE = 'OG023';
	END IF;

	RETURN new;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "dunning_notice_keeps_its_kind" BEFORE UPDATE ON "documents"
	FOR EACH ROW WHEN (old.kind::text = 'dunning_notice')
	EXECUTE FUNCTION "dunning_notice_keeps_its_kind"();--> statement-breakpoint
CREATE FUNCTION "document_lines_not_on_dunning_notice"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF EXISTS (SELECT 1 FROM public.documents d
	            WHERE d.tenant_id = new.tenant_id AND d.id = new.document_id AND d.kind::text = 'dunning_notice') THEN
		RAISE EXCEPTION 'Eine Mahnung hat keine Positionen; was sie verlangt, sagt das Mahnwesen.'
			USING ERRCODE = 'OG023';
	END IF;

	RETURN new;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "document_lines_not_on_dunning_notice" BEFORE INSERT OR UPDATE OF "document_id" ON "document_lines"
	FOR EACH ROW EXECUTE FUNCTION "document_lines_not_on_dunning_notice"();
