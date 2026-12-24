-- Where the time account of a person stood at the end of a day (#1329).
--
-- The account is worked out from the days: what was agreed against what was
-- recorded. A sickness goes a year after its last day and the time of a year
-- after its retention, while the agreed hours stay, and from then on such a
-- day counted as not worked: the account fell by all of them. Before anything
-- goes, the application sums every account of the business up to one and the
-- same day, so that the row of nobody stands out.
--
-- **Fits the version before it**, which knows nothing of this table and goes
-- on counting every day.
CREATE TABLE "time_account_carries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"through_day" date NOT NULL,
	"balance_minutes" integer NOT NULL,
	"worked_minutes" integer DEFAULT 0 NOT NULL,
	"user_id" text,
	"entries_until" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "time_account_carries_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "time_account_carries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "time_account_carries" ADD CONSTRAINT "time_account_carries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_account_carries" ADD CONSTRAINT "time_account_carries_of_somebody_here" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "time_account_carries_one_a_person" ON "time_account_carries" USING btree ("tenant_id","person_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "time_account_carries" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("time_account_carries"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("time_account_carries"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "time_account_carries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "time_account_carries" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "time_account_carries"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "time_account_carries"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();
