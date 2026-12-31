-- Which mails of the mailbox for invoices were dealt with (#1502), by a
-- checksum: read again after the server numbered them anew, none is told
-- twice, and what somebody put away does not wait once more. `again_to` says
-- up to which mail that is.
--
-- **Fits the version before it**, which knows neither: it reads those mails
-- again as it did.
CREATE TABLE "mailbox_mails" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"mail_checksum" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mailbox_mails_once" UNIQUE("tenant_id","mail_checksum")
);
--> statement-breakpoint
ALTER TABLE "mailbox_mails" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invoice_mailboxes" ADD COLUMN "again_to" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_mails" ADD CONSTRAINT "mailbox_mails_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mailbox_mails" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("mailbox_mails"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("mailbox_mails"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "mailbox_mails" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "mailbox_mails" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "mailbox_mails"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();
