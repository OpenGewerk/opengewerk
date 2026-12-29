-- Deleting a supplier (#1443). Its articles, their prices and metals go with
-- it, and after an import from DATANORM that is a whole catalogue: 20,000
-- articles took 72 seconds, 64 of them for the 80,000 changes the log took one
-- by one, and the log of the business was held for all that time.
--
-- What an import wrote is now logged as the import itself is (0062, decided by
-- Moritz on 28.12.2026): as one entry, the one of the deletion, which says how
-- many articles and prices went. The stored files show each of their values. A
-- row the log knows by itself, since somebody entered or changed it by hand,
-- is still logged by itself.
--
-- The rows of the import go before the deletion takes the counter of the sync
-- and the chain of the log, which every other change of the business waits
-- for: `imported_material_goes` comes before `stamp_sync_columns` by its name.
-- Under those locks only the rest is left, what is logged by itself or came
-- meanwhile.
ALTER TABLE "suppliers" ADD COLUMN "removed_articles" integer;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "removed_prices" integer;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "passed_on_articles" integer;--> statement-breakpoint
CREATE TABLE "supplier_deletions" (
	"tenant_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"began_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_deletions_pk" PRIMARY KEY("tenant_id","supplier_id")
);
--> statement-breakpoint
ALTER TABLE "supplier_deletions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "supplier_deletions" ADD CONSTRAINT "supplier_deletions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "written_by_trigger" ON "supplier_deletions" AS PERMISSIVE FOR ALL TO public USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "supplier_deletions" AS RESTRICTIVE FOR ALL TO "opengewerk_app" USING ("supplier_deletions"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (false);--> statement-breakpoint
ALTER TABLE "supplier_deletions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT ON "supplier_deletions" TO "opengewerk_app";--> statement-breakpoint

-- The two triggers that write the table, as its owner: the first and the last
-- of the statement that deletes a supplier.
CREATE FUNCTION "supplier_deletion_begins"() RETURNS trigger
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	INSERT INTO public.supplier_deletions (tenant_id, supplier_id) VALUES (old.tenant_id, old.id);
	RETURN new;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "supplier_deletion_begins"() FROM PUBLIC;--> statement-breakpoint
CREATE FUNCTION "supplier_deletion_ends"() RETURNS trigger
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	DELETE FROM public.supplier_deletions WHERE tenant_id = old.tenant_id AND supplier_id = old.id;
	RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "supplier_deletion_ends"() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "begins_supplier_deletion" BEFORE UPDATE OF "deleted_at" ON "suppliers"
	FOR EACH ROW WHEN (old.deleted_at IS NULL AND new.deleted_at IS NOT NULL) EXECUTE FUNCTION "supplier_deletion_begins"();--> statement-breakpoint
CREATE TRIGGER "supplier_deletion_ends" AFTER UPDATE OF "deleted_at" ON "suppliers"
	FOR EACH ROW WHEN (old.deleted_at IS NULL AND new.deleted_at IS NOT NULL) EXECUTE FUNCTION "supplier_deletion_ends"();--> statement-breakpoint

-- Whether a row goes, or becomes the main link, with a deleted supplier: the
-- triggers below say so in `app.supplier_deletion`, and it only counts inside
-- a trigger and while the deletion of that supplier is under way
-- (`supplier_deletions`), which the log gets by the end of the same statement.
-- A route that only set the name would still have everything logged, also what
-- a key or a trigger takes along; as with an import (0062), nothing passes the
-- log without an entry that says so.
CREATE FUNCTION "supplier_deletion_writing"() RETURNS boolean
	LANGUAGE plpgsql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	named text := nullif(current_setting('app.supplier_deletion', true), '');
BEGIN
	IF named IS NULL OR pg_trigger_depth() = 0 THEN
		RETURN false;
	END IF;

	RETURN EXISTS (
		SELECT 1 FROM public.supplier_deletions
		 WHERE tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
		   AND supplier_id = named::uuid AND began_at = now()
	);
END;
$$;--> statement-breakpoint

DROP TRIGGER "audit_changes" ON "supplier_articles";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "supplier_articles"
	FOR EACH ROW WHEN (NOT public.article_import_writing() AND NOT public.supplier_deletion_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "purchase_prices";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "purchase_prices"
	FOR EACH ROW WHEN (NOT public.article_import_writing() AND NOT public.supplier_deletion_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "list_prices";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "list_prices"
	FOR EACH ROW WHEN (NOT public.article_import_writing() AND NOT public.supplier_deletion_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "supplier_article_metals";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "supplier_article_metals"
	FOR EACH ROW WHEN (NOT public.article_import_writing() AND NOT public.supplier_deletion_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "supplier_article_metal_scales";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "supplier_article_metal_scales"
	FOR EACH ROW WHEN (NOT public.article_import_writing() AND NOT public.supplier_deletion_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint

-- What an import wrote goes past the log, before the deletion waits for or
-- holds anything another change of the business needs. The links are locked
-- first, which whoever changes one or what hangs on it does as well: they are
-- waited for, and what the log then knows by itself stays for
-- `material_follows_deletion`, with the link it hangs on.
CREATE FUNCTION "imported_material_goes"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	-- What hangs on a link, before the link itself.
	parts text[] := ARRAY['supplier_article_metal_scales', 'supplier_article_metals', 'purchase_prices', 'list_prices'];
	part text;
	links uuid[];
	held integer := -1;
	gone bigint;
	lost uuid[];
	heirs uuid[];
BEGIN
	new.removed_prices := 0;

	-- With the other links of the same articles, of which one may become the
	-- main one, and in the order of the routes (`holdLinksOf`): two suppliers
	-- of an article deleted at once wait here, with nothing the other needs.
	-- Until no more come: an import that was waited for brought its own.
	LOOP
		SELECT coalesce(array_agg(l.id) FILTER (WHERE l.supplier_id = old.id), '{}') INTO links
		  FROM (SELECT id, supplier_id FROM public.supplier_articles
		         WHERE tenant_id = old.tenant_id AND article_id IN (
		               SELECT article_id FROM public.supplier_articles
		                WHERE tenant_id = old.tenant_id AND supplier_id = old.id)
		         ORDER BY id FOR UPDATE) l;
		EXIT WHEN cardinality(links) = held;
		held := cardinality(links);
	END LOOP;

	PERFORM set_config('app.supplier_deletion', old.id::text, true);

	FOREACH part IN ARRAY parts LOOP
		EXECUTE format(
			'DELETE FROM public.%I p
			  WHERE p.tenant_id = $1 AND p.supplier_article_id = ANY ($2)
			    AND NOT EXISTS (SELECT 1 FROM public.audit_entries a
			                     WHERE a.tenant_id = $1 AND a.table_name = %L AND a.record_id = p.id)',
			part, part) USING old.tenant_id, links;
		GET DIAGNOSTICS gone = ROW_COUNT;

		IF part IN ('purchase_prices', 'list_prices') THEN
			new.removed_prices := new.removed_prices + gone;
		END IF;
	END LOOP;

	WITH removed AS (
		DELETE FROM public.supplier_articles l
		 WHERE l.tenant_id = old.tenant_id AND l.id = ANY (links)
		   AND NOT EXISTS (SELECT 1 FROM public.audit_entries a
		                    WHERE a.tenant_id = old.tenant_id AND a.table_name = 'supplier_articles' AND a.record_id = l.id)
		   AND NOT EXISTS (SELECT 1 FROM public.supplier_article_metal_scales p WHERE p.tenant_id = old.tenant_id AND p.supplier_article_id = l.id)
		   AND NOT EXISTS (SELECT 1 FROM public.supplier_article_metals p WHERE p.tenant_id = old.tenant_id AND p.supplier_article_id = l.id)
		   AND NOT EXISTS (SELECT 1 FROM public.purchase_prices p WHERE p.tenant_id = old.tenant_id AND p.supplier_article_id = l.id)
		   AND NOT EXISTS (SELECT 1 FROM public.list_prices p WHERE p.tenant_id = old.tenant_id AND p.supplier_article_id = l.id)
		RETURNING l.article_id, l.main
	)
	SELECT count(*), coalesce(array_agg(article_id) FILTER (WHERE main), '{}')
	  INTO new.removed_articles, lost FROM removed;

	-- The next main supplier of their articles in one step instead of one by
	-- one, as far as the log does not know that link by itself.
	SELECT coalesce(array_agg(h.id), '{}') INTO heirs
	  FROM (SELECT id FROM public.supplier_articles
	         WHERE id IN (SELECT DISTINCT ON (article_id) id FROM public.supplier_articles
	                       WHERE tenant_id = old.tenant_id AND article_id = ANY (lost)
	                       ORDER BY article_id, created_at, id)
	         ORDER BY id FOR UPDATE) h;

	UPDATE public.supplier_articles l SET main = true, updated_at = now()
	 WHERE l.tenant_id = old.tenant_id AND l.id = ANY (heirs)
	   AND NOT EXISTS (SELECT 1 FROM public.audit_entries a
	                    WHERE a.tenant_id = old.tenant_id AND a.table_name = 'supplier_articles' AND a.record_id = l.id);

	PERFORM set_config('app.supplier_deletion', '', true);
	-- For the two triggers below, which look at these articles again. By the
	-- supplier, since one statement may delete several.
	PERFORM set_config('app.passed_on_' || replace(old.id::text, '-', ''), array_to_string(lost, ','), true);

	RETURN new;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "imported_material_goes" BEFORE UPDATE OF "deleted_at" ON "suppliers"
	FOR EACH ROW WHEN (old.deleted_at IS NULL AND new.deleted_at IS NOT NULL) EXECUTE FUNCTION "imported_material_goes"();--> statement-breakpoint

-- What goes with a supplier, counted at its deletion and written by nobody
-- else: a value a route or a device sends is put back. Its name comes after
-- `stamp_sync_columns`, and triggers run by name: the stamp waits for the
-- counter of the sync, which every logged change of these rows takes as well,
-- so that what somebody was just adding is counted with what is gone already.
CREATE FUNCTION "supplier_material_counted"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	lost uuid[];
	rest bigint;
BEGIN
	IF tg_op = 'INSERT' OR new.deleted_at IS NULL THEN
		new.removed_articles := NULL;
		new.removed_prices := NULL;
		new.passed_on_articles := NULL;
		RETURN new;
	END IF;

	IF old.deleted_at IS NOT NULL THEN
		new.removed_articles := old.removed_articles;
		new.removed_prices := old.removed_prices;
		new.passed_on_articles := old.passed_on_articles;
		RETURN new;
	END IF;

	SELECT string_to_array(nullif(current_setting('app.passed_on_' || replace(new.id::text, '-', ''), true), ''), ',')::uuid[]
	       || coalesce(array_agg(l.article_id) FILTER (WHERE l.main), '{}'),
	       new.removed_articles + count(*)
	  INTO lost, new.removed_articles
	  FROM public.supplier_articles l
	 WHERE l.tenant_id = new.tenant_id AND l.supplier_id = new.id;

	SELECT count(DISTINCT o.article_id) INTO new.passed_on_articles
	  FROM public.supplier_articles o
	 WHERE o.tenant_id = new.tenant_id AND o.article_id = ANY (lost) AND o.supplier_id <> new.id;

	SELECT (SELECT count(*) FROM public.purchase_prices p
	          JOIN public.supplier_articles l ON l.tenant_id = p.tenant_id AND l.id = p.supplier_article_id
	         WHERE l.tenant_id = new.tenant_id AND l.supplier_id = new.id)
	     + (SELECT count(*) FROM public.list_prices p
	          JOIN public.supplier_articles l ON l.tenant_id = p.tenant_id AND l.id = p.supplier_article_id
	         WHERE l.tenant_id = new.tenant_id AND l.supplier_id = new.id)
	  INTO rest;
	new.removed_prices := new.removed_prices + rest;

	RETURN new;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "supplier_material_counted" BEFORE INSERT OR UPDATE ON "suppliers"
	FOR EACH ROW EXECUTE FUNCTION "supplier_material_counted"();--> statement-breakpoint

-- When the main link goes, the oldest left of the article takes its place, as
-- in 0099. Where a supplier is deleted, `material_follows_deletion` does it for
-- all of its articles at once.
CREATE OR REPLACE FUNCTION "main_supplier_follows"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF old.main AND NOT public.supplier_deletion_writing() THEN
		UPDATE public.supplier_articles SET main = true, updated_at = now()
		 WHERE id = (
			SELECT id FROM public.supplier_articles
			 WHERE tenant_id = old.tenant_id AND article_id = old.article_id
			 ORDER BY created_at, id
			 LIMIT 1
		 );
	END IF;
	RETURN NULL;
END;
$$;--> statement-breakpoint

-- A link that found a main one when it came is asked again once the log has
-- taken it, which it does for one change after the other (its trigger runs
-- first, by its name): the main one may have gone meanwhile, unseen by both
-- (#1446). An import writes past the log and asks at its end.
CREATE FUNCTION "main_supplier_stands"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM public.supplier_articles
		 WHERE tenant_id = new.tenant_id AND article_id = new.article_id AND main
	) THEN
		UPDATE public.supplier_articles SET main = true, updated_at = now()
		 WHERE id = (
			SELECT id FROM public.supplier_articles
			 WHERE tenant_id = new.tenant_id AND article_id = new.article_id
			 ORDER BY created_at, id
			 LIMIT 1
		 );
	END IF;
	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "main_supplier_stands" AFTER INSERT ON "supplier_articles"
	FOR EACH ROW WHEN (NOT new.main AND NOT public.article_import_writing()) EXECUTE FUNCTION "main_supplier_stands"();--> statement-breakpoint

-- The numbers of the search, as in 0103, but only for a link whose number or
-- article changed: one that becomes the main link has the same number, and a
-- whole catalogue of them was written anew.
CREATE OR REPLACE FUNCTION "article_search_of_supplier_articles"() RETURNS trigger
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		INSERT INTO public.article_search (id, tenant_id, article_id, supplier_article_id, text)
		SELECT n.id, n.tenant_id, n.article_id, n.id, lower(n.supplier_number)
		  FROM new_rows n
		 WHERE coalesce(n.supplier_number, '') <> '';

		RETURN NULL;
	END IF;

	DELETE FROM public.article_search s
	 USING new_rows n
	 WHERE s.id = n.id AND coalesce(n.supplier_number, '') = '';

	INSERT INTO public.article_search (id, tenant_id, article_id, supplier_article_id, text)
	SELECT n.id, n.tenant_id, n.article_id, n.id, lower(n.supplier_number)
	  FROM new_rows n
	  JOIN old_rows o ON o.id = n.id
	 WHERE coalesce(n.supplier_number, '') <> ''
	   AND (n.article_id, n.supplier_number) IS DISTINCT FROM (o.article_id, o.supplier_number)
	ON CONFLICT (id) DO UPDATE SET article_id = excluded.article_id, text = excluded.text;

	RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION "material_follows_deletion"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	-- What hangs on a link, before the link itself.
	parts text[] := ARRAY['supplier_article_metal_scales', 'supplier_article_metals', 'purchase_prices', 'list_prices'];
	part text;
	lost uuid[];
BEGIN
	IF old.deleted_at IS NOT NULL OR new.deleted_at IS NULL THEN
		RETURN NULL;
	END IF;

	-- Every statement names the business as well, like the triggers of 0030
	-- and 0054: the keys already bind these rows to it, and the condition
	-- still holds should a later migration lift FORCE on one of the tables.
	IF tg_table_name = 'articles' THEN
		UPDATE public.article_prices SET deleted_at = new.deleted_at
		 WHERE tenant_id = new.tenant_id AND article_id = new.id AND deleted_at IS NULL;
		DELETE FROM public.supplier_articles
		 WHERE tenant_id = new.tenant_id AND article_id = new.id;

		RETURN NULL;
	END IF;

	IF tg_table_name <> 'suppliers' THEN
		RETURN NULL;
	END IF;

	-- What `imported_material_goes` left. First what the log does not know by
	-- itself, which came meanwhile: the entry of the deletion counts it.
	PERFORM set_config('app.supplier_deletion', new.id::text, true);

	FOREACH part IN ARRAY parts LOOP
		EXECUTE format(
			'DELETE FROM public.%I p USING public.supplier_articles l
			  WHERE l.tenant_id = $1 AND l.supplier_id = $2
			    AND p.tenant_id = $1 AND p.supplier_article_id = l.id
			    AND NOT EXISTS (SELECT 1 FROM public.audit_entries a
			                     WHERE a.tenant_id = $1 AND a.table_name = %L AND a.record_id = p.id)',
			part, part) USING new.tenant_id, new.id;
	END LOOP;

	-- Then what somebody entered or changed by hand, each logged by itself.
	PERFORM set_config('app.supplier_deletion', '', true);

	FOREACH part IN ARRAY parts LOOP
		EXECUTE format(
			'DELETE FROM public.%I p USING public.supplier_articles l
			  WHERE l.tenant_id = $1 AND l.supplier_id = $2
			    AND p.tenant_id = $1 AND p.supplier_article_id = l.id',
			part) USING new.tenant_id, new.id;
	END LOOP;

	DELETE FROM public.supplier_articles l
	 WHERE l.tenant_id = new.tenant_id AND l.supplier_id = new.id
	   AND EXISTS (SELECT 1 FROM public.audit_entries a
	                WHERE a.tenant_id = new.tenant_id AND a.table_name = 'supplier_articles' AND a.record_id = l.id);

	-- And the other links, on which nothing hangs any more, with the next main
	-- supplier of their articles in one step instead of one by one.
	SELECT string_to_array(nullif(current_setting('app.passed_on_' || replace(new.id::text, '-', ''), true), ''), ',')::uuid[]
	       || coalesce(array_agg(article_id), '{}') INTO lost
	  FROM public.supplier_articles
	 WHERE tenant_id = new.tenant_id AND supplier_id = new.id AND main;

	PERFORM set_config('app.supplier_deletion', new.id::text, true);

	DELETE FROM public.supplier_articles
	 WHERE tenant_id = new.tenant_id AND supplier_id = new.id;

	SELECT coalesce(array_agg(o.article_id), '{}') INTO lost
	  FROM (SELECT article_id FROM public.supplier_articles
	         WHERE tenant_id = new.tenant_id AND article_id = ANY (lost)
	         GROUP BY article_id HAVING NOT bool_or(main)) o;

	WITH next AS (
		SELECT DISTINCT ON (article_id) id FROM public.supplier_articles
		 WHERE tenant_id = new.tenant_id AND article_id = ANY (lost)
		 ORDER BY article_id, created_at, id
	)
	UPDATE public.supplier_articles l SET main = true, updated_at = now()
	  FROM next
	 WHERE l.id = next.id
	   AND NOT EXISTS (SELECT 1 FROM public.audit_entries a
	                    WHERE a.tenant_id = new.tenant_id AND a.table_name = 'supplier_articles' AND a.record_id = l.id);

	PERFORM set_config('app.supplier_deletion', '', true);

	WITH next AS (
		SELECT DISTINCT ON (article_id) id FROM public.supplier_articles
		 WHERE tenant_id = new.tenant_id AND article_id = ANY (lost)
		 ORDER BY article_id, created_at, id
	)
	UPDATE public.supplier_articles l SET main = true, updated_at = now()
	  FROM next
	 WHERE l.id = next.id AND NOT l.main;

	PERFORM set_config('app.passed_on_' || replace(new.id::text, '-', ''), '', true);

	UPDATE public.contacts SET deleted_at = new.deleted_at
	 WHERE tenant_id = new.tenant_id AND supplier_id = new.id AND deleted_at IS NULL;

	RETURN NULL;
END;
$$;
