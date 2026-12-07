-- Closes the tasks of deadlines dropped before the pass closed them itself
-- (#1166): a task the reminder of a deadline made for its due day, still open
-- although the source of the deadline asks for it no more, as a paid invoice
-- or a quote that was followed. A task a deadline still open shares, one for
-- every deadline due the same day at the same site, stays open, unless that
-- deadline moved to another day since. A deadline
-- that comes back opens the task of its day again, as the pass does from now.
--
-- An installation migrates as the owner of the tables, under FORCE, where the
-- update would meet no row: the tables it touches go without FORCE for it and
-- get it back right after.
ALTER TABLE "tasks" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deadlines" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tasks" t
   SET "status" = 'done'
 WHERE t."status" = 'open' AND t."deleted_at" IS NULL
   AND EXISTS (SELECT 1 FROM "deadlines" d
                WHERE d."tenant_id" = t."tenant_id" AND d."task_id" = t."id"
                  AND d."status" = 'dropped' AND d."reminded_for" = d."due_on")
   AND NOT EXISTS (SELECT 1 FROM "deadlines" o
                    WHERE o."tenant_id" = t."tenant_id" AND o."task_id" = t."id"
                      AND o."status" = 'open' AND o."reminded_for" = o."due_on");--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "audit_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deadlines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tasks" FORCE ROW LEVEL SECURITY;
