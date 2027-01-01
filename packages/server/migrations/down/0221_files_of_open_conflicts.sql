-- Takes back 0221 (opengewerk#1520): the run asks no conflict any more, as 0208
-- left it. What an open conflict names goes again once nobody has stored it for
-- thirty days.
--
-- Run as the superuser, like every rollback.
CREATE OR REPLACE FUNCTION "take_unfiled_files"(p_tenant uuid, p_hashes text[]) RETURNS integer
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	stored_before timestamp with time zone := now() - interval '30 days';
	hash text;
	taken integer := 0;
BEGIN
	PERFORM public.file_naming_lock(p_tenant);

	FOR hash IN
		SELECT f.sha256
		  FROM public.files f
		 WHERE f.tenant_id = p_tenant
		   AND f.sha256 = ANY (p_hashes)
		   AND f.created_at < stored_before
		   AND NOT EXISTS (
				SELECT 1 FROM public.file_uploads u
				 WHERE u.tenant_id = f.tenant_id AND u.sha256 = f.sha256 AND u.updated_at >= stored_before)
		 ORDER BY f.sha256
	LOOP
		CONTINUE WHEN public.file_named_by_a_value(p_tenant, hash);

		PERFORM set_config('app.taking_file', p_tenant::text || '/' || hash, true);

		BEGIN
			DELETE FROM public.files WHERE tenant_id = p_tenant AND sha256 = hash;
			taken := taken + 1;
		EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
			-- A record names the file, and it stays.
			NULL;
		END;
	END LOOP;

	PERFORM set_config('app.taking_file', '', true);

	RETURN taken;
END;
$$;--> statement-breakpoint
DROP POLICY IF EXISTS "readable_by_the_owner" ON "sync_conflicts";
