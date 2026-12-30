-- The bank statements in the deletion concept (#1331). Read once, a
-- transaction was kept for good: the application could neither change nor
-- delete it (0204), and names, accounts and purposes would have stayed past
-- the eight years a voucher is kept.
--
-- **From when on**: a voucher is kept from the end of the year it was made in
-- (section 147 (4) AO), which for a statement is the day the bank made it and
-- not that of its last transaction. A statement read before this migration
-- (0.12.0) does not say it any more, and counts from the day it was read: it
-- was there by then, so it is kept too long rather than too short. The day is
-- filled in by rewriting the column: that asks neither the policies, under
-- which the owner finds no row (0029), nor the trigger of the change log. A
-- transaction booked for a later day, up to 31 days ahead, counts with its
-- own, as it does when a statement is read (`madeOnOf`); that takes an update,
-- so force and the triggers rest for it. The day of reading is the default from
-- then on: 0.12.0, which runs on until the update has ended, does not name
-- the column.
--
-- **The way in**: `bank_statement_erasing(statement)` is true only in the
-- transaction that wrote the line of the protocol for this statement, which
-- only whoever leads the business may write. `goes_only_with_its_statement`
-- asks it before every deletion, of the statement and of its transactions.
--
-- **The file** goes as that of a document does (0140): a trigger takes it as
-- the owner of the tables, unless another record still names it.
--
-- **The change log** tells a statement as an import from DATANORM (0062) and
-- the deletion of a supplier (0210): in one entry, of the statement. Its file
-- shows every value of its transactions. Field by field, reading in and
-- deleting 7,500 of them were 180,000 values to black out, and for two
-- minutes nobody else in the business could write. `told_by_its_statement`
-- is true only in the transaction that wrote the statement or deletes it;
-- whatever else is written of a transaction or a link is logged by itself.
ALTER TYPE "public"."erasure_kind" ADD VALUE 'bank_statement';--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN "made_on" date DEFAULT '2026-12-30' NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_statements" ALTER COLUMN "made_on" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "bank_statements" ALTER COLUMN "made_on" SET DATA TYPE date USING (created_at AT TIME ZONE 'Europe/Berlin')::date;--> statement-breakpoint
ALTER TABLE "bank_statements" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bank_transactions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bank_statements" DISABLE TRIGGER USER;--> statement-breakpoint
UPDATE "bank_statements" s
   SET "made_on" = later.last
  FROM (
	SELECT t.tenant_id, t.statement_id, max(t.booked_on) AS last
	  FROM "bank_transactions" t
	  JOIN "bank_statements" r ON r.tenant_id = t.tenant_id AND r.id = t.statement_id
	 WHERE t.booked_on > r.made_on AND t.booked_on <= r.made_on + 31
	 GROUP BY t.tenant_id, t.statement_id
  ) later
 WHERE s.tenant_id = later.tenant_id AND s.id = later.statement_id;--> statement-breakpoint
ALTER TABLE "bank_statements" ENABLE TRIGGER USER;--> statement-breakpoint
ALTER TABLE "bank_transactions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bank_statements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bank_statements" ALTER COLUMN "made_on" SET DEFAULT (now() at time zone 'Europe/Berlin')::date;--> statement-breakpoint
CREATE FUNCTION "bank_statement_erasing"(p_statement uuid) RETURNS boolean
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
	SELECT p_statement IS NOT NULL AND EXISTS (
		SELECT 1 FROM public.erasures e
		 WHERE e.record_id = p_statement
		   AND e.kind::text = 'bank_statement'
		   AND e.xmin = pg_current_xact_id()::xid)
$$;--> statement-breakpoint
CREATE FUNCTION "told_by_its_statement"(p_statement uuid) RETURNS boolean
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
	SELECT public.bank_statement_erasing(p_statement) OR EXISTS (
		SELECT 1 FROM public.bank_statements s
		 WHERE s.id = p_statement
		   AND s.xmin = pg_current_xact_id()::xid)
$$;--> statement-breakpoint
CREATE FUNCTION "link_goes_with_its_statement"(p_transaction uuid) RETURNS boolean
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
	SELECT EXISTS (
		SELECT 1 FROM public.bank_transactions t
		 WHERE t.id = p_transaction
		   AND public.bank_statement_erasing(t.statement_id))
$$;--> statement-breakpoint
CREATE FUNCTION "goes_only_with_its_statement"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF public.bank_statement_erasing(coalesce((to_jsonb(old)->>'statement_id')::uuid, old.id)) THEN
		RETURN old;
	END IF;

	RAISE EXCEPTION 'Ein Kontoauszug und seine Umsätze gehen nur nach dem Löschkonzept.'
		USING ERRCODE = 'OG001';
END;
$$;--> statement-breakpoint
CREATE FUNCTION "bank_statement_takes_its_file"() RETURNS trigger
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- Named by a value, which no key holds: it stays (0140).
	IF public.file_named_by_a_value(old.tenant_id, old.file_sha256) THEN
		RETURN NULL;
	END IF;

	PERFORM set_config('app.taking_file', old.tenant_id::text || '/' || old.file_sha256, true);

	BEGIN
		DELETE FROM public.files WHERE tenant_id = old.tenant_id AND sha256 = old.file_sha256;
	EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
		-- Another record still names the file, and it stays.
		NULL;
	END;

	PERFORM set_config('app.taking_file', '', true);

	RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "bank_statement_takes_its_file"() FROM PUBLIC;--> statement-breakpoint
GRANT DELETE ON "bank_statements" TO "opengewerk_app";--> statement-breakpoint
GRANT DELETE ON "bank_transactions" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "bank_statements_go_by_the_concept" BEFORE DELETE ON "bank_statements"
	FOR EACH ROW EXECUTE FUNCTION "goes_only_with_its_statement"();--> statement-breakpoint
CREATE TRIGGER "bank_transactions_go_by_the_concept" BEFORE DELETE ON "bank_transactions"
	FOR EACH ROW EXECUTE FUNCTION "goes_only_with_its_statement"();--> statement-breakpoint
CREATE TRIGGER "bank_statements_take_their_file" AFTER DELETE ON "bank_statements"
	FOR EACH ROW EXECUTE FUNCTION "bank_statement_takes_its_file"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "bank_transactions";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER UPDATE ON "bank_transactions"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes_new" AFTER INSERT ON "bank_transactions"
	FOR EACH ROW WHEN (NOT public.told_by_its_statement(new.statement_id)) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes_gone" AFTER DELETE ON "bank_transactions"
	FOR EACH ROW WHEN (NOT public.told_by_its_statement(old.statement_id)) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "bank_links";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE ON "bank_links"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes_gone" AFTER DELETE ON "bank_links"
	FOR EACH ROW WHEN (NOT public.link_goes_with_its_statement(old.transaction_id)) EXECUTE FUNCTION "record_change"();
