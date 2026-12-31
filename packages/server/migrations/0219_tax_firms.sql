-- The connected tax firms (#351): the invitation a business makes, the tokens
-- the hub of the firm trades it for, and what it was shown.
--
-- **The function** `tax_firm_for` is how a hub finds its business: it asks
-- without a session, and only the code or the token names the tenant, as the
-- address of a calendar does in 0112.
--
-- **The tokens** have no trigger of the change log: a hub fetches a new pair
-- every hour, and what it was shown stands in `access_log`, which gets the
-- firm beside the account of somebody here.
--
-- **The owner** gets the right to connect a firm in the businesses that are
-- there.
--
-- **Fits the version before it**, which writes `access_log` with an account.
CREATE TABLE "tax_firm_tokens" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"tax_firm_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"access_hash" text NOT NULL,
	"refresh_hash" text NOT NULL,
	"access_until" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_firm_tokens_generation" UNIQUE("tax_firm_id","generation"),
	CONSTRAINT "tax_firm_tokens_access" UNIQUE("access_hash"),
	CONSTRAINT "tax_firm_tokens_refresh" UNIQUE("refresh_hash")
);
--> statement-breakpoint
ALTER TABLE "tax_firm_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tax_firms" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"scopes" text[] NOT NULL,
	"invitation_hash" text NOT NULL,
	"invited_until" timestamp with time zone NOT NULL,
	"connected_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_because" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_firms_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "tax_firms_invitation" UNIQUE("invitation_hash"),
	CONSTRAINT "tax_firms_invitation_shaped" CHECK ("tax_firms"."invitation_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "tax_firms_ended_together" CHECK (("tax_firms"."ended_at" is null) = ("tax_firms"."ended_because" is null))
);
--> statement-breakpoint
ALTER TABLE "tax_firms" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "access_log" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "access_log" ADD COLUMN "tax_firm_id" uuid;--> statement-breakpoint
ALTER TABLE "access_log" ADD COLUMN "user_reference" text;--> statement-breakpoint
ALTER TABLE "access_log" ADD COLUMN "request_id" text;--> statement-breakpoint
ALTER TABLE "access_log" ADD COLUMN "scope" text;--> statement-breakpoint
ALTER TABLE "access_log" ADD COLUMN "missing_scope" text;--> statement-breakpoint
ALTER TABLE "tax_firm_tokens" ADD CONSTRAINT "tax_firm_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_firm_tokens" ADD CONSTRAINT "tax_firm_tokens_firm_in_tenant" FOREIGN KEY ("tenant_id","tax_firm_id") REFERENCES "public"."tax_firms"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_firms" ADD CONSTRAINT "tax_firms_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_log" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "access_log" ADD CONSTRAINT "access_log_firm_in_tenant" FOREIGN KEY ("tenant_id","tax_firm_id") REFERENCES "public"."tax_firms"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_log" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "access_log_firm_idx" ON "access_log" USING btree ("tenant_id","tax_firm_id","occurred_at","id");--> statement-breakpoint
ALTER TABLE "access_log" ADD CONSTRAINT "access_log_one_reader" CHECK (("access_log"."user_id" is null) <> ("access_log"."tax_firm_id" is null));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tax_firm_tokens" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("tax_firm_tokens"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tax_firm_tokens"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "readable_by_the_owner" ON "tax_firm_tokens" AS PERMISSIVE FOR SELECT TO current_user USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tax_firms" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("tax_firms"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tax_firms"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "readable_by_the_owner" ON "tax_firms" AS PERMISSIVE FOR SELECT TO current_user USING (true);--> statement-breakpoint
ALTER TABLE "tax_firms" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tax_firm_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "tax_firms" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "tax_firm_tokens" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "tax_firms"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint

-- Runs as the owner, past the policies, because a hub asks in no tenant. It
-- answers which business and firm a hash belongs to and nothing else: the way
-- in is the hash of at least 128 random bits. Whether it still counts is
-- decided in the business it names.
CREATE FUNCTION "tax_firm_for"(hash text)
	RETURNS TABLE (business uuid, firm uuid)
	LANGUAGE sql
	STABLE
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
	SELECT f.tenant_id, f.id FROM public.tax_firms f WHERE f.invitation_hash = hash
	UNION ALL
	SELECT t.tenant_id, t.tax_firm_id FROM public.tax_firm_tokens t
	 WHERE t.access_hash = hash OR t.refresh_hash = hash
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "tax_firm_for"(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "tax_firm_for"(text) TO "opengewerk_app";--> statement-breakpoint
ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_append("rights", 'tax_firm.manage')
 WHERE "key" = 'owner' AND NOT ('tax_firm.manage' = ANY ("rights"));--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
