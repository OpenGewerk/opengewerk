-- Takes back 0210 (#1443): the material of a deleted supplier goes row by row
-- again, each in the log. What the log counted for suppliers deleted meanwhile
-- stays there, in their entries; the columns go.
CREATE OR REPLACE FUNCTION "material_follows_deletion"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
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
	ELSIF tg_table_name = 'suppliers' THEN
		DELETE FROM public.supplier_articles
		 WHERE tenant_id = new.tenant_id AND supplier_id = new.id;
		UPDATE public.contacts SET deleted_at = new.deleted_at
		 WHERE tenant_id = new.tenant_id AND supplier_id = new.id AND deleted_at IS NULL;
	END IF;

	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "main_supplier_follows"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF old.main THEN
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
DROP TRIGGER "main_supplier_stands" ON "supplier_articles";--> statement-breakpoint
DROP FUNCTION "main_supplier_stands"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "supplier_articles";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "supplier_articles"
	FOR EACH ROW WHEN (NOT public.article_import_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "purchase_prices";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "purchase_prices"
	FOR EACH ROW WHEN (NOT public.article_import_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "list_prices";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "list_prices"
	FOR EACH ROW WHEN (NOT public.article_import_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "supplier_article_metals";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "supplier_article_metals"
	FOR EACH ROW WHEN (NOT public.article_import_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
DROP TRIGGER "audit_changes" ON "supplier_article_metal_scales";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "supplier_article_metal_scales"
	FOR EACH ROW WHEN (NOT public.article_import_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "article_search_of_supplier_articles"() RETURNS trigger
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF TG_OP = 'UPDATE' THEN
		DELETE FROM public.article_search s
		 USING new_rows n
		 WHERE s.id = n.id AND coalesce(n.supplier_number, '') = '';
	END IF;

	INSERT INTO public.article_search (id, tenant_id, article_id, supplier_article_id, text)
	SELECT n.id, n.tenant_id, n.article_id, n.id, lower(n.supplier_number)
	  FROM new_rows n
	 WHERE coalesce(n.supplier_number, '') <> ''
	ON CONFLICT (id) DO UPDATE SET article_id = excluded.article_id, text = excluded.text
	 WHERE (article_search.article_id, article_search.text) IS DISTINCT FROM (excluded.article_id, excluded.text);

	RETURN NULL;
END;
$$;--> statement-breakpoint
DROP TRIGGER "begins_supplier_deletion" ON "suppliers";--> statement-breakpoint
DROP TRIGGER "imported_material_goes" ON "suppliers";--> statement-breakpoint
DROP TRIGGER "supplier_deletion_ends" ON "suppliers";--> statement-breakpoint
DROP FUNCTION "supplier_deletion_begins"();--> statement-breakpoint
DROP FUNCTION "imported_material_goes"();--> statement-breakpoint
DROP FUNCTION "supplier_deletion_ends"();--> statement-breakpoint
DROP TRIGGER "supplier_material_counted" ON "suppliers";--> statement-breakpoint
DROP FUNCTION "supplier_material_counted"();--> statement-breakpoint
DROP FUNCTION "supplier_deletion_writing"();--> statement-breakpoint
DROP TABLE "supplier_deletions";--> statement-breakpoint
ALTER TABLE "suppliers" DROP COLUMN "passed_on_articles";--> statement-breakpoint
ALTER TABLE "suppliers" DROP COLUMN "removed_prices";--> statement-breakpoint
ALTER TABLE "suppliers" DROP COLUMN "removed_articles";
