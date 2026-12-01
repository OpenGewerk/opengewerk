-- A request for deletion no longer puts its task on the devices of whoever
-- works for its customer (GHSA-pp52-55hm-2pv7). Its deadline hangs on no
-- customer from this release on, like the one of a request for access, and
-- takes that over on its next pass; the tasks already made from such a
-- deadline lose their customer here. The change is logged like any other:
-- the customer of a task is a key that moves it between what devices hold,
-- so that a device that held the task lets it go with its next exchange.
--
-- An installation migrates as the owner of the tables, under FORCE, where the
-- update would meet no row: the tables it touches go without FORCE for it and
-- get it back right after.
ALTER TABLE "tasks" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deadlines" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
-- A task of a request answered already is done: until now the deletion or
-- restriction of its customer took it along, which without the customer it
-- would no longer do, and it would come back open.
UPDATE "tasks" t
	SET "status" = 'done'
	FROM "deadlines" d
	WHERE d.tenant_id = t.tenant_id AND d.task_id = t.id
		AND d.kind = 'privacy.erasure_request' AND d.status = 'dropped' AND t.status = 'open';--> statement-breakpoint
UPDATE "tasks" t
	SET "customer_id" = NULL
	FROM "deadlines" d
	WHERE d.tenant_id = t.tenant_id AND d.task_id = t.id
		AND d.kind = 'privacy.erasure_request' AND t.customer_id IS NOT NULL;--> statement-breakpoint
UPDATE "deadlines"
	SET "customer_id" = NULL
	WHERE "kind" = 'privacy.erasure_request' AND "customer_id" IS NOT NULL;--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "audit_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deadlines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tasks" FORCE ROW LEVEL SECURITY;
