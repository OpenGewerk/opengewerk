-- A customer restricted on a request for deletion (Art. 18 DSGVO) or deleted
-- gives up the mails that still wait for him (GHSA-f2jx-4jhv-f898). The pass
-- asks before it makes the files of a mail and sends it held as it was
-- claimed; a restriction or deletion that came in between touched no row of
-- the outbox, and the mail went all the same. Given up here, the pass finds
-- it no longer waiting, and one being sent at that moment holds its row: the
-- change waits until it is out.
--
-- His mails are the ones written for him: every writer of a mail to a
-- customer keeps him with it since 0136. A mail to somebody of the staff
-- names no customer and stays. One still waiting from before 0136 gets here
-- the customer the pass reads from what it is about (CodeRabbit): the cause of
-- a reminder, its document, its job or the job of its appointment. Only what
-- still waits; a mail the office asks for after a deletion goes as before
-- (#1065).
--
-- The change holds the write locks of the business before it locks a row of
-- the outbox, as every pass over the outbox does (opengewerk#1172). A
-- customer travels to the devices, and the counter of the sync takes them
-- before his row is written; a request for deletion does not, and there the
-- trigger runs after "audit_changes", whose name sorts first. A mail waiting for a
-- customer restricted or deleted before this release is refused by the pass
-- as before; it can meet no change in between any more.
--
-- An installation migrates as the owner of the tables, under FORCE, where the
-- update of the mails from before 0136 would meet no row: the tables it
-- touches go without FORCE for it and get it back right after.
CREATE OR REPLACE FUNCTION "give_up_mail_of_customer"(p_tenant uuid, p_customer uuid, p_reason text) RETURNS void
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	UPDATE public.mail_outbox
	   SET status = 'failed', last_error = p_reason, next_attempt_at = now(), updated_at = now()
	 WHERE tenant_id = p_tenant AND customer_id = p_customer AND status = 'pending';
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "customer_deleted_gives_up_mail"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.give_up_mail_of_customer(new.tenant_id, new.id,
		'ECUSTOMER: Der Kunde ist inzwischen gelöscht. Die Nachricht geht deshalb nicht mehr hinaus.');
	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "customer_restricted_gives_up_mail"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.give_up_mail_of_customer(new.tenant_id, new.customer_id,
		'ERESTRICTED: Der Kunde ist auf einen Antrag auf Löschung eingeschränkt. Die Nachricht geht deshalb nicht mehr hinaus.');
	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "mail_given_up_with_customer" AFTER UPDATE OF "deleted_at" ON "customers"
	FOR EACH ROW WHEN (old.deleted_at IS NULL AND new.deleted_at IS NOT NULL)
	EXECUTE FUNCTION "customer_deleted_gives_up_mail"();--> statement-breakpoint
CREATE TRIGGER "mail_given_up_with_restriction" AFTER UPDATE OF "status" ON "erasure_requests"
	FOR EACH ROW WHEN (new.status = 'restricted' AND old.status IS DISTINCT FROM 'restricted' AND new.customer_id IS NOT NULL)
	EXECUTE FUNCTION "customer_restricted_gives_up_mail"();--> statement-breakpoint
ALTER TABLE "mail_outbox" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customers" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appointments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT set_config('app.reason', 'migration', true);--> statement-breakpoint
-- The customer of a waiting mail from before 0136, read as the pass reads it
-- (`customerOfMessage`): a reminder names him in its cause, any other mail
-- through its document, else its job, else the job of its appointment. The
-- kind is read as text: an update from an older release runs every migration
-- in one transaction, and the value of a type added in it is not to be used
-- there.
UPDATE "mail_outbox" m
	SET "customer_id" = c.id
	FROM "customers" c
	WHERE c.tenant_id = m.tenant_id
		AND m.status = 'pending' AND m.customer_id IS NULL
		AND c.id = CASE
			WHEN m.kind::text = 'customer_reminder' THEN substring(m.cause FROM
				'^customer_reminder:[^:]+:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):')::uuid
			WHEN m.document_id IS NOT NULL THEN (
				SELECT d.customer_id FROM "documents" d WHERE d.tenant_id = m.tenant_id AND d.id = m.document_id)
			ELSE (
				SELECT j.customer_id FROM "jobs" j
				WHERE j.tenant_id = m.tenant_id
					AND j.id = coalesce(m.job_id, (
						SELECT a.job_id FROM "appointments" a WHERE a.tenant_id = m.tenant_id AND a.id = m.appointment_id)))
		END;--> statement-breakpoint
SELECT set_config('app.reason', '', true);--> statement-breakpoint
ALTER TABLE "audit_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appointments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail_outbox" FORCE ROW LEVEL SECURITY;
