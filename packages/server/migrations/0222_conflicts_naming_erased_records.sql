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
-- photo names the job. Which field points at which table, the foreign keys say;
-- a field has the name of its column, and a text somebody wrote names nothing.
--
-- And only a record the deletion would have taken counts, had the server taken
-- it: what a deletion takes, `emptyCustomer` and `emptySite` say, and `named`
-- below says the same. The working time of the staff, the cash somebody noted,
-- the movements of a store and who was on a job stay after the customer and
-- the site. A site stands on after its customer went, without his notes, and
-- may go to another customer: its contacts, its ways in and its tasks go with
-- him, everything else once the site is deleted itself. A job or a document
-- there is goes with its customer alone; one that never came to be goes with
-- whatever it names, as no row of it comes up later. A photo at two places
-- belongs to the site `site_of_row` finds, and one there is goes with its
-- customer or its job. A defect, a protocol or a task goes with the site of the
-- job it names, and who saw a way in with the site it leads into. A defect or
-- a protocol that never came to be itself and names no installation and no
-- appliance there is, only a record that never came to be, goes with that
-- record.
--
-- A second change to a record that never came to be names nothing by itself:
-- it goes with the first. Times of the staff go by the year of each, and one
-- about a defect or a protocol that names an installation there is stays with
-- it. So a conflict without a value about a record that never came to be says
-- that a deletion emptied it: until 0.11.0 a refused deletion was written
-- without one as well, and those get here what is written since
-- (opengewerk#1397), a moment in the text a device sends.
--
-- The deletion asks the same function as the trigger, so that a conflict goes
-- whether it comes before or after. The owner of the tables, as whom the
-- trigger asks, reads for it where a record belongs. And those about a
-- record whose conflict was emptied, or that name it, follow it, whichever of
-- the two came first.
--
-- The index finds the conflicts about one record: every deletion and every
-- new conflict asks for them, and the update below asks once for each.
--
-- **Fits the version before it**, which writes its conflicts the same way.
CREATE INDEX "sync_conflicts_record_idx" ON "sync_conflicts" USING btree ("tenant_id","entity","record_id");--> statement-breakpoint
CREATE POLICY "readable_by_the_owner" ON "appliances" AS PERMISSIVE FOR SELECT TO current_user USING (true);--> statement-breakpoint
CREATE POLICY "readable_by_the_owner" ON "defects" AS PERMISSIVE FOR SELECT TO current_user USING (true);--> statement-breakpoint
CREATE POLICY "readable_by_the_owner" ON "installations" AS PERMISSIVE FOR SELECT TO current_user USING (true);--> statement-breakpoint
CREATE POLICY "readable_by_the_owner" ON "jobs" AS PERMISSIVE FOR SELECT TO current_user USING (true);--> statement-breakpoint
CREATE POLICY "readable_by_the_owner" ON "site_accesses" AS PERMISSIVE FOR SELECT TO current_user USING (true);--> statement-breakpoint
CREATE POLICY "readable_by_the_owner" ON "sites" AS PERMISSIVE FOR SELECT TO current_user USING (true);--> statement-breakpoint
-- Whether a deletion under the concept emptied a record: with its customer, or
-- with anything else, as a site, a year of the staff or a name.
CREATE FUNCTION "record_erased"(p_tenant uuid, p_table text, p_record uuid, p_with_customer boolean) RETURNS boolean
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
	SELECT EXISTS (
		SELECT 1
		  FROM public.audit_entries e
		  JOIN public.audit_redactions r ON r.tenant_id = e.tenant_id AND r.entry_id = e.id
		 WHERE e.tenant_id = p_tenant AND e.table_name = p_table AND e.record_id = p_record
		   AND r.reason LIKE 'Gelöscht nach dem Löschkonzept:%'
		   AND (r.reason LIKE 'Gelöscht nach dem Löschkonzept: ein Kunde%') = p_with_customer)
$$;--> statement-breakpoint
CREATE FUNCTION "conflict_of_an_erasure"(p_tenant uuid, p_entity text, p_record uuid, p_wanted jsonb) RETURNS boolean
	LANGUAGE sql
	STABLE
	COST 10000
	SET search_path = pg_catalog, public, pg_temp
AS $$
	WITH pointed AS (
		SELECT DISTINCT a.attname::text AS column_name, t.relname::text AS table_name, v.value::uuid AS record_id
		  FROM jsonb_each_text(p_wanted) AS v
		  JOIN pg_attribute a ON a.attrelid = to_regclass(format('public.%I', p_entity))
		                     AND a.attname = lower(regexp_replace(v.key, '([A-Z])', '_\1', 'g'))
		  JOIN pg_constraint k ON k.contype = 'f' AND k.conrelid = a.attrelid AND a.attnum = ANY (k.conkey)
		  JOIN pg_class t ON t.oid = k.confrelid
		 WHERE v.value ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
	), itself AS (
		SELECT EXISTS (
			SELECT 1 FROM public.audit_entries e
			 WHERE e.tenant_id = p_tenant AND e.table_name = p_entity AND e.record_id = p_record) AS taken
	), elsewhere AS (
		-- A photo at a site that still stands, whatever else it names.
		SELECT s.id
		  FROM public.sites s
		 WHERE p_entity = 'attachments' AND s.tenant_id = p_tenant
		   AND s.id = (SELECT public.site_of_row(jsonb_object_agg(p.column_name, p.record_id)) FROM pointed p)
		   AND NOT public.record_erased(p_tenant, 'sites', s.id, false)
	), named AS (
		SELECT p.table_name, p.record_id, true AS of_its_own
		  FROM pointed p CROSS JOIN itself
		 WHERE CASE
			WHEN p_entity IN ('documents', 'jobs') THEN p.table_name = 'customers' OR NOT itself.taken
			WHEN p_entity IN ('installations', 'site_state_duties') THEN p.table_name = 'sites'
			WHEN p_entity = 'defects' THEN p.table_name IN ('installations', 'jobs')
			WHEN p_entity = 'attachments' THEN p.table_name IN ('customers', 'jobs')
				OR NOT itself.taken AND NOT EXISTS (SELECT 1 FROM elsewhere)
			ELSE true
		 END
		UNION
		SELECT 'sites', j.site_id, false
		  FROM pointed p
		  JOIN public.jobs j ON j.tenant_id = p_tenant AND j.id = p.record_id
		 WHERE p.table_name = 'jobs' AND j.site_id IS NOT NULL
		   AND p_entity IN ('defects', 'form_records', 'tasks')
		UNION
		-- The way in goes with the customer already, who saw it with the site.
		SELECT 'sites', w.site_id, false
		  FROM pointed p
		  JOIN public.site_accesses w ON w.tenant_id = p_tenant AND w.id = p.record_id
		 WHERE p.table_name = 'site_accesses' AND p_entity = 'site_access_reveals'
	)
	SELECT public.record_erased(p_tenant, p_entity, p_record, true)
	    OR public.record_erased(p_tenant, p_entity, p_record, false)
	    OR EXISTS (
		SELECT 1 FROM named n
		 WHERE public.record_erased(p_tenant, n.table_name, n.record_id, false)
		    OR n.table_name <> 'sites'
		       AND p_entity NOT IN ('cash_notes', 'job_assignments', 'stock_movements', 'time_entries',
		                            'defects', 'form_records', 'site_access_reveals')
		       AND public.record_erased(p_tenant, n.table_name, n.record_id, true)
		    OR n.table_name = 'sites' AND n.of_its_own AND p_entity IN ('contacts', 'site_accesses', 'tasks')
		       AND EXISTS (
				SELECT 1 FROM public.sites s
				 WHERE s.tenant_id = p_tenant AND s.id = n.record_id
				   AND public.record_erased(p_tenant, 'customers', s.customer_id, true))
	) OR p_entity NOT IN ('cash_notes', 'job_assignments', 'stock_movements', 'time_entries') AND EXISTS (
		SELECT 1
		  FROM (SELECT table_name, record_id FROM named
		        UNION
		        -- Times of the staff go by the year of each change.
		        SELECT p_entity, p_record WHERE p_entity <> 'on_call_shifts') AS n
		  JOIN public.sync_conflicts c
		    ON c.tenant_id = p_tenant AND c.entity = n.table_name AND c.record_id = n.record_id
		 WHERE c.wanted = '{}'::jsonb AND c.seen = '{}'::jsonb AND c.found = '{}'::jsonb AND c.fields = '{}'
		   AND NOT EXISTS (
				SELECT 1 FROM public.audit_entries e
				 WHERE e.tenant_id = p_tenant AND e.table_name = n.table_name AND e.record_id = n.record_id)
		   AND NOT (p_entity IN ('defects', 'form_records') AND (
				(SELECT itself.taken FROM itself)
				OR EXISTS (
					SELECT 1 FROM pointed p
					  JOIN public.audit_entries e
					    ON e.tenant_id = p_tenant AND e.table_name = p.table_name AND e.record_id = p.record_id
					 WHERE p.table_name IN ('installations', 'appliances'))))
	)
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "record_erased"(uuid, text, uuid, boolean) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "record_erased"(uuid, text, uuid, boolean) TO "opengewerk_app";--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "conflict_of_an_erasure"(uuid, text, uuid, jsonb) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "conflict_of_an_erasure"(uuid, text, uuid, jsonb) TO "opengewerk_app";--> statement-breakpoint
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
-- Empties those of the conflicts that are about one of some records or name it,
-- and after them those about a record whose conflict went. An emptied one is
-- not met again, so this comes to an end. It runs as whoever calls it, and
-- meets the conflicts of its own tenant.
CREATE FUNCTION "empty_conflicts_after"(p_tenant uuid, p_gone text[]) RETURNS void
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	gone text[] := p_gone;
BEGIN
	WHILE cardinality(gone) > 0 LOOP
		WITH emptied AS (
			UPDATE public.sync_conflicts c
			   SET fields = '{}', wanted = '{}'::jsonb, seen = '{}'::jsonb, found = '{}'::jsonb, updated_at = now()
			 WHERE c.tenant_id = p_tenant AND c.wanted <> '{}'::jsonb
			   AND (c.record_id::text = ANY (gone)
			        OR EXISTS (SELECT 1 FROM jsonb_each_text(c.wanted) AS v
			                    WHERE v.key LIKE '%Id' AND lower(v.value) = ANY (gone)))
			   AND public.conflict_of_an_erasure(c.tenant_id, c.entity, c.record_id, c.wanted)
			RETURNING c.record_id::text AS id)
		SELECT coalesce(array_agg(DISTINCT e.id), '{}') INTO gone FROM emptied e;
	END LOOP;
END;
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "empty_conflicts_after"(uuid, text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "empty_conflicts_after"(uuid, text[]) TO "opengewerk_app";--> statement-breakpoint
CREATE FUNCTION "conflicts_follow_an_emptied_one"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- Only the tables that can name the record are looked through: a device
	-- that was away long may send many changes to what is gone.
	IF EXISTS (
		SELECT 1 FROM public.sync_conflicts c
		 WHERE c.tenant_id = new.tenant_id AND c.entity = new.entity AND c.record_id = new.record_id
		   AND c.wanted <> '{}'::jsonb
	) OR EXISTS (
		SELECT 1 FROM public.sync_conflicts c
		 WHERE c.tenant_id = new.tenant_id
		   AND c.entity = ANY (ARRAY(
				SELECT t.relname::text FROM pg_constraint k JOIN pg_class t ON t.oid = k.conrelid
				 WHERE k.contype = 'f' AND k.confrelid = to_regclass(format('public.%I', new.entity))))
		   AND EXISTS (SELECT 1 FROM jsonb_each_text(c.wanted) AS v
		                WHERE v.key LIKE '%Id' AND lower(v.value) = new.record_id::text)
	) THEN
		PERFORM public.empty_conflicts_after(new.tenant_id, ARRAY[new.record_id::text]);
	END IF;

	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "conflicts_follow_an_emptied_one" AFTER INSERT ON "sync_conflicts"
	FOR EACH ROW
	WHEN (new.fields = '{}' AND new.wanted = '{}'::jsonb AND new.seen = '{}'::jsonb AND new.found = '{}'::jsonb)
	EXECUTE FUNCTION "conflicts_follow_an_emptied_one"();--> statement-breakpoint
-- Those of the deletions before, round by round: a photo first, its version
-- after it. An installation migrates as the owner of the tables, under FORCE,
-- where the update would meet no row; everything it asks it may read.
ALTER TABLE "sync_conflicts" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Before 0222 a deletion emptied only conflicts about records of the log.
UPDATE public.sync_conflicts c
   SET wanted = jsonb_build_object('deletedAt',
         to_char(c.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 WHERE c.wanted = '{}'::jsonb AND c.seen = '{}'::jsonb AND c.found = '{}'::jsonb AND c.fields = '{}'
   AND NOT EXISTS (
		SELECT 1 FROM public.audit_entries e
		 WHERE e.tenant_id = c.tenant_id AND e.table_name = c.entity AND e.record_id = c.record_id);--> statement-breakpoint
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
