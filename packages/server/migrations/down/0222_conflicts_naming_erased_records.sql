-- Takes back 0222 (GHSA-9fqg-2836-72wm): a conflict that comes after a deletion
-- is asked for the key of its record alone, as 0173 left it. What the update
-- emptied stays empty.
--
-- Run as the superuser, like every rollback.
CREATE OR REPLACE FUNCTION "conflict_of_erased_record_kept_empty"() RETURNS trigger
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
DROP TRIGGER IF EXISTS "conflicts_follow_an_emptied_one" ON "sync_conflicts";--> statement-breakpoint
DROP FUNCTION IF EXISTS "conflicts_follow_an_emptied_one"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "empty_conflicts_after"(uuid, text[]);--> statement-breakpoint
DROP FUNCTION IF EXISTS "conflict_of_an_erasure"(uuid, text, uuid, jsonb);--> statement-breakpoint
DROP FUNCTION IF EXISTS "record_erased"(uuid, text, uuid, boolean);--> statement-breakpoint
DROP POLICY IF EXISTS "readable_by_the_owner" ON "appliances";--> statement-breakpoint
DROP POLICY IF EXISTS "readable_by_the_owner" ON "defects";--> statement-breakpoint
DROP POLICY IF EXISTS "readable_by_the_owner" ON "installations";--> statement-breakpoint
DROP POLICY IF EXISTS "readable_by_the_owner" ON "jobs";--> statement-breakpoint
DROP POLICY IF EXISTS "readable_by_the_owner" ON "site_accesses";--> statement-breakpoint
DROP POLICY IF EXISTS "readable_by_the_owner" ON "sites";--> statement-breakpoint
DROP INDEX IF EXISTS "sync_conflicts_record_idx";
