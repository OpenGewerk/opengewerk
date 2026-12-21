-- A month for the payroll (#348): which program it goes to and the numbers of
-- the tax firm there, the number of each person, the overtime paid out, and
-- each month that went out with its lines, for what changes later is told as
-- a difference to them. A month that went out keeps the settings and the
-- numbers of the persons its files were written with: set otherwise later, the
-- files of that month would no longer be the ones the tax firm has.
--
-- A line is written once with its export. The application deletes lines with
-- the last month taken back and with the year of a person, and changes none.
--
-- **Fits the version before it**, which knows none of these tables.
CREATE TABLE "overtime_payouts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"month" date NOT NULL,
	"minutes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "overtime_payouts_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "overtime_payouts_month" CHECK (extract(day from "overtime_payouts"."month") = 1),
	CONSTRAINT "overtime_payouts_minutes" CHECK ("overtime_payouts"."minutes" > 0)
);
--> statement-breakpoint
ALTER TABLE "overtime_payouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_exports" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"month" date NOT NULL,
	"settings" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "payroll_exports_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "payroll_exports_month" CHECK (extract(day from "payroll_exports"."month") = 1)
);
--> statement-breakpoint
ALTER TABLE "payroll_exports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"export_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"for_month" date NOT NULL,
	"kind" text NOT NULL,
	"on_day" date,
	"basis_points" integer,
	"tax_free_basis_points" integer,
	"minutes" integer DEFAULT 0 NOT NULL,
	"half_days" integer DEFAULT 0 NOT NULL,
	"amount_cents" integer DEFAULT 0 NOT NULL,
	"count" integer NOT NULL,
	"salaried" boolean NOT NULL,
	"personnel_number" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "payroll_lines_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "payroll_lines_month" CHECK (extract(day from "payroll_lines"."for_month") = 1),
	CONSTRAINT "payroll_lines_kind_known" CHECK ("payroll_lines"."kind" in ('person', 'work', 'overtime', 'vacation', 'education_leave', 'sickness', 'public_holiday', 'night', 'night_late', 'sunday', 'holiday', 'high_holiday', 'emergency', 'allowance_free', 'allowance_taxed'))
);
--> statement-breakpoint
ALTER TABLE "payroll_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_people" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"personnel_number" integer,
	"salaried" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "payroll_people_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "payroll_people_number" CHECK ("payroll_people"."personnel_number" between 1 and 99999)
);
--> statement-breakpoint
ALTER TABLE "payroll_people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_settings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"program" text NOT NULL,
	"adviser_number" integer,
	"client_number" integer,
	"wage_types" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "payroll_settings_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "payroll_settings_program_known" CHECK ("payroll_settings"."program" in ('lodas', 'lohn_und_gehalt', 'csv')),
	CONSTRAINT "payroll_settings_numbers" CHECK (coalesce("payroll_settings"."adviser_number" between 1000 and 9999999, true) and coalesce("payroll_settings"."client_number" between 1 and 99999, true))
);
--> statement-breakpoint
ALTER TABLE "payroll_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "overtime_payouts" ADD CONSTRAINT "overtime_payouts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overtime_payouts" ADD CONSTRAINT "overtime_payouts_to_somebody_here" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_exports" ADD CONSTRAINT "payroll_exports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_of_an_export_here" FOREIGN KEY ("tenant_id","export_id") REFERENCES "public"."payroll_exports"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_of_somebody_here" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_people" ADD CONSTRAINT "payroll_people_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_people" ADD CONSTRAINT "payroll_people_is_somebody_here" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "overtime_payouts_once" ON "overtime_payouts" USING btree ("tenant_id","person_id","month");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_exports_once" ON "payroll_exports" USING btree ("tenant_id","month");--> statement-breakpoint
CREATE INDEX "payroll_lines_by_export" ON "payroll_lines" USING btree ("tenant_id","export_id");--> statement-breakpoint
CREATE INDEX "payroll_lines_by_person" ON "payroll_lines" USING btree ("tenant_id","person_id","for_month");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_people_once" ON "payroll_people" USING btree ("tenant_id","person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_people_number_once" ON "payroll_people" USING btree ("tenant_id","personnel_number");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_settings_one_a_business" ON "payroll_settings" USING btree ("tenant_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "overtime_payouts" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("overtime_payouts"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("overtime_payouts"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payroll_exports" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("payroll_exports"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("payroll_exports"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payroll_lines" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("payroll_lines"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("payroll_lines"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payroll_people" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("payroll_people"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("payroll_people"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payroll_settings" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("payroll_settings"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("payroll_settings"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "overtime_payouts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "overtime_payouts" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "overtime_payouts"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "overtime_payouts"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
ALTER TABLE "payroll_exports" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "payroll_exports" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "payroll_exports"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "payroll_exports"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
ALTER TABLE "payroll_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "payroll_lines" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "payroll_lines"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "payroll_lines"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
ALTER TABLE "payroll_people" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "payroll_people" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "payroll_people"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "payroll_people"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
ALTER TABLE "payroll_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "payroll_settings" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "payroll_settings"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "payroll_settings"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();
