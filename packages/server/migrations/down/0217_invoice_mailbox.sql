-- Takes back 0217 (#339). It stops while a file that came by mail waits to be
-- entered: the mail counts as read, and nobody would look for it again. Which
-- they are:
--
--   select file_name, sender, subject, received_on, problem from mailbox_files;
--
-- The mailbox goes with its login; what came from it as an e-invoice or an
-- incoming invoice stays. `secret_purpose` is made again without the login to
-- a mailbox, as 0054 does, so that 0217 can be applied once more.
--
-- Run as the superuser, like every rollback.
LOCK TABLE "mailbox_files", "invoice_mailboxes" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
	ALTER TABLE "mailbox_files" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "mailbox_files") THEN
		RAISE EXCEPTION 'Aus dem Rechnungspostfach warten noch Dateien auf das Erfassen; die Rücknahme von 0217 bricht ab. Welche es sind, zeigt die Abfrage in der Rücknahme.';
	END IF;

	ALTER TABLE "secrets" NO FORCE ROW LEVEL SECURITY;
	DELETE FROM "secrets" WHERE purpose::text = 'imap_password';
	ALTER TABLE "secrets" FORCE ROW LEVEL SECURITY;
END
$$;

ALTER TYPE "public"."secret_purpose" RENAME TO "secret_purpose_before";
CREATE TYPE "public"."secret_purpose" AS ENUM('smtp_password', 'site_access');
ALTER TABLE "secrets" ALTER COLUMN "purpose" TYPE "public"."secret_purpose" USING "purpose"::text::"public"."secret_purpose";
DROP TYPE "public"."secret_purpose_before";
DROP TABLE "mailbox_files";
DROP TABLE "invoice_mailboxes";
DROP FUNCTION "mailbox_file_takes_its_file"();

-- The superuser who runs this made the type, and it would stay theirs: the
-- next update runs as the owner of the tables and could not change it (#1525).
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."secret_purpose" OWNER TO %I', owner);
END
$$;
