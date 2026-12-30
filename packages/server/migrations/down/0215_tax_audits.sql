-- Takes back 0215 (#345). It stops while an access or an open invitation has
-- the role, or while there is an audit: which days the tax office was shown,
-- and when the files left, stands nowhere else. Which they are:
--
--   select user_id from memberships where 'tax_auditor' = any (roles);
--   select email from invitations where 'tax_auditor' = any (roles)
--      and redeemed_at is null and revoked_at is null and expires_at > now();
--   select from_day, until_day, open_until from tax_audits order by created_at;
--
-- Run as the superuser, like every rollback.
LOCK TABLE "tax_audits", "invitations", "memberships" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	ALTER TABLE "memberships" NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE "invitations" NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE "tax_audits" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "memberships" WHERE 'tax_auditor' = ANY ("roles"))
	   OR EXISTS (SELECT 1 FROM "invitations"
	               WHERE 'tax_auditor' = ANY ("roles")
	                 AND "redeemed_at" IS NULL AND "revoked_at" IS NULL AND "expires_at" > now()) THEN
		RAISE EXCEPTION 'Es gibt Zugänge oder offene Einladungen mit der Rolle Betriebsprüfung; die Rücknahme von 0215 bricht ab. Welche es sind, zeigen die Abfragen in der Rücknahme.';
	END IF;

	IF EXISTS (SELECT 1 FROM "tax_audits") THEN
		RAISE EXCEPTION 'Es gibt Betriebsprüfungen. Welche Tage das Finanzamt gesehen hat, steht nirgends sonst; die Rücknahme von 0215 bricht ab.';
	END IF;

	ALTER TABLE "invitations" FORCE ROW LEVEL SECURITY;
	ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;
END
$$;--> statement-breakpoint
DROP TABLE "tax_audits";--> statement-breakpoint
ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
DELETE FROM "tenant_roles" WHERE "key" = 'tax_auditor';--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_remove(array_remove("rights", 'tax_audit.manage'), 'tax_audit.read')
 WHERE 'tax_audit.manage' = ANY ("rights") OR 'tax_audit.read' = ANY ("rights");--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
