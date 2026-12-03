-- The conflicts of the sync about rows a deletion under the concept emptied
-- (GHSA-6c73-4mm5-wv3m). A conflict keeps what a device wanted to write, what
-- it had seen and what the server had, which are values of those rows as
-- well, and the deletion left them standing. Since this release every
-- deletion empties them with the rows it touches; here those of the
-- deletions before it follow, and a conflict that comes after keeps none.
--
-- Which rows a deletion touched, the change log tells: it blacked out every
-- value of them with the reason of its kind, and every such reason starts the
-- same. A value somebody blacked out by hand has a reason of its own, and its
-- record keeps its values; its conflicts stay. The entity of a conflict is the
-- name of its table. A conflict stays, open or resolved, as a device gets one
-- about a record it may not see: without fields and values.
--
-- A row the deletion emptied without removing it counts as well, on purpose:
-- the site of a deleted customer stays until its own deletion, without his
-- notes, and a conflict about it comes without values from then on, also once
-- the site went to another customer. A site travels as master data, which a
-- device does not change, so such a conflict is rare, and it can still be
-- closed.
--
-- A device that was away sends its change to a record after the deletion,
-- and the conflict it meets is written without values. One that sends it while
-- the deletion runs read the record before the deletion reached it, and the
-- deletion does not see its conflict: the conflict waits for the counter of
-- the sync and the chain of the log, which the deletion holds until it is
-- through, and finds what it blacked out after. Taken in the order every write
-- of the business takes them (opengewerk#914), as the owner of the tables,
-- since the application has no right on either.
CREATE FUNCTION "conflict_of_erased_record_kept_empty"() RETURNS trigger
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.lock_sync_counter(new.tenant_id);
	PERFORM public.lock_audit_chain(new.tenant_id);

	IF EXISTS (SELECT 1 FROM public.audit_entries e
	             JOIN public.audit_redactions r ON r.tenant_id = e.tenant_id AND r.entry_id = e.id
	            WHERE e.tenant_id = new.tenant_id AND e.table_name = new.entity AND e.record_id = new.record_id
	              AND r.reason LIKE 'Gelöscht nach dem Löschkonzept:%') THEN
		new.fields := '{}';
		new.wanted := '{}'::jsonb;
		new.seen := '{}'::jsonb;
		new.found := '{}'::jsonb;
	END IF;

	RETURN new;
END;
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "conflict_of_erased_record_kept_empty"() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "conflicts_of_erased_records_kept_empty" BEFORE INSERT ON "sync_conflicts"
	FOR EACH ROW EXECUTE FUNCTION "conflict_of_erased_record_kept_empty"();--> statement-breakpoint
-- An installation migrates as the owner of the tables, under FORCE, where the
-- update would meet no row: the tables it reads and writes go without FORCE
-- for it and get it back right after.
ALTER TABLE "sync_conflicts" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_redactions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "sync_conflicts" c
   SET "fields" = '{}', "wanted" = '{}'::jsonb, "seen" = '{}'::jsonb, "found" = '{}'::jsonb, "updated_at" = now()
 WHERE EXISTS (SELECT 1 FROM "audit_entries" e
                 JOIN "audit_redactions" r ON r."tenant_id" = e."tenant_id" AND r."entry_id" = e."id"
                WHERE e."tenant_id" = c."tenant_id" AND e."table_name" = c."entity" AND e."record_id" = c."record_id"
                  AND r."reason" LIKE 'Gelöscht nach dem Löschkonzept:%');--> statement-breakpoint
ALTER TABLE "audit_redactions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sync_conflicts" FORCE ROW LEVEL SECURITY;
