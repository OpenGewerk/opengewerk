-- The conflicts of the sync about records that never came to be
-- (GHSA-9fqg-2836-72wm). Since 0173 a deletion under the concept empties the
-- conflicts about the rows it touches, by the key of the record. A record a
-- device wanted to create and the server refused has no row: the photo or the
-- note to a job the office had removed. What the device wanted to write names
-- the job all the same, and with it the customer.
--
-- So a conflict belongs to a deletion as well when a value of it is the key of
-- a record the deletion emptied, or of one that never came to be and whose own
-- conflict was emptied: the version of a photo names the photo, and only the
-- photo names the job. Which tables a record can point at, its foreign keys say.
--
-- A site stands on after its customer went, without his notes, and may go to
-- another customer. It counts only once it is deleted itself, which the reason
-- of that deletion tells (`erasureKindWords.site`).
--
-- **Fits the version before it**, which writes its conflicts the same way.
CREATE FUNCTION "conflict_of_an_erasure"(p_tenant uuid, p_entity text, p_record uuid, p_wanted jsonb) RETURNS boolean
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
	WITH named AS (
		SELECT DISTINCT t.relname::text AS table_name, v.value::uuid AS record_id
		  FROM jsonb_each_text(p_wanted) AS v
		  JOIN pg_constraint k ON k.contype = 'f' AND k.conrelid = to_regclass(format('public.%I', p_entity))
		  JOIN pg_class t ON t.oid = k.confrelid
		 WHERE v.value ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
	)
	SELECT EXISTS (
		SELECT 1
		  FROM public.audit_entries e
		  JOIN public.audit_redactions r ON r.tenant_id = e.tenant_id AND r.entry_id = e.id
		 WHERE e.tenant_id = p_tenant AND e.table_name = p_entity AND e.record_id = p_record
		   AND r.reason LIKE 'Gelöscht nach dem Löschkonzept:%'
	) OR EXISTS (
		SELECT 1
		  FROM named n
		  JOIN public.audit_entries e
		    ON e.tenant_id = p_tenant AND e.table_name = n.table_name AND e.record_id = n.record_id
		  JOIN public.audit_redactions r ON r.tenant_id = e.tenant_id AND r.entry_id = e.id
		 WHERE r.reason LIKE 'Gelöscht nach dem Löschkonzept:%'
		   AND (n.table_name <> 'sites' OR r.reason LIKE 'Gelöscht nach dem Löschkonzept: ein Objekt %')
	) OR EXISTS (
		SELECT 1
		  FROM named n
		  JOIN public.sync_conflicts c
		    ON c.tenant_id = p_tenant AND c.entity = n.table_name AND c.record_id = n.record_id
		 WHERE c.wanted = '{}'::jsonb AND c.seen = '{}'::jsonb AND c.found = '{}'::jsonb AND c.fields = '{}'
		   AND NOT EXISTS (
				SELECT 1 FROM public.audit_entries e
				 WHERE e.tenant_id = p_tenant AND e.table_name = n.table_name AND e.record_id = n.record_id)
	)
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "conflict_of_an_erasure"(uuid, text, uuid, jsonb) FROM PUBLIC;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "conflict_of_erased_record_kept_empty"() RETURNS trigger
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.lock_sync_counter(new.tenant_id);
	PERFORM public.lock_audit_chain(new.tenant_id);

	IF public.conflict_of_an_erasure(new.tenant_id, new.entity, new.record_id, new.wanted) THEN
		new.fields := '{}';
		new.wanted := '{}'::jsonb;
		new.seen := '{}'::jsonb;
		new.found := '{}'::jsonb;
	END IF;

	RETURN new;
END;
$$;--> statement-breakpoint
-- Those of the deletions before, round by round: a photo first, its version
-- after it. An installation migrates as the owner of the tables, under FORCE,
-- where the update would meet no row; the log it may read.
ALTER TABLE "sync_conflicts" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
BEGIN
	LOOP
		UPDATE public.sync_conflicts c
		   SET fields = '{}', wanted = '{}'::jsonb, seen = '{}'::jsonb, found = '{}'::jsonb, updated_at = now()
		 WHERE c.wanted <> '{}'::jsonb
		   AND public.conflict_of_an_erasure(c.tenant_id, c.entity, c.record_id, c.wanted);

		EXIT WHEN NOT FOUND;
	END LOOP;
END;
$$;--> statement-breakpoint
ALTER TABLE "sync_conflicts" FORCE ROW LEVEL SECURITY;
