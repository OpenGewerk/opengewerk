-- A mail goes out on what the pass asked before it made its files
-- (GHSA-p46h-gvvf-m75x): for a reminder the address, the ground and the
-- confirmed notice of its customer, its contract and its deadline; for any
-- mail the customer of its document, its job or its appointment; for an
-- invoice as a PDF the claim of the business to the transition for
-- e-invoices. A change to one of them in between went unseen, and the mail
-- went all the same: a reminder after an objection or to an address the
-- customer no longer has, the file of a job given to another customer to the
-- address of the first, a PDF once the business took its claim back.
--
-- Changed now, the mail is asked again: its next attempt moves to now, the
-- pass holds a mail only while that is still the time its claim set
-- (`holdWaiting`), and the next pass asks with what holds then. Nothing is
-- given up here; the pass decides, as it did. One being sent at that moment
-- holds its row: the change waits until it is out, and the mail stays sent.
--
-- The change holds the write locks of the business before it locks a row of
-- the outbox, as every pass over the outbox does (opengewerk#1172): each
-- trigger runs after "audit_changes", whose name sorts first.
CREATE OR REPLACE FUNCTION "ask_mail_again"(p_tenant uuid, p_mails uuid[]) RETURNS void
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- Only what still waits: the callers name every mail about what changed,
	-- and one sent or given up stays as it is.
	UPDATE public.mail_outbox
	   SET next_attempt_at = now(), updated_at = now()
	 WHERE tenant_id = p_tenant AND id = ANY (p_mails) AND status = 'pending';
END;
$$;--> statement-breakpoint
-- The invoices waiting to go as a PDF of a business whose claim to the
-- transition for e-invoices was made, changed or taken back.
CREATE OR REPLACE FUNCTION "transition_asks_mail_again"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	tenant uuid := coalesce(new.tenant_id, old.tenant_id);
BEGIN
	IF coalesce(new.key, old.key) <> 'e_invoice.transition_claimed' THEN
		RETURN NULL;
	END IF;

	PERFORM public.ask_mail_again(tenant, ARRAY(
		SELECT o.id FROM public.mail_outbox o
		 WHERE o.tenant_id = tenant AND o.kind = 'document' AND o.attachment = 'pdf'));
	RETURN NULL;
END;
$$;--> statement-breakpoint
-- The reminders of a customer whose address, ground or confirmed notice changed.
CREATE OR REPLACE FUNCTION "customer_asks_reminders_again"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.ask_mail_again(new.tenant_id, ARRAY(
		SELECT o.id FROM public.mail_outbox o
		 WHERE o.tenant_id = new.tenant_id AND o.customer_id = new.id
		   AND o.kind = 'customer_reminder'));
	RETURN NULL;
END;
$$;--> statement-breakpoint
-- The reminders of the customer of a contract changed or deleted, the one it
-- had and the one it has.
CREATE OR REPLACE FUNCTION "contract_asks_reminders_again"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.ask_mail_again(old.tenant_id, ARRAY(
		SELECT o.id FROM public.mail_outbox o
		 WHERE o.tenant_id = old.tenant_id
		   AND (o.customer_id = old.customer_id OR o.customer_id = (CASE WHEN TG_OP = 'UPDATE' THEN new.customer_id END))
		   AND o.kind = 'customer_reminder'));
	RETURN NULL;
END;
$$;--> statement-breakpoint
-- The reminders that name a deadline changed or deleted in their cause
-- (`customer_reminder:<kind>:<customer>:<deadline>:<day>`).
CREATE OR REPLACE FUNCTION "deadline_asks_reminders_again"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.ask_mail_again(old.tenant_id, ARRAY(
		SELECT o.id FROM public.mail_outbox o
		 WHERE o.tenant_id = old.tenant_id AND o.kind = 'customer_reminder'
		   AND split_part(o.cause, ':', 4) = old.id::text));
	RETURN NULL;
END;
$$;--> statement-breakpoint
-- The mails about a job given to another customer, and about its appointments.
CREATE OR REPLACE FUNCTION "job_asks_mail_again"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.ask_mail_again(new.tenant_id, ARRAY(
		SELECT o.id FROM public.mail_outbox o
		 WHERE o.tenant_id = new.tenant_id
		   AND (o.job_id = new.id OR o.appointment_id IN (
		     SELECT a.id FROM public.appointments a WHERE a.tenant_id = new.tenant_id AND a.job_id = new.id))));
	RETURN NULL;
END;
$$;--> statement-breakpoint
-- The mails about a document given to another customer.
CREATE OR REPLACE FUNCTION "document_asks_mail_again"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.ask_mail_again(new.tenant_id, ARRAY(
		SELECT o.id FROM public.mail_outbox o
		 WHERE o.tenant_id = new.tenant_id AND o.document_id = new.id));
	RETURN NULL;
END;
$$;--> statement-breakpoint
-- The mails about an appointment moved to another job.
CREATE OR REPLACE FUNCTION "appointment_asks_mail_again"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	PERFORM public.ask_mail_again(new.tenant_id, ARRAY(
		SELECT o.id FROM public.mail_outbox o
		 WHERE o.tenant_id = new.tenant_id AND o.appointment_id = new.id));
	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "mail_asked_again" AFTER UPDATE OF "email", "reminder_ground", "objection_notice_address" ON "customers"
	FOR EACH ROW WHEN (old.email IS DISTINCT FROM new.email
		OR old.reminder_ground IS DISTINCT FROM new.reminder_ground
		OR old.objection_notice_address IS DISTINCT FROM new.objection_notice_address)
	EXECUTE FUNCTION "customer_asks_reminders_again"();--> statement-breakpoint
CREATE TRIGGER "mail_asked_again" AFTER UPDATE OF "customer_id", "number", "installation_ids", "starts_on", "term_months",
	"renewal", "renewal_months", "notice_months", "ends_on", "cancelled_on" OR DELETE ON "maintenance_contracts"
	FOR EACH ROW EXECUTE FUNCTION "contract_asks_reminders_again"();--> statement-breakpoint
CREATE TRIGGER "mail_asked_again" AFTER UPDATE OF "kind", "source_id", "installation_id" OR DELETE ON "deadlines"
	FOR EACH ROW EXECUTE FUNCTION "deadline_asks_reminders_again"();--> statement-breakpoint
CREATE TRIGGER "mail_asked_again" AFTER UPDATE OF "customer_id" ON "jobs"
	FOR EACH ROW WHEN (old.customer_id IS DISTINCT FROM new.customer_id)
	EXECUTE FUNCTION "job_asks_mail_again"();--> statement-breakpoint
CREATE TRIGGER "mail_asked_again" AFTER UPDATE OF "customer_id" ON "documents"
	FOR EACH ROW WHEN (old.customer_id IS DISTINCT FROM new.customer_id)
	EXECUTE FUNCTION "document_asks_mail_again"();--> statement-breakpoint
CREATE TRIGGER "mail_asked_again" AFTER UPDATE OF "job_id" ON "appointments"
	FOR EACH ROW WHEN (old.job_id IS DISTINCT FROM new.job_id)
	EXECUTE FUNCTION "appointment_asks_mail_again"();--> statement-breakpoint
CREATE TRIGGER "mail_asked_again" AFTER INSERT OR UPDATE OR DELETE ON "tenant_parameters"
	FOR EACH ROW EXECUTE FUNCTION "transition_asks_mail_again"();
