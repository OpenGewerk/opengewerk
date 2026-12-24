-- The bank account against the books (#333): the statements a bank offers for
-- download, kept as they came, their transactions, what each is booked as,
-- and the rules of the business for those that return.
--
-- A transaction is what the bank said. The application writes it once and may
-- only mark it as one that books nothing; a statement it never changes. Both
-- stay like every paper of the books.
--
-- **Fits the version before it**, which knows none of these tables.
CREATE TABLE "bank_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"iban" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "bank_accounts_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "bank_accounts_named" CHECK (char_length("bank_accounts"."name") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "bank_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "bank_links" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"payment_id" uuid,
	"allocation_id" uuid,
	"incoming_payment_id" uuid,
	"journal_entry_id" uuid,
	"cash_entry_id" uuid,
	"made" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "bank_links_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "bank_links_to_one" CHECK (num_nonnulls("bank_links"."payment_id", "bank_links"."allocation_id", "bank_links"."incoming_payment_id", "bank_links"."journal_entry_id") = 1),
	CONSTRAINT "bank_links_amount" CHECK ("bank_links"."amount_cents" <> 0),
	CONSTRAINT "bank_links_cash_by_booking" CHECK ("bank_links"."cash_entry_id" is null or "bank_links"."journal_entry_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "bank_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "bank_rules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contains" text NOT NULL,
	"direction" text NOT NULL,
	"account" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "bank_rules_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "bank_rules_direction" CHECK ("bank_rules"."direction" in ('in', 'out')),
	CONSTRAINT "bank_rules_contains" CHECK (char_length("bank_rules"."contains") between 3 and 100),
	CONSTRAINT "bank_rules_text" CHECK (char_length("bank_rules"."text") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "bank_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "bank_statements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"file_sha256" text NOT NULL,
	"file_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "bank_statements_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "bank_statements_one_file" UNIQUE("tenant_id","file_sha256"),
	CONSTRAINT "bank_statements_file_named" CHECK (char_length("bank_statements"."file_name") between 1 and 255)
);
--> statement-breakpoint
ALTER TABLE "bank_statements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "bank_transactions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"statement_id" uuid NOT NULL,
	"key" text NOT NULL,
	"entry_key" text,
	"booked_on" date NOT NULL,
	"value_on" date,
	"amount_cents" integer NOT NULL,
	"partner_name" text,
	"partner_iban" text,
	"purpose" text NOT NULL,
	"ignored" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "bank_transactions_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "bank_transactions_once" UNIQUE("tenant_id","account_id","key"),
	CONSTRAINT "bank_transactions_moves_money" CHECK ("bank_transactions"."amount_cents" <> 0)
);
--> statement-breakpoint
ALTER TABLE "bank_transactions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_links" ADD CONSTRAINT "bank_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_links" ADD CONSTRAINT "bank_links_of_a_transaction_here" FOREIGN KEY ("tenant_id","transaction_id") REFERENCES "public"."bank_transactions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_links" ADD CONSTRAINT "bank_links_to_a_payment_here" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_links" ADD CONSTRAINT "bank_links_to_a_refund_here" FOREIGN KEY ("tenant_id","allocation_id") REFERENCES "public"."payment_allocations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_links" ADD CONSTRAINT "bank_links_to_an_incoming_payment_here" FOREIGN KEY ("tenant_id","incoming_payment_id") REFERENCES "public"."incoming_payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_links" ADD CONSTRAINT "bank_links_to_a_booking_here" FOREIGN KEY ("tenant_id","journal_entry_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_links" ADD CONSTRAINT "bank_links_to_a_cash_entry_here" FOREIGN KEY ("tenant_id","cash_entry_id") REFERENCES "public"."cash_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_rules" ADD CONSTRAINT "bank_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_file_in_tenant" FOREIGN KEY ("tenant_id","file_sha256") REFERENCES "public"."files"("tenant_id","sha256") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_on_an_account_here" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."bank_accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_of_a_statement_here" FOREIGN KEY ("tenant_id","statement_id") REFERENCES "public"."bank_statements"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_accounts_iban_once" ON "bank_accounts" USING btree ("tenant_id","iban");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_links_payment_once" ON "bank_links" USING btree ("tenant_id","payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_links_refund_once" ON "bank_links" USING btree ("tenant_id","allocation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_links_incoming_once" ON "bank_links" USING btree ("tenant_id","incoming_payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_links_booking_once" ON "bank_links" USING btree ("tenant_id","journal_entry_id");--> statement-breakpoint
CREATE INDEX "bank_links_by_transaction" ON "bank_links" USING btree ("tenant_id","transaction_id");--> statement-breakpoint
CREATE INDEX "bank_links_by_cash_entry" ON "bank_links" USING btree ("tenant_id","cash_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_rules_once" ON "bank_rules" USING btree ("tenant_id","direction",lower("contains"));--> statement-breakpoint
CREATE INDEX "bank_transactions_by_day" ON "bank_transactions" USING btree ("tenant_id","booked_on");--> statement-breakpoint
CREATE INDEX "bank_transactions_by_entry" ON "bank_transactions" USING btree ("tenant_id","account_id","entry_key");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bank_accounts" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("bank_accounts"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("bank_accounts"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bank_links" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("bank_links"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("bank_links"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bank_rules" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("bank_rules"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("bank_rules"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bank_statements" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("bank_statements"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("bank_statements"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bank_transactions" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("bank_transactions"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("bank_transactions"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "bank_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "bank_accounts" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "bank_accounts"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "bank_accounts"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
ALTER TABLE "bank_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "bank_links" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "bank_links"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "bank_links"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
ALTER TABLE "bank_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "bank_rules" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "bank_rules"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "bank_rules"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
ALTER TABLE "bank_statements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT ON "bank_statements" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "bank_statements"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "bank_statements"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
ALTER TABLE "bank_transactions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ("ignored") ON "bank_transactions" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "bank_transactions"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "bank_transactions"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();
