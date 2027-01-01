-- Takes back 0107. Both values go from their enum, with the rows that carry
-- them.
ALTER TABLE "supplier_article_metals" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "supplier_metal_prices" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
DELETE FROM "supplier_article_metals" WHERE "metal" IN ('silver', 'brass');--> statement-breakpoint
DELETE FROM "supplier_metal_prices" WHERE "metal" IN ('silver', 'brass');--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "supplier_metal_prices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "supplier_article_metals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- The type is made anew without what 0107 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TYPE "public"."metal" RENAME TO "metal_before";--> statement-breakpoint
CREATE TYPE "public"."metal" AS ENUM('copper', 'aluminium');--> statement-breakpoint
ALTER TABLE "supplier_article_metals" ALTER COLUMN "metal" TYPE "public"."metal" USING "metal"::text::"public"."metal";--> statement-breakpoint
ALTER TABLE "supplier_metal_prices" ALTER COLUMN "metal" TYPE "public"."metal" USING "metal"::text::"public"."metal";--> statement-breakpoint
DROP TYPE "public"."metal_before";--> statement-breakpoint
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."metal" OWNER TO %I', owner);
END
$$;
