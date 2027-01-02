-- The access of a business to its bank (#1461): whom to ask, with which login
-- and from which day on, the place of the fetch that runs, whether its login
-- is still open, how many tries in a row were unclear, the lock after a
-- refused one, how the last fetch ended, and from when to when the bank did
-- not give all days any more. One for each business so far.
--
-- The PIN lies sealed in `secrets` under the new purpose `bank_pin`, which is
-- added and not used here: all pending migrations run in one transaction,
-- which may not use an enum value it added.
--
-- Everything down to the policy comes from the schema. What follows is written
-- by hand: FORCE, the grant and the triggers for audit and sync. The
-- application may not delete an access.

ALTER TYPE "public"."secret_purpose" ADD VALUE 'bank_pin';--> statement-breakpoint
CREATE TABLE "bank_accesses" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"bank_name" text NOT NULL,
	"iban" text NOT NULL,
	"url" text NOT NULL,
	"bank_code" text NOT NULL,
	"login" text NOT NULL,
	"start_day" date NOT NULL,
	"system_id" text,
	"locked_at" timestamp with time zone,
	"running_until" timestamp with time zone,
	"login_open" boolean DEFAULT false NOT NULL,
	"unclear_tries" integer DEFAULT 0 NOT NULL,
	"last_ended_at" timestamp with time zone,
	"last_failure" text,
	"last_succeeded_at" timestamp with time zone,
	"last_added" integer,
	"last_balance_differs" boolean,
	"missing_from" date,
	"missing_until" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "bank_accesses_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "bank_accesses_one_per_business" UNIQUE("tenant_id"),
	CONSTRAINT "bank_accesses_named" CHECK (char_length("bank_accesses"."bank_name") between 1 and 100),
	CONSTRAINT "bank_accesses_missing_days" CHECK (("bank_accesses"."missing_from" is null and "bank_accesses"."missing_until" is null) or ("bank_accesses"."missing_from" is not null and "bank_accesses"."missing_until" is not null and "bank_accesses"."missing_from" <= "bank_accesses"."missing_until")),
	CONSTRAINT "bank_accesses_tries_counted" CHECK ("bank_accesses"."unclear_tries" between 0 and 2),
	CONSTRAINT "bank_accesses_failure_known" CHECK ("last_failure" in ('refused', 'approval', 'no_camt', 'no_account', 'unreachable', 'no_answer', 'unreadable', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "bank_accesses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bank_accesses" ADD CONSTRAINT "bank_accesses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bank_accesses" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("bank_accesses"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("bank_accesses"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "bank_accesses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "bank_accesses" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "bank_accesses"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "bank_accesses"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();
