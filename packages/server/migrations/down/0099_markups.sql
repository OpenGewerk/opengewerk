-- Takes back 0099 (#463). The markups and what the articles said about their
-- selling prices go with their tables, the main supplier with its column; the
-- selling prices that came from them stay, as prices entered from a day on.
-- The setting `material.markup_basis_points` goes with its rows.
DROP TRIGGER "main_supplier_follows" ON "supplier_articles";--> statement-breakpoint
DROP FUNCTION "main_supplier_follows"();--> statement-breakpoint
DROP TRIGGER "first_supplier_is_main" ON "supplier_articles";--> statement-breakpoint
DROP FUNCTION "first_supplier_is_main"();--> statement-breakpoint
DROP INDEX "supplier_articles_one_main";--> statement-breakpoint
ALTER TABLE "supplier_articles" DROP COLUMN "main";--> statement-breakpoint
DROP TABLE "article_markups";--> statement-breakpoint
DROP TABLE "supplier_markups";--> statement-breakpoint
ALTER TABLE "tenant_parameters" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
DELETE FROM "tenant_parameters" WHERE "key" = 'material.markup_basis_points';--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "tenant_parameters" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- The type is made anew without what 0099 added, and goes to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TYPE "public"."tenant_parameter_key" RENAME TO "tenant_parameter_key_before";--> statement-breakpoint
CREATE TYPE "public"."tenant_parameter_key" AS ENUM('small_business.claimed', 'invoice.payment_term_days', 'e_invoice.transition_claimed', 'cash_accounting.permitted', 'report.mail_on_signature');--> statement-breakpoint
ALTER TABLE "tenant_parameters" ALTER COLUMN "key" TYPE "public"."tenant_parameter_key" USING "key"::text::"public"."tenant_parameter_key";--> statement-breakpoint
DROP TYPE "public"."tenant_parameter_key_before";--> statement-breakpoint
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."tenant_parameter_key" OWNER TO %I', owner);
END
$$;
