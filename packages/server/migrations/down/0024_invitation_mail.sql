-- Rolling back invitations sent by mail.
--
-- The column goes, and the kind of message with it, which PostgreSQL only
-- allows by building the type anew. A message about an invitation blocks the
-- cast: it records that somebody was invited, and a rollback that quietly
-- dropped it would rewrite that.
DROP INDEX IF EXISTS "mail_outbox_invitation_idx";--> statement-breakpoint
ALTER TABLE "mail_outbox" DROP COLUMN IF EXISTS "invitation_id";--> statement-breakpoint
ALTER TABLE "mail_outbox" ALTER COLUMN "kind" TYPE text;--> statement-breakpoint
DROP TYPE "public"."mail_kind";--> statement-breakpoint
CREATE TYPE "public"."mail_kind" AS ENUM('task_due', 'document');--> statement-breakpoint
ALTER TABLE "mail_outbox" ALTER COLUMN "kind" TYPE "public"."mail_kind" USING "kind"::"public"."mail_kind";--> statement-breakpoint

-- The superuser who runs this made the type, and it would stay theirs: the
-- next update runs as the owner of the tables and could not change it (#1525).
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."mail_kind" OWNER TO %I', owner);
END
$$;
