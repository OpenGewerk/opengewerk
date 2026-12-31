-- Takes back 0218 (#1502). Nothing is lost that somebody wrote: without the
-- checksums a mail is told once more if the server numbers its mails anew.
--
-- Run as the superuser, like every rollback.
DROP TABLE "mailbox_mails";
ALTER TABLE "invoice_mailboxes" DROP COLUMN "again_to";
