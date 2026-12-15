-- A file the virus scanner refused is told by mail and by push as well as by
-- the task (#1299, decided by Moritz on 15.12.2026), to whoever leads the
-- business, once per person and day. Both enums gain the kind; PostgreSQL
-- cannot take a value back, so the rollback leaves them, and IF NOT EXISTS
-- lets this migration run again after it.
--
-- **The mark of a day**, `infected_file_marks`: that a person was told by
-- push on a day. The outboxes cannot be the mark: a mail that could not be
-- written leaves none, and the messages of a device go with the device, so
-- that a device signed in again would ring for a second finding. Written by
-- the server and nobody else: SELECT and INSERT, and DELETE for the marks of
-- the days before, which the pass over every business lets go each minute.
-- Gone with the membership. No audit trigger: the change log would keep what
-- this table lets go after a day.
--
-- **Fits the version before it**: an unused value of an enum asks for
-- nothing, and the version before neither reads nor writes the table.
ALTER TYPE "public"."mail_kind" ADD VALUE IF NOT EXISTS 'infected_file';--> statement-breakpoint
ALTER TYPE "public"."push_kind" ADD VALUE IF NOT EXISTS 'infected_file' BEFORE 'test';--> statement-breakpoint
CREATE TABLE "infected_file_marks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"day" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "infected_file_marks_person_day" UNIQUE("tenant_id","user_id","day")
);
--> statement-breakpoint
ALTER TABLE "infected_file_marks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "infected_file_marks" ADD CONSTRAINT "infected_file_marks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "infected_file_marks" ADD CONSTRAINT "infected_file_marks_of_somebody_who_works_here" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."memberships"("tenant_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "infected_file_marks" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("infected_file_marks"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("infected_file_marks"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "infected_file_marks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "infected_file_marks" TO "opengewerk_app";
