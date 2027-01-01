-- The versions of a file in the records of a tenant: what keeps one as it was
-- written. The two tables come from the schema of an application that keeps
-- such files (`attachmentsSchema`), and the triggers that call these functions
-- from the description of the table of versions; in here are the functions.
--
-- A new version is a new row, and an old one stays readable. The grant of the
-- application role stops at INSERT and DELETE, and the second function refuses
-- every change to everybody, the owner of the table included, like a
-- signature, and every deletion but one: a document that goes for good on the
-- way an application opens for it (opengewerk/opengewerk#658), at the end of a
-- retention. Then the file of a version goes as well, the row of the tenant in
-- `files`, once nothing else names it: taken by the trigger of the version,
-- since the application role may not delete in `files` at all.
--
-- Everything that reads a table of the records is plpgsql: these functions
-- stand in every database the blocks build, also in one without such tables.

-- Who stored the version, from the request and from nothing else: who and
-- when is what the metadata of a file has to say.
CREATE FUNCTION "record_attachment_uploader"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	new.created_by := nullif(current_setting('app.user_id', true), '');

	RETURN new;
END;
$$;--> statement-breakpoint

-- Whether the application lets this document go for good now (#658). The
-- foundation does not know when a document may go; an application that lets
-- one go defines `application_attachment_may_go(uuid)` in a migration of its
-- own and answers there, from what this transaction has done. Without it,
-- nothing goes.
CREATE FUNCTION "attachment_may_go"(p_attachment uuid) RETURNS boolean
	LANGUAGE plpgsql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	allowed boolean;
BEGIN
	IF p_attachment IS NULL OR to_regprocedure('public.application_attachment_may_go(uuid)') IS NULL THEN
		RETURN false;
	END IF;

	EXECUTE 'SELECT public.application_attachment_may_go($1)' INTO allowed USING p_attachment;

	RETURN coalesce(allowed, false);
END;
$$;--> statement-breakpoint

-- Whether this document is going for good in this very statement: what
-- `purge_attachment` is doing, and what the application allows. The locks
-- let a deletion through on it, and the log writes nothing then.
CREATE FUNCTION "attachment_purging"(p_attachment uuid) RETURNS boolean
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
	SELECT p_attachment IS NOT NULL
	   AND coalesce(current_setting('app.purging_attachment', true), '') = p_attachment::text
	   AND public.attachment_may_go(p_attachment)
$$;--> statement-breakpoint

-- Refuses every change and every deletion, whoever asks, but the deletion of
-- the versions of a document that goes for good. A version whose hash could be
-- changed afterwards would show somebody a different file than the one a
-- decision was taken on.
CREATE FUNCTION "attachment_version_stays_as_written"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF TG_OP = 'DELETE' AND public.attachment_purging(old.attachment_id) THEN
		RETURN old;
	END IF;

	RAISE EXCEPTION 'Eine Fassung einer Datei wird weder geändert noch gelöscht.'
		USING ERRCODE = 'OG001';
END;
$$;--> statement-breakpoint

-- A file of a tenant goes only with a version of a document that goes for
-- good (#658), taken by `version_takes_its_files` and named by it while it
-- does, or because nothing names it at all (`take_unfiled_files`,
-- opengewerk#1388); whether anything still names it, the keys onto `files`
-- decide, also in areas the person who asks does not see. The application role has
-- no DELETE here, and the owner of the table is held to the same: a setting
-- that names the document is not enough, the file has to be the one the
-- version is taking.
CREATE FUNCTION "file_goes_with_its_document"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF coalesce(current_setting('app.taking_file', true), '') = old.tenant_id::text || '/' || old.sha256 THEN
		RETURN old;
	END IF;

	RAISE EXCEPTION 'Eine Datei geht nur mit dem Dokument, das sie als Letztes nennt.'
		USING ERRCODE = 'OG001';
END;
$$;--> statement-breakpoint

-- The lock under which a file of a tenant is named in a value rather than by
-- a key (opengewerk#911): the rows of the tenant's counter of the sync and
-- chain of the log, the ones every logged change locks to the end of its
-- transaction (`record_change`).
-- Taken by whoever is about to name a file in a value, before it reads
-- `files`; a function that takes a file for good takes it as well before it
-- asks whether a value names the file (`file_named_by_a_value`). So the two
-- never cross: one waits for the other to end and then sees what it did. The
-- chain and not a lock of its own, because a transaction that writes holds
-- the chain anyway, and a second lock beside it could be taken the other way
-- round and leave two transactions waiting for each other.
--
-- The counter first and the chain after it, in the order every logged change
-- takes them (opengewerk#914), so that the lock never waits for a transaction
-- that waits for it. SECURITY DEFINER because the application role may touch
-- neither, and only for the tenant of the transaction, so that nobody holds
-- up the writes of another tenant. The rows are created on first use, as the
-- writers do.
CREATE FUNCTION "file_naming_lock"(p_tenant uuid) RETURNS void
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF p_tenant IS NULL OR p_tenant::text IS DISTINCT FROM nullif(current_setting('app.tenant_id', true), '') THEN
		RAISE EXCEPTION 'Gesperrt wird nur für den Mandanten der Transaktion.'
			USING ERRCODE = 'OG001';
	END IF;

	PERFORM public.lock_sync_counter(p_tenant);
	PERFORM public.lock_audit_chain(p_tenant);
END;
$$;--> statement-breakpoint

-- Whether a record still names a file of a tenant by a value rather than by a
-- key (opengewerk#911), asked before a file goes for good: the keys onto
-- `files` refuse the deletion of a file a record names, a value does not. The
-- foundation does not know where an application keeps a file in a value; an
-- application that does defines `application_file_named_by_a_value(uuid, text)`
-- in a migration of its own and answers there. Without it, no value names a
-- file. The counter and the chain of the tenant are locked first, in the
-- order `file_naming_lock` and every logged change take them, so that the
-- answer includes a name written by a transaction that held them. A deletion
-- holds both already with its own protocol, so the question adds no lock.
CREATE FUNCTION "file_named_by_a_value"(p_tenant uuid, p_hash text) RETURNS boolean
	LANGUAGE plpgsql
	VOLATILE
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	named boolean;
BEGIN
	PERFORM public.lock_sync_counter(p_tenant);
	PERFORM public.lock_audit_chain(p_tenant);

	IF to_regprocedure('public.application_file_named_by_a_value(uuid,text)') IS NULL THEN
		RETURN false;
	END IF;

	EXECUTE 'SELECT public.application_file_named_by_a_value($1, $2)' INTO named USING p_tenant, p_hash;

	RETURN coalesce(named, false);
END;
$$;--> statement-breakpoint

-- The files of a version that went with its document (#658), after the
-- deletion: its file and its preview, each once no key names it any more and
-- no value either (`file_named_by_a_value`, opengewerk#911).
-- Only a deletion the lock of the version let through gets here, and that is
-- one while its document goes for good; the setting is asked once more, not
-- the application, whose answer is for the person who asks.
--
-- It runs as the owner of the tables, because the application role may not
-- delete in `files`: a file goes with the version that names it and never
-- because somebody names it. The lock of `files` lets exactly this file
-- through, and the log of `files` writes that it went.
CREATE FUNCTION "version_takes_its_files"() RETURNS trigger
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	hash text;
BEGIN
	IF coalesce(current_setting('app.purging_attachment', true), '') <> old.attachment_id::text THEN
		RETURN NULL;
	END IF;

	FOREACH hash IN ARRAY ARRAY[old.sha256, old.preview_sha256] LOOP
		CONTINUE WHEN hash IS NULL;
		CONTINUE WHEN public.file_named_by_a_value(old.tenant_id, hash);

		PERFORM set_config('app.taking_file', old.tenant_id::text || '/' || hash, true);

		BEGIN
			DELETE FROM public.files WHERE tenant_id = old.tenant_id AND sha256 = hash;
		EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
			-- Another record still names the file, and it stays.
			NULL;
		END;
	END LOOP;

	PERFORM set_config('app.taking_file', '', true);

	RETURN NULL;
END;
$$;--> statement-breakpoint
-- Closed to every role but the owner (opengewerk#975). A trigger already on a
-- table fires without the right; hung on a temporary table of its own, a role
-- that may execute it would have it write as the owner of the tables.
REVOKE EXECUTE ON FUNCTION "version_takes_its_files"() FROM PUBLIC;--> statement-breakpoint

-- Lets a document go for good (#658), on the way the application opens for it
-- (`application_attachment_may_go`) and nowhere else: its versions go, and so
-- does the file of each version in `files` once nothing else names it, who
-- stored it with it, by the trigger of the version; the document stays as a
-- row marked as deleted under the title the application gives, so that a
-- device that was offline learns that it is gone. Run as whoever asks, in
-- their transaction: what the policies show is what goes. Says how many files
-- went.
CREATE FUNCTION "purge_attachment"(p_attachment uuid, p_title text) RETURNS integer
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	tenant uuid;
	named text[];
	before text := current_setting('app.purging_attachment', true);
	left_over integer;
BEGIN
	IF NOT public.attachment_may_go(p_attachment) THEN
		RAISE EXCEPTION 'Ein Dokument wird nur auf dem Weg endgültig gelöscht, den die Anwendung dafür öffnet.'
			USING ERRCODE = 'OG001';
	END IF;

	EXECUTE 'SELECT tenant_id FROM public.attachments WHERE id = $1' INTO tenant USING p_attachment;

	IF tenant IS NULL THEN
		RETURN 0;
	END IF;

	PERFORM set_config('app.purging_attachment', p_attachment::text, true);

	EXECUTE 'SELECT coalesce(array_agg(DISTINCT named.hash), ''{}'')
	           FROM (SELECT sha256 AS hash FROM public.attachment_versions WHERE attachment_id = $1
	                 UNION
	                 SELECT preview_sha256 FROM public.attachment_versions
	                  WHERE attachment_id = $1 AND preview_sha256 IS NOT NULL) AS named'
	   INTO named USING p_attachment;

	EXECUTE 'DELETE FROM public.attachment_versions WHERE attachment_id = $1' USING p_attachment;
	EXECUTE 'UPDATE public.attachments SET title = $2, deleted_at = coalesce(deleted_at, now()) WHERE id = $1'
	  USING p_attachment, p_title;

	SELECT count(*) INTO left_over FROM public.files WHERE tenant_id = tenant AND sha256 = ANY (named);

	PERFORM set_config('app.purging_attachment', coalesce(before, ''), true);

	RETURN cardinality(named) - left_over;
END;
$$;--> statement-breakpoint
-- The files of the tenant stored before a time that no key names
-- (opengewerk#1388), by hash and in its order, those after the one given: what
-- the run that takes them looks through, part by part. Which columns name a file the keys onto `files` say
-- themselves, so a table that comes later is asked without a word here. A key
-- that goes with its file, who stored it, holds none.
--
-- It runs as whoever asks and only finds: a row the policies hide is missed,
-- and its file is found here though something names it. Taking it is refused
-- by the key then.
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

-- Takes the given files of the tenant out of `files`, those of them that were
-- stored and never filed, or that nothing names any more (opengewerk#1388):
-- nobody has stored one for thirty days, no value names it and no key. Says
-- how many went. The bytes the sweep of the store takes after that.
--
-- Thirty days, because a device stores a file first and names it later: after
-- holidays without a network. When it
-- was stored last counts, whoever did it. Somebody who stores the same bytes
-- again has them for as long as the first. A file nobody was written down for,
-- one sent from outside, counts from its row.
--
-- A conflict of the sync that is open names the photo a device wanted to file,
-- in what it wanted to write, also inside a text of JSON, which the sync
-- carries as text. Once somebody else is at the device, the server
-- alone has the bytes, and deciding the conflict files them. So they stay until
-- it is decided (opengewerk#1520). This run alone asks for that: a file that
-- goes with its record goes, also where a conflict about it is open.
--
-- It decides everything itself, whatever it is given, under the lock a file is
-- stored and named under (`file_naming_lock`): so nobody names one while it
-- goes, and one that was just stored again stays. SECURITY DEFINER because the
-- application role may not delete in `files`, and only for the tenant of the
-- transaction, which the lock asks. The log of `files` writes what went.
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
		   AND NOT EXISTS (
				SELECT 1 FROM public.sync_conflicts c
				 WHERE c.tenant_id = f.tenant_id AND c.resolved_at IS NULL
				   AND c.created_at >= now() - interval '180 days'
				   AND position(f.sha256 IN c.wanted::text) > 0)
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
REVOKE EXECUTE ON FUNCTION "file_named_by_a_value"(uuid, text) FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "file_naming_lock"(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "file_naming_lock"(uuid) TO "opengewerk_app";--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "unfiled_files"(timestamp with time zone, text, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "unfiled_files"(timestamp with time zone, text, integer) TO "opengewerk_app";--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "take_unfiled_files"(uuid, text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "take_unfiled_files"(uuid, text[]) TO "opengewerk_app";
