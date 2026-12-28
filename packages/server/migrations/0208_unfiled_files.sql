-- A file that was stored and never filed, or that nothing names any more, goes
-- thirty days after somebody stored it last (opengewerk#1388). The functions
-- are the foundation's (block `attachments.sql`).
--
-- - `unfiled_files` finds what no key names, as the application and part by
--   part; which columns name a file it reads from the keys onto `files`.
-- - `take_unfiled_files` decides, as the owner of the tables and under the
--   lock a file is stored and named under: when it was stored last, whether a
--   value names it (`file_named_by_a_value`), and the keys at the end. The
--   application still has no DELETE on `files`.
-- - `file_uploads.updated_at` is when a person stored the bytes last. The
--   application moves it on, that column and no other, to the time of the
--   transaction and to no other (`timed_by_the_database`), and the owner of
--   the tables reads the table to ask for the latest, whoever it was.
--
-- The version before this wrote that time once and left it when a person
-- stored the same bytes again. So nobody can say how old an upload really is,
-- and for every one that is there the thirty days begin here. What nobody was
-- written down for, a document the server printed, goes with the first run
-- where nothing names it.
ALTER TABLE "file_uploads" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "file_uploads" SET "updated_at" = now();--> statement-breakpoint
ALTER TABLE "file_uploads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "readable_by_the_owner" ON "file_uploads" AS PERMISSIVE FOR SELECT TO current_user USING (true);--> statement-breakpoint
CREATE POLICY "timed_by_the_database" ON "file_uploads" AS RESTRICTIVE FOR ALL TO "opengewerk_app" USING (true) WITH CHECK ("file_uploads"."updated_at" = now());--> statement-breakpoint
GRANT UPDATE ("updated_at") ON "file_uploads" TO "opengewerk_app";--> statement-breakpoint
CREATE FUNCTION "unfiled_files"(p_stored_before timestamp with time zone, p_after text, p_most integer) RETURNS SETOF text
	LANGUAGE plpgsql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	unnamed text;
BEGIN
	SELECT string_agg(
	         format(' AND NOT EXISTS (SELECT 1 FROM %I.%I AS n WHERE %s)', keys.schema_name, keys.table_name, keys.pairs),
	         '' ORDER BY keys.name)
	  INTO unnamed
	  FROM (
		SELECT k.conname AS name, s.nspname AS schema_name, t.relname AS table_name,
		       (SELECT string_agg(format('n.%I = f.%I', own.attname, file.attname), ' AND ' ORDER BY pair.place)
		          FROM unnest(k.conkey, k.confkey) WITH ORDINALITY AS pair(own, file, place)
		          JOIN pg_attribute own ON own.attrelid = k.conrelid AND own.attnum = pair.own
		          JOIN pg_attribute file ON file.attrelid = k.confrelid AND file.attnum = pair.file) AS pairs
		  FROM pg_constraint k
		  JOIN pg_class t ON t.oid = k.conrelid
		  JOIN pg_namespace s ON s.oid = t.relnamespace
		 WHERE k.contype = 'f' AND k.confrelid = 'public.files'::regclass AND k.confdeltype <> 'c'
	  ) AS keys;

	RETURN QUERY EXECUTE
		'SELECT f.sha256 FROM public.files AS f WHERE f.created_at < $1 AND f.sha256 > $2'
		|| coalesce(unnamed, '') || ' ORDER BY f.sha256 LIMIT $3'
		USING p_stored_before, p_after, p_most;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "take_unfiled_files"(p_tenant uuid, p_hashes text[]) RETURNS integer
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
REVOKE EXECUTE ON FUNCTION "unfiled_files"(timestamp with time zone, text, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "unfiled_files"(timestamp with time zone, text, integer) TO "opengewerk_app";--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "take_unfiled_files"(uuid, text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "take_unfiled_files"(uuid, text[]) TO "opengewerk_app";
