-- The e-invoices a business received (opengewerk#337): the original by its
-- hash, when it came, what the rules found, and the values a list needs.
--
-- **Why the grant stops at INSERT.** An invoice is kept as it came, so there
-- is nothing to change, and a file taken in by mistake stays as well: what
-- becomes of it is decided where it is entered as an incoming invoice (#338).
-- A trigger says the same to whoever owns the table.
--
-- **The rights** `incoming_invoice.read` and `incoming_invoice.write` go to
-- the owner, the office and the bookkeeping of every business, as the code
-- gives them to these roles. Row level security is lifted on `tenant_roles`
-- for the statement: an installation migrates as the owner, and under FORCE
-- the owner finds no row (0029, 0095).
--
-- The table, its keys and the policy come from the schema; what follows them
-- is written by hand. **Fits the version before it**, which reads neither the
-- table nor the rights.
--> statement-breakpoint
CREATE TABLE "received_invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"file_sha256" text NOT NULL,
	"file_name" text NOT NULL,
	"container" text NOT NULL,
	"syntax" text NOT NULL,
	"type" text,
	"number" text,
	"number_key" text,
	"seller_name" text,
	"seller_key" text,
	"issued_on" date,
	"due_on" date,
	"currency" text,
	"gross_cents" bigint,
	"payable_cents" bigint,
	"findings" jsonb NOT NULL,
	"created_by" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "received_invoices_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "received_invoices_one_file" UNIQUE("tenant_id","file_sha256"),
	CONSTRAINT "received_invoices_container_known" CHECK ("received_invoices"."container" in ('xml', 'pdf')),
	CONSTRAINT "received_invoices_syntax_known" CHECK ("received_invoices"."syntax" in ('cii', 'ubl')),
	CONSTRAINT "received_invoices_file_named" CHECK (char_length("received_invoices"."file_name") between 1 and 255),
	CONSTRAINT "received_invoices_findings_list" CHECK (jsonb_typeof("received_invoices"."findings") = 'array')
);
--> statement-breakpoint
ALTER TABLE "received_invoices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "received_invoices" ADD CONSTRAINT "received_invoices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "received_invoices" ADD CONSTRAINT "received_invoices_file_in_tenant" FOREIGN KEY ("tenant_id","file_sha256") REFERENCES "public"."files"("tenant_id","sha256") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "received_invoices_received_idx" ON "received_invoices" USING btree ("tenant_id","received_at");--> statement-breakpoint
CREATE INDEX "received_invoices_number_idx" ON "received_invoices" USING btree ("tenant_id","seller_key","number_key");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "received_invoices" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("received_invoices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("received_invoices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "received_invoices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT ON "received_invoices" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "received_invoices"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
-- Who took it in, from the request and from nothing else.
CREATE TRIGGER "received_invoices_record_author" BEFORE INSERT ON "received_invoices"
	FOR EACH ROW EXECUTE FUNCTION "record_note_author"();--> statement-breakpoint
CREATE FUNCTION "received_invoices_stay"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION 'Eine empfangene E-Rechnung bleibt, wie sie angekommen ist.'
		USING ERRCODE = 'check_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "received_invoices_stay" BEFORE UPDATE OR DELETE ON "received_invoices"
	FOR EACH ROW EXECUTE FUNCTION "received_invoices_stay"();--> statement-breakpoint

ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_append("rights", 'incoming_invoice.read')
 WHERE "key" IN ('owner', 'office', 'bookkeeping') AND NOT ('incoming_invoice.read' = ANY ("rights"));--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_append("rights", 'incoming_invoice.write')
 WHERE "key" IN ('owner', 'office', 'bookkeeping') AND NOT ('incoming_invoice.write' = ANY ("rights"));--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
