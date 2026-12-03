-- Takes back 0172: a change to what a mail rests on no longer asks it again;
-- the pass asks once, before it makes the files, as before.
DROP TRIGGER IF EXISTS "mail_asked_again" ON "tenant_parameters";--> statement-breakpoint
DROP TRIGGER IF EXISTS "mail_asked_again" ON "appointments";--> statement-breakpoint
DROP TRIGGER IF EXISTS "mail_asked_again" ON "documents";--> statement-breakpoint
DROP TRIGGER IF EXISTS "mail_asked_again" ON "jobs";--> statement-breakpoint
DROP TRIGGER IF EXISTS "mail_asked_again_on_delete" ON "deadlines";--> statement-breakpoint
DROP TRIGGER IF EXISTS "mail_asked_again" ON "deadlines";--> statement-breakpoint
DROP TRIGGER IF EXISTS "mail_asked_again_on_delete" ON "maintenance_contracts";--> statement-breakpoint
DROP TRIGGER IF EXISTS "mail_asked_again" ON "maintenance_contracts";--> statement-breakpoint
DROP TRIGGER IF EXISTS "mail_asked_again" ON "customers";--> statement-breakpoint
DROP FUNCTION IF EXISTS "transition_asks_mail_again"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "appointment_asks_mail_again"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "document_asks_mail_again"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "job_asks_mail_again"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "deadline_asks_reminders_again"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "contract_asks_reminders_again"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "customer_asks_reminders_again"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "ask_mail_again"(uuid, uuid[]);
