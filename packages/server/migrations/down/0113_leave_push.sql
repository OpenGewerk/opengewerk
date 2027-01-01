-- Takes back 0113 (#806): its two values go from `push_kind`, with the messages
-- of a request for leave and those about an infected file (0189): the version
-- before could not send one.

-- The type is made anew without what 0113 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TYPE "public"."push_kind" RENAME TO "push_kind_before";--> statement-breakpoint
CREATE TYPE "public"."push_kind" AS ENUM('task_due', 'deadline_due', 'appointment', 'test');--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
DELETE FROM "push_outbox" WHERE "kind"::text <> ALL (enum_range(NULL::"public"."push_kind")::text[]);--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "push_outbox" ALTER COLUMN "kind" TYPE "public"."push_kind" USING "kind"::text::"public"."push_kind";--> statement-breakpoint
DROP TYPE "public"."push_kind_before";--> statement-breakpoint
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."push_kind" OWNER TO %I', owner);
END
$$;
