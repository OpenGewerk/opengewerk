-- Takes back 0111 (#290). The appointments and who goes to them go; the
-- value `appointment` goes from `push_kind`, with the messages about them: the
-- version before could not send one.
DROP TABLE "appointment_people";--> statement-breakpoint
DROP TABLE "appointments";--> statement-breakpoint

-- The type is made anew without what 0111 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
DELETE FROM "push_outbox" WHERE "kind"::text IN ('appointment');--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TYPE "public"."push_kind" RENAME TO "push_kind_before";--> statement-breakpoint
CREATE TYPE "public"."push_kind" AS ENUM('task_due', 'deadline_due', 'test');--> statement-breakpoint
ALTER TABLE "push_outbox" ALTER COLUMN "kind" TYPE "public"."push_kind" USING "kind"::text::"public"."push_kind";--> statement-breakpoint
DROP TYPE "public"."push_kind_before";--> statement-breakpoint
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."push_kind" OWNER TO %I', owner);
END
$$;
