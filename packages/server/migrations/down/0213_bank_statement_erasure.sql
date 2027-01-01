-- Takes back 0213 (#1331). A line of the protocol says which statement the
-- deletion concept deleted, and this rollback deletes none of them. While
-- there is one, it stops. Which they are, this shows:
--
--   select label, created_at from erasures where kind::text = 'bank_statement';
--
-- What a deletion already took stays gone. `erasure_kind` is made again
-- without `bank_statement`, as 0132 does for the sites.

DO $$
BEGIN
	ALTER TABLE "erasures" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "erasures" WHERE kind::text = 'bank_statement') THEN
		RAISE EXCEPTION 'Es gibt schon gelöschte Kontoauszüge im Protokoll des Löschkonzepts. Die Rücknahme von 0213 löscht sie nicht und bricht deshalb ab.';
	END IF;

	ALTER TABLE "erasures" FORCE ROW LEVEL SECURITY;

	-- The statements going by themselves is a setting, and it goes with the kind.
	ALTER TABLE "erasure_automations" NO FORCE ROW LEVEL SECURITY;
	DELETE FROM "erasure_automations" WHERE kind::text = 'bank_statement';
	ALTER TABLE "erasure_automations" FORCE ROW LEVEL SECURITY;
END
$$;

DROP TRIGGER "audit_changes_gone" ON "bank_links";
DROP TRIGGER "audit_changes" ON "bank_links";
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "bank_links"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();
DROP TRIGGER "audit_changes_gone" ON "bank_transactions";
DROP TRIGGER "audit_changes_new" ON "bank_transactions";
DROP TRIGGER "audit_changes" ON "bank_transactions";
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "bank_transactions"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();
DROP FUNCTION "link_goes_with_its_statement"(uuid);
DROP FUNCTION "told_by_its_statement"(uuid);
DROP TRIGGER "bank_statements_take_their_file" ON "bank_statements";
DROP TRIGGER "bank_transactions_go_by_the_concept" ON "bank_transactions";
DROP TRIGGER "bank_statements_go_by_the_concept" ON "bank_statements";
REVOKE DELETE ON "bank_transactions" FROM "opengewerk_app";
REVOKE DELETE ON "bank_statements" FROM "opengewerk_app";
DROP FUNCTION "bank_statement_takes_its_file"();
DROP FUNCTION "goes_only_with_its_statement"();
DROP FUNCTION "bank_statement_erasing"(uuid);
ALTER TABLE "bank_statements" DROP COLUMN "made_on";

ALTER TYPE "public"."erasure_kind" RENAME TO "erasure_kind_with_statements";
CREATE TYPE "public"."erasure_kind" AS ENUM('prospect', 'customer', 'sickness', 'staff_year', 'person', 'site');
ALTER TABLE "erasures" ALTER COLUMN "kind" TYPE "public"."erasure_kind" USING "kind"::text::"public"."erasure_kind";
ALTER TABLE "erasure_automations" ALTER COLUMN "kind" TYPE "public"."erasure_kind" USING "kind"::text::"public"."erasure_kind";
DROP TYPE "public"."erasure_kind_with_statements";

-- The superuser who runs this made the type, and it would stay theirs: the
-- next update runs as the owner of the tables and could not change it (#1525).
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."erasure_kind" OWNER TO %I', owner);
END
$$;
