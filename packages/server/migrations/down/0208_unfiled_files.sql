-- Back to how 0207 left things: a file that was stored and never filed stays,
-- and who stored a file is written once. What the runs took out stays out;
-- nothing named it. The time of the uploads stays as well: the version before
-- does not ask for it.
--
-- Run as the superuser, like every rollback.
DROP FUNCTION IF EXISTS "take_unfiled_files"(uuid, text[]);--> statement-breakpoint
DROP FUNCTION IF EXISTS "unfiled_files"(timestamp with time zone, text, integer);--> statement-breakpoint
REVOKE UPDATE ("updated_at") ON "file_uploads" FROM "opengewerk_app";--> statement-breakpoint
DROP POLICY IF EXISTS "timed_by_the_database" ON "file_uploads";--> statement-breakpoint
DROP POLICY IF EXISTS "readable_by_the_owner" ON "file_uploads";
