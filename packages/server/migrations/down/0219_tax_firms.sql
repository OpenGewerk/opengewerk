-- Takes back 0219 (#351). It stops while a tax firm was invited: which firm
-- was let see what, and what it looked at, stands nowhere else. Which they are:
--
--   select name, scopes, connected_at, ended_at from tax_firms order by created_at;
--
-- Run as the superuser, like every rollback.
LOCK TABLE "tax_firms", "tax_firm_tokens", "access_log" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	ALTER TABLE "tax_firms" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "tax_firms") THEN
		RAISE EXCEPTION 'Es gibt eingeladene Kanzleien. Was sie sehen durften und was sie angesehen haben, steht nirgends sonst; die Rücknahme von 0219 bricht ab.';
	END IF;
END
$$;--> statement-breakpoint
DROP FUNCTION "tax_firm_for"(text);--> statement-breakpoint
ALTER TABLE "access_log" DROP CONSTRAINT "access_log_one_reader";--> statement-breakpoint
ALTER TABLE "access_log" DROP COLUMN "tax_firm_id", DROP COLUMN "user_reference", DROP COLUMN "request_id",
	DROP COLUMN "scope", DROP COLUMN "missing_scope";--> statement-breakpoint
ALTER TABLE "access_log" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
DROP TABLE "tax_firm_tokens";--> statement-breakpoint
DROP TABLE "tax_firms";--> statement-breakpoint
ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_remove("rights", 'tax_firm.manage')
 WHERE 'tax_firm.manage' = ANY ("rights");--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
