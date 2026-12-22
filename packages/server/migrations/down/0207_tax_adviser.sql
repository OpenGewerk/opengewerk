-- Takes back 0207 (#326). It stops while somebody has the role or there is a
-- question: the version before would leave an access without any right, and
-- what was asked and answered stands nowhere else. Which they are:
--
--   select user_id from memberships where 'tax_adviser' = any (roles);
--   select email from invitations where 'tax_adviser' = any (roles)
--      and redeemed_at is null and revoked_at is null and expires_at > now();
--   select id, body, state from inquiries order by created_at;
--
-- The log of what somebody from outside was shown goes with its table. Run as
-- the superuser, like every rollback.
LOCK TABLE "inquiries", "invitations", "memberships" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	ALTER TABLE "memberships" NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE "invitations" NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE "inquiries" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "memberships" WHERE 'tax_adviser' = ANY ("roles"))
	   OR EXISTS (SELECT 1 FROM "invitations"
	               WHERE 'tax_adviser' = ANY ("roles")
	                 AND "redeemed_at" IS NULL AND "revoked_at" IS NULL AND "expires_at" > now()) THEN
		RAISE EXCEPTION 'Es gibt Zugänge oder offene Einladungen mit der Rolle Steuerberater; die Rücknahme von 0207 bricht ab. Welche es sind, zeigen die Abfragen in der Rücknahme.';
	END IF;

	IF EXISTS (SELECT 1 FROM "inquiries") THEN
		RAISE EXCEPTION 'Es gibt Rückfragen zu Belegen. Sie stehen nirgends sonst; die Rücknahme von 0207 bricht ab.';
	END IF;

	ALTER TABLE "invitations" FORCE ROW LEVEL SECURITY;
	ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;
END
$$;--> statement-breakpoint
DROP TABLE "inquiry_answers";--> statement-breakpoint
DROP TABLE "inquiries";--> statement-breakpoint
DROP TABLE "access_log";--> statement-breakpoint
ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
DELETE FROM "tenant_roles" WHERE "key" = 'tax_adviser';--> statement-breakpoint
UPDATE "tenant_roles" SET "rights" = array_remove("rights", 'inquiry.write') WHERE 'inquiry.write' = ANY ("rights");--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
