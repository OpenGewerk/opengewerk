-- The surcharge tables of DATANORM (#798), decided on 21.12.2026: a Z record
-- of form 3 with kind 3 gives, for a metal price from one bound to below the
-- next, an amount in cents for the article's price unit. Until now the import
-- counted them and took nothing over.
--
-- **`supplier_article_metal_scales`**: one line of such a table for a link
-- and a metal, with the mass its bounds are prices for (1 or 100 kg) and the
-- price unit its amounts are for. Written by an import only, which replaces
-- the lines of a link and metal as a whole, so its change log keeps quiet
-- while an import writes, as for the metals beside it (0101). Base and weight
-- of the same metal in `supplier_article_metals` go before it.
--
-- Everything down to the policy comes from the schema; FORCE, the grants and
-- the change log are written by hand.
--
-- **Fits the version before it**: that one reads none of it, and a position
-- keeps its surcharge in its unit price, so nothing written before changes.
CREATE TABLE "supplier_article_metal_scales" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"supplier_article_id" uuid NOT NULL,
	"metal" "metal" NOT NULL,
	"kilograms" smallint NOT NULL,
	"per" smallint NOT NULL,
	"from_euros" integer NOT NULL,
	"to_euros" integer NOT NULL,
	"cents" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_article_metal_scales_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "supplier_article_metal_scales_once" UNIQUE("tenant_id","supplier_article_id","metal","from_euros"),
	CONSTRAINT "supplier_article_metal_scales_in_range" CHECK ("supplier_article_metal_scales"."kilograms" in (1, 100) and "supplier_article_metal_scales"."per" in (1, 10, 100, 1000) and "supplier_article_metal_scales"."from_euros" >= 0 and "supplier_article_metal_scales"."from_euros" < "supplier_article_metal_scales"."to_euros" and "supplier_article_metal_scales"."to_euros" <= 999999 and "supplier_article_metal_scales"."cents" between 0 and 9999999)
);
--> statement-breakpoint
ALTER TABLE "supplier_article_metal_scales" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "supplier_article_metal_scales" ADD CONSTRAINT "supplier_article_metal_scales_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_article_metal_scales" ADD CONSTRAINT "supplier_article_metal_scales_link_in_tenant" FOREIGN KEY ("tenant_id","supplier_article_id") REFERENCES "public"."supplier_articles"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "supplier_article_metal_scales" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("supplier_article_metal_scales"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("supplier_article_metal_scales"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "supplier_article_metal_scales" TO "opengewerk_app";--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "supplier_article_metal_scales"
	FOR EACH ROW WHEN (NOT public.article_import_writing()) EXECUTE FUNCTION "record_change"();--> statement-breakpoint
ALTER TABLE "supplier_article_metal_scales" FORCE ROW LEVEL SECURITY;