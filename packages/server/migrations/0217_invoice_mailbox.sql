-- The mailbox for invoices (#339): where a business has its invoices sent to,
-- up to which mail it is read, and what came with a mail and waits for
-- somebody.
--
-- **A file that is put away goes**, with the row, unless another record names
-- it: the trigger deletes the line of the file as 0213 does for a bank
-- statement, and the sweep of the store its bytes.
--
-- **Fits the version before it**, which knows neither table nor purpose.
ALTER TYPE "public"."secret_purpose" ADD VALUE 'imap_password';--> statement-breakpoint
CREATE TABLE "invoice_mailboxes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"security" text NOT NULL,
	"username" text NOT NULL,
	"folder" text NOT NULL,
	"password_set_at" timestamp with time zone,
	"uid_validity" text,
	"last_uid" bigint DEFAULT 0 NOT NULL,
	"problem" text,
	"stopped" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_mailboxes_once" UNIQUE("tenant_id"),
	CONSTRAINT "invoice_mailboxes_security" CHECK ("invoice_mailboxes"."security" in ('tls', 'starttls'))
);
--> statement-breakpoint
ALTER TABLE "invoice_mailboxes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "mailbox_files" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text,
	"problem" text,
	"sender" text,
	"subject" text,
	"received_on" date NOT NULL,
	"received_invoice_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mailbox_files_one_file" UNIQUE("tenant_id","file_sha256"),
	CONSTRAINT "mailbox_files_kept_or_told" CHECK (("mailbox_files"."file_sha256" is null) <> ("mailbox_files"."problem" is null))
);
--> statement-breakpoint
ALTER TABLE "mailbox_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invoice_mailboxes" ADD CONSTRAINT "invoice_mailboxes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_files" ADD CONSTRAINT "mailbox_files_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_files" ADD CONSTRAINT "mailbox_files_file_in_tenant" FOREIGN KEY ("tenant_id","file_sha256") REFERENCES "public"."files"("tenant_id","sha256") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_files" ADD CONSTRAINT "mailbox_files_invoice_in_tenant" FOREIGN KEY ("tenant_id","received_invoice_id") REFERENCES "public"."received_invoices"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "invoice_mailboxes" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("invoice_mailboxes"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("invoice_mailboxes"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mailbox_files" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("mailbox_files"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("mailbox_files"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "invoice_mailboxes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mailbox_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "invoice_mailboxes" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "mailbox_files" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "invoice_mailboxes"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "mailbox_files"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE FUNCTION "mailbox_file_takes_its_file"() RETURNS trigger
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- Named by a value, which no key holds: it stays (0140).
	IF old.file_sha256 IS NULL OR public.file_named_by_a_value(old.tenant_id, old.file_sha256) THEN
		RETURN NULL;
	END IF;

	PERFORM set_config('app.taking_file', old.tenant_id::text || '/' || old.file_sha256, true);

	BEGIN
		DELETE FROM public.files WHERE tenant_id = old.tenant_id AND sha256 = old.file_sha256;
	EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
		-- Another record still names the file, and it stays.
		NULL;
	END;

	PERFORM set_config('app.taking_file', '', true);

	RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "mailbox_file_takes_its_file"() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "mailbox_files_take_their_file" AFTER DELETE ON "mailbox_files"
	FOR EACH ROW EXECUTE FUNCTION "mailbox_file_takes_its_file"();
