-- Takes back 0187 (#325). The role Buchhaltung goes from every business, as
-- long as no account and no open invitation names it: the version before
-- does not know the role, and a membership naming it would hold rights that
-- version cannot read. While one does, this rollback stops.

DO $$
BEGIN
	ALTER TABLE memberships NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE invitations NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM memberships WHERE 'bookkeeping' = ANY (roles))
	   OR EXISTS (SELECT 1 FROM invitations
	               WHERE 'bookkeeping' = ANY (roles)
	                 AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > now()) THEN
		RAISE EXCEPTION 'Ein Zugang oder eine offene Einladung hat die Rolle Buchhaltung. Die Rücknahme von 0187 bricht deshalb ab; erst die Rolle dort ändern.';
	END IF;

	ALTER TABLE invitations FORCE ROW LEVEL SECURITY;
	ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
END
$$;

ALTER TABLE "tenant_roles" NO FORCE ROW LEVEL SECURITY;
SELECT set_config('app.reason', 'migration', true);
DELETE FROM "tenant_roles" WHERE "key" = 'bookkeeping';
SELECT set_config('app.reason', '', true);
ALTER TABLE "tenant_roles" FORCE ROW LEVEL SECURITY;
