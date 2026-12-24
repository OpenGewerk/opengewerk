-- The tax adviser (#326): a role that only reads the books, questions about
-- a document with their answers, and what somebody from outside was shown.
--
-- **The role** goes to every business there is, as 0187 did with the
-- bookkeeping, and the right `inquiry.write` to the roles that work with the
-- documents of the books. A business without any role yet gets all of them at
-- the next start (`completeRoles`).
--
-- An answer and a line of the log are written once: the application may
-- change neither. Both go with the document or with the business.
--
-- **Fits the version before it**, which reads neither the tables nor the
-- right, and to which the role is one a business could have made itself.
CREATE TABLE "access_log" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"status_code" integer NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text,
	CONSTRAINT "access_log_path_fits" CHECK (char_length("access_log"."path") <= 500)
);
--> statement-breakpoint
ALTER TABLE "access_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inquiries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"document_id" uuid,
	"incoming_invoice_id" uuid,
	"body" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "inquiries_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "inquiries_about_one" CHECK (num_nonnulls("inquiries"."document_id", "inquiries"."incoming_invoice_id") = 1),
	CONSTRAINT "inquiries_state_known" CHECK ("inquiries"."state" in ('open', 'answered', 'closed')),
	CONSTRAINT "inquiries_body_fits" CHECK (char_length("inquiries"."body") between 1 and 5000)
);
--> statement-breakpoint
ALTER TABLE "inquiries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inquiry_answers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"inquiry_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "inquiry_answers_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "inquiry_answers_body_fits" CHECK (char_length("inquiry_answers"."body") between 1 and 5000)
);
--> statement-breakpoint
ALTER TABLE "inquiry_answers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "access_log" ADD CONSTRAINT "access_log_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_about_a_document_here" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_about_an_invoice_here" FOREIGN KEY ("tenant_id","incoming_invoice_id") REFERENCES "public"."incoming_invoices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inquiry_answers" ADD CONSTRAINT "inquiry_answers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inquiry_answers" ADD CONSTRAINT "inquiry_answers_to_one_here" FOREIGN KEY ("tenant_id","inquiry_id") REFERENCES "public"."inquiries"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_log_moment_idx" ON "access_log" USING btree ("tenant_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX "inquiries_document_idx" ON "inquiries" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE INDEX "inquiries_incoming_invoice_idx" ON "inquiries" USING btree ("tenant_id","incoming_invoice_id");--> statement-breakpoint
CREATE INDEX "inquiry_answers_inquiry_idx" ON "inquiry_answers" USING btree ("tenant_id","inquiry_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "access_log" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("access_log"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("access_log"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "inquiries" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("inquiries"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("inquiries"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "inquiry_answers" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("inquiry_answers"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("inquiry_answers"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "access_log" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inquiries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inquiry_answers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT ON "access_log" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "inquiries" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "inquiry_answers" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "inquiries"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "inquiries"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
CREATE TRIGGER "inquiries_record_author" BEFORE INSERT ON "inquiries"
	FOR EACH ROW EXECUTE FUNCTION "record_note_author"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "inquiry_answers"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "inquiry_answers"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
CREATE TRIGGER "inquiry_answers_record_author" BEFORE INSERT ON "inquiry_answers"
	FOR EACH ROW EXECUTE FUNCTION "record_note_author"();--> statement-breakpoint
ALTER TABLE "tenants" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_append("rights", 'inquiry.write')
 WHERE "key" IN ('owner', 'office', 'bookkeeping') AND NOT ('inquiry.write' = ANY ("rights"));--> statement-breakpoint
INSERT INTO "tenant_roles" ("tenant_id", "key", "label", "leads", "second_factor", "rights")
SELECT "tenants"."id", 'tax_adviser', 'Steuerberater', false, true, ARRAY[
	'journal.read', 'payment.read', 'incoming_invoice.read', 'inquiry.write', 'push.write'
]::text[]
  FROM "tenants"
 WHERE EXISTS (SELECT 1 FROM "tenant_roles" WHERE "tenant_roles"."tenant_id" = "tenants"."id")
 ORDER BY "tenants"."id"
ON CONFLICT ("tenant_id", "key") DO NOTHING;--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
