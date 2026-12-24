-- A month for the payroll (#348): which program it goes to and the numbers of
-- the tax firm there, the number of each person, the overtime paid out, and
-- each month that went out with its lines, for what changes later is told as
-- a difference to them. A month that went out keeps the settings and the
-- numbers of the persons its files were written with: set otherwise later, the
-- files of that month would no longer be the ones the tax firm has.
--
-- A line is written once with its export and changed never (no UPDATE). It
-- goes with the month that went out last, when that is taken back, or with
-- the year of its person under the deletion concept, and the database holds
-- both: a trigger refuses every other delete, of a line and of a month.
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
	CONSTRAINT "overtime_payouts_minutes" CHECK ("overtime_payouts"."minutes" >= 0)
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
	"business_is_first_workplace" boolean DEFAULT true NOT NULL,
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
	"business_is_first_workplace" boolean DEFAULT true NOT NULL,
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
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint
CREATE FUNCTION "payroll_line_goes_with_its_month_or_year"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- Asked when the transaction ends (#348): its month went as well, which only
	-- the last can, or the year of its person went under the deletion concept.
	-- A line alone never goes, also not one of the last month.
	IF NOT EXISTS (SELECT 1 FROM public.payroll_exports own WHERE own.id = old.export_id)
	   OR public.staff_year_erasing(old.person_id, extract(year FROM old.for_month)::integer) THEN
		RETURN NULL;
	END IF;

	RAISE EXCEPTION 'Eine Zeile für die Lohnabrechnung geht nur mit ihrem Monat, wenn er als letzter zurückgenommen wird, oder nach dem Löschkonzept mit dem Jahr ihrer Person.'
		USING ERRCODE = 'OG001';
END;
$$;--> statement-breakpoint
CREATE FUNCTION "payroll_export_goes_last_first"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- Only the month that went out last is taken back (#348).
	IF NOT EXISTS (
		SELECT 1 FROM public.payroll_exports later
		 WHERE later.tenant_id = old.tenant_id AND later.month > old.month) THEN
		RETURN old;
	END IF;

	RAISE EXCEPTION 'Zurücknehmen lässt sich nur der zuletzt übergebene Monat.'
		USING ERRCODE = 'OG001';
END;
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "payroll_line_goes_with_its_month_or_year"() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "payroll_export_goes_last_first"() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "payroll_lines_go_with_their_month_or_year" AFTER DELETE ON "payroll_lines"
	DEFERRABLE INITIALLY DEFERRED
	FOR EACH ROW EXECUTE FUNCTION "payroll_line_goes_with_its_month_or_year"();--> statement-breakpoint
CREATE TRIGGER "payroll_exports_go_last_first" BEFORE DELETE ON "payroll_exports"
	FOR EACH ROW EXECUTE FUNCTION "payroll_export_goes_last_first"();
