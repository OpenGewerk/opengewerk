-- The photo an open conflict of the sync names stays (opengewerk#1520). Since
-- 0208 a file nobody filed goes thirty days after somebody stored it last, and
-- a conflict names one only in what the device wanted to write, which nobody
-- asked. Once somebody else is at the device, the server alone has the bytes,
-- and deciding the conflict files them.
--
-- Half a year at most, by the clock of the server. Only the same person at the
-- same device sees a conflict, and where the phone is lost or the person left,
-- nobody ever decides it: the photo would stay for good.
--
-- `take_unfiled_files` asks for it, as the owner of the tables, who reads the
-- conflicts for that (`readable_by_the_owner`). The function is the
-- foundation's (block `attachments.sql`). A file that goes with its record
-- goes as before, also where a conflict about it is open: that question is
-- another one (`file_named_by_a_value`).
--
-- **Fits the version before it**, which calls the function the same way.
CREATE POLICY "readable_by_the_owner" ON "sync_conflicts" AS PERMISSIVE FOR SELECT TO current_user USING (true);--> statement-breakpoint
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
		   AND NOT EXISTS (
				SELECT 1 FROM public.sync_conflicts c
				 WHERE c.tenant_id = f.tenant_id AND c.resolved_at IS NULL
				   AND c.created_at >= now() - interval '180 days'
				   AND jsonb_path_exists(c.wanted, '$.** ? (@ == $hash)', jsonb_build_object('hash', f.sha256)))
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
$$;
