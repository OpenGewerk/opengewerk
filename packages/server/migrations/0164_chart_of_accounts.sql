-- The chart of accounts of a business and the accounts it keeps beside those
-- OpenGewerk books (opengewerk#320).
--
-- **`chart_choices`**: one row per business, SKR03 or SKR04. A business
-- without a row has not started its books. Changed by its business, so the
-- grant includes UPDATE; there is no DELETE, a choice is replaced, not taken
-- back.
--
-- **`own_accounts`**: a number of four digits and a name, in the chart of the
-- business. The key `own_accounts_in_chart_of_tenant` points at the choice, so
-- an own account is only made in the chart the business chose, and the choice
-- does not change while an own account hangs on it. An own account may be
-- removed; nothing books on one yet, and once the journal of #321 does, its
-- lines will hold the account with a key of their own.
--
-- Both tables and everything down to the policies come from the schema. What
-- follows them is written by hand: FORCE, the grants and the audit triggers.
--
-- Nothing is written and no row is touched. A version of the application from
-- before this migration runs on unchanged; it reads neither table.
--> statement-breakpoint
CREATE TABLE "chart_choices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"chart" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chart_choices_chart_known" CHECK ("chart_choices"."chart" in ('skr03', 'skr04'))
);
--> statement-breakpoint
ALTER TABLE "chart_choices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "own_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"chart" text NOT NULL,
	"number" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "own_accounts_chart_known" CHECK ("own_accounts"."chart" in ('skr03', 'skr04')),
	CONSTRAINT "own_accounts_number_digits" CHECK ("own_accounts"."number" ~ '^[0-9]{4}$'),
	CONSTRAINT "own_accounts_name_given" CHECK (length(btrim("own_accounts"."name")) between 1 and 60 and "own_accounts"."name" = btrim("own_accounts"."name"))
);
--> statement-breakpoint
ALTER TABLE "own_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chart_choices" ADD CONSTRAINT "chart_choices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "own_accounts" ADD CONSTRAINT "own_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Before the key that points at it; drizzle-kit writes the indexes after the keys.
CREATE UNIQUE INDEX "chart_choices_tenant_chart" ON "chart_choices" USING btree ("tenant_id","chart");--> statement-breakpoint
ALTER TABLE "own_accounts" ADD CONSTRAINT "own_accounts_in_chart_of_tenant" FOREIGN KEY ("tenant_id","chart") REFERENCES "public"."chart_choices"("tenant_id","chart") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chart_choices_tenant" ON "chart_choices" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "own_accounts_number" ON "own_accounts" USING btree ("tenant_id","chart","number");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "chart_choices" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("chart_choices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("chart_choices"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "own_accounts" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("own_accounts"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("own_accounts"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "chart_choices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "chart_choices" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "chart_choices"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint

ALTER TABLE "own_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "own_accounts" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "own_accounts"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();
