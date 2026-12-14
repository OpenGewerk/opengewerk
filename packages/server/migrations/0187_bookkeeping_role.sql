-- The role Buchhaltung for every business there is (#325), with the rights
-- and the second factor `roles.bookkeeping` has in the code from now on. A
-- business created from here on gets it with the other shipped roles. A
-- business without any role yet, one the version before created after its
-- migrations ran, is left alone: the next start writes all shipped roles for
-- it (`completeRoles`), and a single row here would keep it from doing so.
--
-- As the owner of the tables, which under FORCE sees no row of either table
-- (0029, 0095): both go without it for this statement.
ALTER TABLE "tenants" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
INSERT INTO "tenant_roles" ("tenant_id", "key", "label", "leads", "second_factor", "rights")
SELECT "tenants"."id", 'bookkeeping', 'Buchhaltung', false, true, ARRAY[
	'customer.read', 'job.read', 'job.read.all', 'document.read',
	'payment.read', 'payment.write', 'journal.read', 'journal.write',
	'attachment.read', 'settings.read', 'sync.read', 'push.write'
]::text[]
  FROM "tenants"
 WHERE EXISTS (SELECT 1 FROM "tenant_roles" WHERE "tenant_roles"."tenant_id" = "tenants"."id")
 ORDER BY "tenants"."id"
ON CONFLICT ("tenant_id", "key") DO NOTHING;--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
