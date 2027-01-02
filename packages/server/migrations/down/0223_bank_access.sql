-- Rolling the access to the bank back to how 0222 left the schema (#1461).
--
-- What it costs an installation that runs it: every access of a business to
-- its bank with its sealed PIN. What was fetched stays, the transactions and
-- the statements belong to the books.
--
-- Run as the superuser, like every rollback. The audit log keeps its entries
-- about the table, the same choice as in every earlier rollback. The enum
-- value cannot be dropped, so the type is built again without it, as in the
-- rollback of 0054. It then belongs to whoever runs this, and is given back to
-- whoever owns the tables: the next update runs as that role and has to add the
-- value again.

DROP TABLE "bank_accesses";--> statement-breakpoint
DELETE FROM "secrets" WHERE "purpose" = 'bank_pin';--> statement-breakpoint
ALTER TYPE "public"."secret_purpose" RENAME TO "secret_purpose_before";--> statement-breakpoint
CREATE TYPE "public"."secret_purpose" AS ENUM('smtp_password', 'site_access', 'imap_password');--> statement-breakpoint
DO $$
BEGIN
	EXECUTE format('ALTER TYPE "public"."secret_purpose" OWNER TO %I', (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'secrets'));
END
$$;--> statement-breakpoint
ALTER TABLE "secrets" ALTER COLUMN "purpose" TYPE "public"."secret_purpose" USING "purpose"::text::"public"."secret_purpose";--> statement-breakpoint
DROP TYPE "public"."secret_purpose_before";
