-- Leave for further education as a kind of absence (#1294, Feature-Gliederung
-- 4.9): the kind, and the state a person works in where it is not the state
-- of the business. PostgreSQL cannot take a value of an enum back; the
-- rollback stops while an absence of the kind is there, and IF NOT EXISTS
-- lets this migration run again after it.
--
-- **The last day for an answer**, `absences.answer_by`: set when somebody
-- asks for leave for further education, by the law of their state then, so
-- that a state changed later does not move it; null for every other absence.
--
-- **The arbitration board**, `absences.arbitration_at`: when the office
-- recorded that it was called for a course, in a state whose law then lets
-- no fiction begin (Baden-Württemberg); null for every other absence.
--
-- **The state of the law of a course**, `absences.law_state`: the state
-- whose law held when the course was asked for, which the last day for an
-- answer and the arbitration board follow; null for every other absence.
--
-- **The state of a person**, `person_work_states`: one row for a person, no
-- row is the state of the business. Written by whoever keeps absences; the
-- deletion of the file of somebody who left takes it (DELETE), like the
-- working time agreed. With the change log like the rest of the file.
--
-- **Fits the version before it**: an unused value of an enum asks for
-- nothing, and the version before neither reads nor writes the table.
ALTER TYPE "public"."absence_kind" ADD VALUE IF NOT EXISTS 'education_leave';--> statement-breakpoint
CREATE TABLE "person_work_states" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "person_work_states_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "person_work_states_state_known" CHECK ("person_work_states"."state" in ('DE-SH', 'DE-HH', 'DE-NI', 'DE-HB', 'DE-NW', 'DE-HE', 'DE-RP', 'DE-BW', 'DE-BY', 'DE-SL', 'DE-BE', 'DE-BB', 'DE-MV', 'DE-SN', 'DE-ST', 'DE-TH'))
);
--> statement-breakpoint
ALTER TABLE "person_work_states" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "absences" ADD COLUMN "answer_by" date;--> statement-breakpoint
ALTER TABLE "person_work_states" ADD CONSTRAINT "person_work_states_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_work_states" ADD CONSTRAINT "person_work_states_of_somebody_here" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "person_work_states_one_a_person" ON "person_work_states" USING btree ("tenant_id","person_id") WHERE "person_work_states"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "absences" ADD CONSTRAINT "absences_answer_by_of_a_course" CHECK ("absences"."answer_by" is null or "absences"."kind"::text = 'education_leave');--> statement-breakpoint
ALTER TABLE "absences" ADD COLUMN "arbitration_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "absences" ADD CONSTRAINT "absences_arbitration_of_a_course" CHECK ("absences"."arbitration_at" is null or "absences"."kind"::text = 'education_leave');--> statement-breakpoint
ALTER TABLE "absences" ADD COLUMN "law_state" text;--> statement-breakpoint
ALTER TABLE "absences" ADD CONSTRAINT "absences_law_state_of_a_course" CHECK ("absences"."law_state" is null or ("absences"."kind"::text = 'education_leave' and "absences"."law_state" in ('DE-SH', 'DE-HH', 'DE-NI', 'DE-HB', 'DE-NW', 'DE-HE', 'DE-RP', 'DE-BW', 'DE-BY', 'DE-SL', 'DE-BE', 'DE-BB', 'DE-MV', 'DE-SN', 'DE-ST', 'DE-TH')));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "person_work_states" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("person_work_states"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("person_work_states"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "person_work_states" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "person_work_states" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "person_work_states"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "person_work_states"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();
