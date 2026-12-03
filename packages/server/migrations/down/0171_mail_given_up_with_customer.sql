-- Takes back 0171: a restriction or deletion of a customer no longer gives up
-- his waiting mails; the pass refuses them when it asks, as before. The
-- customer written into a mail from before 0136 stays: the pass reads it as
-- it reads that of a later mail.
DROP TRIGGER IF EXISTS "mail_given_up_with_restriction" ON "erasure_requests";--> statement-breakpoint
DROP TRIGGER IF EXISTS "mail_given_up_with_customer" ON "customers";--> statement-breakpoint
DROP FUNCTION IF EXISTS "customer_restricted_gives_up_mail"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "customer_deleted_gives_up_mail"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "give_up_mail_of_customer"(uuid, uuid, text);
