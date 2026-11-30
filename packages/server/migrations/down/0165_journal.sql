-- Takes the journal out again, back to how 0164 left things.
--
-- The rows go with the tables, and the triggers that keep them go along: they
-- refuse every removal of a row and TRUNCATE, not a dropped table. What was booked
-- and which months were closed stand in the audit log of each business, which
-- keeps its entries about the tables, the same choice as in every earlier
-- rollback. A rollback of a journal that holds bookings is for a test
-- database: in a running business the bookings have to be kept for ten years
-- (§ 147 AO).
--
-- The rights `journal.read` and `journal.write` leave every role that has them,
-- and the application may change every column of an own account again.
--
-- Run as the superuser, like every rollback.
DROP TABLE IF EXISTS "journal_lines";--> statement-breakpoint
DROP TABLE IF EXISTS "journal_entries";--> statement-breakpoint
DROP TABLE IF EXISTS "journal_periods";--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_entry_as_entered"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_entry_sealed_once"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_entry_posted_at_end"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_line_as_entered"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_line_stays"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_period_as_closed"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_period_stays"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_not_emptied"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "lock_journal_year"(uuid, integer);--> statement-breakpoint
ALTER TABLE "own_accounts" DROP CONSTRAINT IF EXISTS "own_accounts_tenant_id_key";--> statement-breakpoint
REVOKE UPDATE ("name", "updated_at") ON "own_accounts" FROM "opengewerk_app";--> statement-breakpoint
GRANT UPDATE ON "own_accounts" TO "opengewerk_app";--> statement-breakpoint
ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_remove(array_remove("rights", 'journal.read'), 'journal.write')
 WHERE 'journal.read' = ANY ("rights") OR 'journal.write' = ANY ("rights");--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
