CREATE TABLE "mail_subjects" (
	"tenant_id" uuid NOT NULL,
	"mail_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"record_id" uuid NOT NULL,
	"recalculated" boolean DEFAULT false NOT NULL,
	CONSTRAINT "mail_subjects_mail_id_kind_record_id_pk" PRIMARY KEY("mail_id","kind","record_id"),
	CONSTRAINT "mail_subjects_kind" CHECK ("mail_subjects"."kind" in ('customer', 'site'))
);
--> statement-breakpoint
ALTER TABLE "mail_subjects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail_subjects" ADD CONSTRAINT "mail_subjects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mail_subjects_record_idx" ON "mail_subjects" USING btree ("tenant_id","kind","record_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mail_subjects" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("mail_subjects"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("mail_subjects"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "beside_a_mail_of_its_tenant" ON "mail_subjects" AS RESTRICTIVE FOR INSERT TO "opengewerk_app" WITH CHECK (exists (select 1 from mail_outbox m
        where m.tenant_id = "mail_subjects"."tenant_id" and m.id = "mail_subjects"."mail_id"));--> statement-breakpoint
GRANT SELECT, INSERT ON "mail_subjects" TO "opengewerk_app";--> statement-breakpoint
-- Which customers and sites a mail is about, from the rows the transaction
-- that writes it sees (opengewerk#1215): of its task, its own, its job's and
-- its site's customer, its site and its job's; of its deadline, its own, its
-- job's and its document's customer, and every site it hangs on; of its job,
-- the job of its appointment or of its early start, the job's customer and
-- site; of its document, its customer; and the customer it went to. As the
-- role that writes the mail: what it reads, the mail names. The paths are
-- those a deletion empties a mail by. Only when it is written: what a mail
-- says is written with it and stays, so a link changed later, which nothing
-- in the application does, would name what the mail never was about.
CREATE FUNCTION "record_mail_subjects"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
	v_task uuid := new.task_id;
	v_deadline uuid := new.deadline_id;
	v_job uuid := new.job_id;
	v_appointment uuid := new.appointment_id;
	v_early_start uuid := new.early_start_request_id;
	v_document uuid := new.document_id;
	v_customer uuid := new.customer_id;
BEGIN
	-- Each link only when the mail has it: the deadline run writes many.
	IF v_task IS NOT NULL THEN
		INSERT INTO public.mail_subjects (tenant_id, mail_id, kind, record_id)
		SELECT DISTINCT new.tenant_id, new.id, s.kind, s.record_id
		  FROM public.tasks t
		  LEFT JOIN public.jobs j ON j.tenant_id = t.tenant_id AND j.id = t.job_id
		  LEFT JOIN public.sites p ON p.tenant_id = t.tenant_id AND p.id = t.site_id
		 CROSS JOIN LATERAL (VALUES ('customer', t.customer_id), ('customer', j.customer_id),
		                            ('customer', p.customer_id), ('site', t.site_id), ('site', j.site_id))
		       AS s (kind, record_id)
		 WHERE t.tenant_id = new.tenant_id AND t.id = v_task AND s.record_id IS NOT NULL
		ON CONFLICT DO NOTHING;

		-- The task of a request for deletion names its customer.
		INSERT INTO public.mail_subjects (tenant_id, mail_id, kind, record_id)
		SELECT DISTINCT new.tenant_id, new.id, 'customer', r.customer_id
		  FROM public.deadlines d JOIN public.erasure_requests r ON r.tenant_id = d.tenant_id AND r.id = d.source_id
		 WHERE d.tenant_id = new.tenant_id AND d.kind = 'privacy.erasure_request' AND d.task_id = v_task
		   AND r.customer_id IS NOT NULL
		ON CONFLICT DO NOTHING;
	END IF;

	IF v_deadline IS NOT NULL THEN
		INSERT INTO public.mail_subjects (tenant_id, mail_id, kind, record_id)
		SELECT DISTINCT new.tenant_id, new.id, s.kind, s.record_id
		  FROM (
			SELECT 'customer' AS kind, d.customer_id AS record_id
			  FROM public.deadlines d WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
			UNION ALL
			SELECT 'customer', j.customer_id
			  FROM public.deadlines d JOIN public.jobs j ON j.tenant_id = d.tenant_id AND j.id = d.job_id
			 WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
			UNION ALL
			SELECT 'customer', c.customer_id
			  FROM public.deadlines d JOIN public.documents c ON c.tenant_id = d.tenant_id AND c.id = d.document_id
			 WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
			UNION ALL
			SELECT 'site', d.site_id
			  FROM public.deadlines d WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
			UNION ALL
			SELECT 'site', i.site_id
			  FROM public.deadlines d
			  JOIN public.installations i ON i.tenant_id = d.tenant_id AND i.id = d.installation_id
			 WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
			UNION ALL
			SELECT 'site', j.site_id
			  FROM public.deadlines d JOIN public.jobs j ON j.tenant_id = d.tenant_id AND j.id = d.job_id
			 WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
			UNION ALL
			-- The appliance, defect or maintenance contract it comes from, and an
			-- installation such a contract lists.
			SELECT 'site', a.site_id
			  FROM public.deadlines d JOIN public.appliances a ON a.tenant_id = d.tenant_id AND a.id = d.source_id
			 WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
			UNION ALL
			SELECT 'site', i.site_id
			  FROM public.deadlines d
			  JOIN public.defects f ON f.tenant_id = d.tenant_id AND f.id = d.source_id
			  JOIN public.installations i ON i.tenant_id = f.tenant_id AND i.id = f.installation_id
			 WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
			UNION ALL
			SELECT 'site', j.site_id
			  FROM public.deadlines d
			  JOIN public.defects f ON f.tenant_id = d.tenant_id AND f.id = d.source_id
			  JOIN public.jobs j ON j.tenant_id = f.tenant_id AND j.id = f.job_id
			 WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
			UNION ALL
			SELECT 'site', c.site_id
			  FROM public.deadlines d
			  JOIN public.maintenance_contracts c ON c.tenant_id = d.tenant_id AND c.id = d.source_id
			 WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
			UNION ALL
			SELECT 'site', i.site_id
			  FROM public.deadlines d
			  JOIN public.maintenance_contracts c ON c.tenant_id = d.tenant_id AND c.id = d.source_id
			  CROSS JOIN LATERAL unnest(c.installation_ids) AS ci (id)
			  JOIN public.installations i ON i.tenant_id = c.tenant_id AND i.id = ci.id
			 WHERE d.tenant_id = new.tenant_id AND d.id = v_deadline
		  ) AS s (kind, record_id)
		 WHERE s.record_id IS NOT NULL
		ON CONFLICT DO NOTHING;
	END IF;

	IF v_job IS NOT NULL OR v_appointment IS NOT NULL OR v_early_start IS NOT NULL THEN
		INSERT INTO public.mail_subjects (tenant_id, mail_id, kind, record_id)
		SELECT DISTINCT new.tenant_id, new.id, x.kind, x.record_id
		  FROM public.jobs j
		  CROSS JOIN LATERAL (VALUES ('customer', j.customer_id), ('site', j.site_id)) AS x (kind, record_id)
		 WHERE j.tenant_id = new.tenant_id AND x.record_id IS NOT NULL
		   AND (j.id = v_job
		     OR j.id = (SELECT a.job_id FROM public.appointments a
		                 WHERE a.tenant_id = new.tenant_id AND a.id = v_appointment)
		     OR j.id = (SELECT r.job_id FROM public.early_start_requests r
		                 WHERE r.tenant_id = new.tenant_id AND r.id = v_early_start))
		ON CONFLICT DO NOTHING;
	END IF;

	IF v_document IS NOT NULL THEN
		INSERT INTO public.mail_subjects (tenant_id, mail_id, kind, record_id)
		SELECT new.tenant_id, new.id, 'customer', c.customer_id
		  FROM public.documents c
		 WHERE c.tenant_id = new.tenant_id AND c.id = v_document AND c.customer_id IS NOT NULL
		ON CONFLICT DO NOTHING;
	END IF;

	IF v_customer IS NOT NULL THEN
		INSERT INTO public.mail_subjects (tenant_id, mail_id, kind, record_id)
		VALUES (new.tenant_id, new.id, 'customer', v_customer)
		ON CONFLICT DO NOTHING;
	END IF;

	RETURN NULL;
END;
$$;--> statement-breakpoint
-- Also for a mail written past the checks of the change log, as a test
-- writes it: what it is about is known only while it is written. The owner
-- reads nothing under FORCE, so whoever writes a mail as the owner lifts it
-- from the tables the trigger reads and from `mail_subjects` first.
CREATE TRIGGER "record_mail_subjects"
	AFTER INSERT ON "mail_outbox"
	FOR EACH ROW EXECUTE FUNCTION "record_mail_subjects"();--> statement-breakpoint
ALTER TABLE "mail_outbox" ENABLE ALWAYS TRIGGER "record_mail_subjects";--> statement-breakpoint
ALTER TABLE "tasks" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sites" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deadlines" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "installations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appliances" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "defects" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "maintenance_contracts" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appointments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "early_start_requests" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "erasure_requests" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail_outbox" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- What every mail written before this update was about, from the history of
-- its keys in the change log as far as that still holds it: which key a
-- field held from which place in the log until which. A logged write waits
-- for every other of the business until it commits, so the places keep the
-- order in which a mail and a move saw each other (since #1173 a mail that
-- read its links before it was written reads them again after,
-- `writeUnlessOvertaken`, and starts over if they changed; for the rest
-- `erasure_mails` keeps the exceptions of 0177); the times are when their
-- transactions began. A mail is placed by its own first entry; one without
-- an entry falls back on its time, and the time since a value held is then
-- the latest among the changes up to it. A side of a change that a deletion
-- blacked out takes the other side of its neighbour, or the value of today
-- after the last change. A field that never changed holds its value of today
-- for all time, a row deleted since the one it had when it went. As the owner, past the policies of the tables it reads; the
-- change log is open to the owner.
CREATE TEMPORARY TABLE mail_subject_links AS
	WITH moves AS (
		SELECT a.tenant_id, a.table_name AS tbl, a.record_id AS id, a.field AS fld, a.sequence,
		       nullif(a.old_value, '')::uuid AS old_value, nullif(a.new_value, '')::uuid AS new_value, a.changed_at
		  FROM audit_entries a
		 WHERE a.operation = 'update' AND ((a.table_name = 'sites' AND a.field IN ('customer_id')) OR (a.table_name = 'jobs' AND a.field IN ('customer_id', 'site_id')) OR (a.table_name = 'tasks' AND a.field IN ('customer_id', 'site_id', 'job_id')) OR (a.table_name = 'documents' AND a.field IN ('customer_id')) OR (a.table_name = 'deadlines' AND a.field IN ('customer_id', 'site_id', 'job_id', 'document_id', 'installation_id')) OR (a.table_name = 'installations' AND a.field IN ('site_id')) OR (a.table_name = 'appliances' AND a.field IN ('site_id')) OR (a.table_name = 'defects' AND a.field IN ('installation_id', 'job_id')) OR (a.table_name = 'maintenance_contracts' AND a.field IN ('site_id')))
	),
	today (tenant_id, tbl, id, fld, val) AS (
		SELECT r.tenant_id, 'sites', r.id, 'customer_id', r.customer_id FROM sites r
		UNION ALL SELECT r.tenant_id, 'jobs', r.id, 'customer_id', r.customer_id FROM jobs r
		UNION ALL SELECT r.tenant_id, 'jobs', r.id, 'site_id', r.site_id FROM jobs r
		UNION ALL SELECT r.tenant_id, 'tasks', r.id, 'customer_id', r.customer_id FROM tasks r
		UNION ALL SELECT r.tenant_id, 'tasks', r.id, 'site_id', r.site_id FROM tasks r
		UNION ALL SELECT r.tenant_id, 'tasks', r.id, 'job_id', r.job_id FROM tasks r
		UNION ALL SELECT r.tenant_id, 'documents', r.id, 'customer_id', r.customer_id FROM documents r
		UNION ALL SELECT r.tenant_id, 'deadlines', r.id, 'customer_id', r.customer_id FROM deadlines r
		UNION ALL SELECT r.tenant_id, 'deadlines', r.id, 'site_id', r.site_id FROM deadlines r
		UNION ALL SELECT r.tenant_id, 'deadlines', r.id, 'job_id', r.job_id FROM deadlines r
		UNION ALL SELECT r.tenant_id, 'deadlines', r.id, 'document_id', r.document_id FROM deadlines r
		UNION ALL SELECT r.tenant_id, 'deadlines', r.id, 'installation_id', r.installation_id FROM deadlines r
		UNION ALL SELECT r.tenant_id, 'installations', r.id, 'site_id', r.site_id FROM installations r
		UNION ALL SELECT r.tenant_id, 'appliances', r.id, 'site_id', r.site_id FROM appliances r
		UNION ALL SELECT r.tenant_id, 'defects', r.id, 'installation_id', r.installation_id FROM defects r
		UNION ALL SELECT r.tenant_id, 'defects', r.id, 'job_id', r.job_id FROM defects r
		UNION ALL SELECT r.tenant_id, 'maintenance_contracts', r.id, 'site_id', r.site_id FROM maintenance_contracts r
		-- A row deleted since holds what it held when it went.
		UNION ALL
		SELECT a.tenant_id, a.table_name, a.record_id, a.field, nullif(a.old_value, '')::uuid
		  FROM audit_entries a
		 WHERE a.operation = 'delete' AND ((a.table_name = 'sites' AND a.field IN ('customer_id')) OR (a.table_name = 'jobs' AND a.field IN ('customer_id', 'site_id')) OR (a.table_name = 'tasks' AND a.field IN ('customer_id', 'site_id', 'job_id')) OR (a.table_name = 'documents' AND a.field IN ('customer_id')) OR (a.table_name = 'deadlines' AND a.field IN ('customer_id', 'site_id', 'job_id', 'document_id', 'installation_id')) OR (a.table_name = 'installations' AND a.field IN ('site_id')) OR (a.table_name = 'appliances' AND a.field IN ('site_id')) OR (a.table_name = 'defects' AND a.field IN ('installation_id', 'job_id')) OR (a.table_name = 'maintenance_contracts' AND a.field IN ('site_id')))
	),
	steps AS (
		SELECT m.tenant_id, m.tbl, m.id, m.fld, m.sequence, m.new_value AS val,
		       lead(m.old_value) OVER w AS next_old, lead(m.sequence) OVER w AS next_sequence,
		       max(m.changed_at) OVER w AS since
		  FROM moves m
		WINDOW w AS (PARTITION BY m.tenant_id, m.tbl, m.id, m.fld ORDER BY m.sequence)
		UNION ALL
		(SELECT DISTINCT ON (m.tenant_id, m.tbl, m.id, m.fld)
		        m.tenant_id, m.tbl, m.id, m.fld, 0, m.old_value, NULL::uuid, m.sequence, '-infinity'::timestamptz
		   FROM moves m
		  ORDER BY m.tenant_id, m.tbl, m.id, m.fld, m.sequence)
	),
	held AS (
		SELECT s.tenant_id, s.tbl, s.id, s.fld,
		       coalesce(s.val, s.next_old, CASE WHEN s.next_sequence IS NULL THEN t.val END) AS val,
		       s.since,
		       lead(s.since) OVER (PARTITION BY s.tenant_id, s.tbl, s.id, s.fld ORDER BY s.sequence) AS until,
		       s.sequence AS from_seq, s.next_sequence AS to_seq
		  FROM steps s
		  LEFT JOIN today t ON t.tenant_id = s.tenant_id AND t.tbl = s.tbl AND t.id = s.id AND t.fld = s.fld
	)
	SELECT h.tenant_id, h.tbl, h.id, h.fld, h.val, h.since, h.until, h.from_seq, h.to_seq
	  FROM held h WHERE h.val IS NOT NULL
	UNION ALL
	SELECT t.tenant_id, t.tbl, t.id, t.fld, t.val, '-infinity'::timestamptz, NULL::timestamptz, 0, NULL::bigint
	  FROM today t
	 WHERE t.val IS NOT NULL
	   AND NOT EXISTS (SELECT 1 FROM moves m
	                    WHERE m.tenant_id = t.tenant_id AND m.tbl = t.tbl AND m.id = t.id AND m.fld = t.fld);--> statement-breakpoint
CREATE INDEX ON mail_subject_links (tenant_id, tbl, id, fld);--> statement-breakpoint
ANALYZE mail_subject_links;--> statement-breakpoint
-- Which installations a maintenance contract listed from when until when,
-- from the changes of its list in the change log, the same way; a contract
-- whose list never changed lists today's for all time, or, deleted since,
-- the one it had when it went.
CREATE TEMPORARY TABLE mail_subject_lists AS
	WITH moves AS (
		SELECT a.tenant_id, a.record_id AS id, a.sequence, a.old_value, a.new_value, a.changed_at
		  FROM audit_entries a
		 WHERE a.operation = 'update' AND a.table_name = 'maintenance_contracts' AND a.field = 'installation_ids'
	),
	gone AS (
		SELECT a.tenant_id, a.record_id AS id, a.old_value
		  FROM audit_entries a
		 WHERE a.operation = 'delete' AND a.table_name = 'maintenance_contracts' AND a.field = 'installation_ids'
		   AND a.old_value IS NOT NULL
	),
	steps AS (
		SELECT m.tenant_id, m.id, m.sequence, m.new_value AS val, lead(m.old_value) OVER w AS next_old,
		       lead(m.sequence) OVER w AS next_sequence, max(m.changed_at) OVER w AS since
		  FROM moves m
		WINDOW w AS (PARTITION BY m.tenant_id, m.id ORDER BY m.sequence)
		UNION ALL
		(SELECT DISTINCT ON (m.tenant_id, m.id)
		        m.tenant_id, m.id, 0, m.old_value, NULL::text, m.sequence, '-infinity'::timestamptz
		   FROM moves m
		  ORDER BY m.tenant_id, m.id, m.sequence)
	),
	held AS (
		SELECT s.tenant_id, s.id,
		       coalesce(s.val, s.next_old,
		                CASE WHEN s.next_sequence IS NULL
		                     THEN coalesce(to_jsonb(c.installation_ids)::text, g.old_value) END) AS val,
		       s.since,
		       lead(s.since) OVER (PARTITION BY s.tenant_id, s.id ORDER BY s.sequence) AS until,
		       s.sequence AS from_seq, s.next_sequence AS to_seq
		  FROM steps s
		  LEFT JOIN maintenance_contracts c ON c.tenant_id = s.tenant_id AND c.id = s.id
		  LEFT JOIN gone g ON g.tenant_id = s.tenant_id AND g.id = s.id
	)
	SELECT h.tenant_id, h.id AS contract_id, i.value::uuid AS installation_id, h.since, h.until, h.from_seq, h.to_seq
	  FROM held h
	 CROSS JOIN LATERAL jsonb_array_elements_text(h.val::jsonb) AS i (value)
	 WHERE h.val IS NOT NULL AND jsonb_typeof(h.val::jsonb) = 'array'
	UNION ALL
	SELECT c.tenant_id, c.id, ci.id, '-infinity'::timestamptz, NULL::timestamptz, 0, NULL::bigint
	  FROM maintenance_contracts c
	 CROSS JOIN LATERAL unnest(c.installation_ids) AS ci (id)
	 WHERE NOT EXISTS (SELECT 1 FROM moves m WHERE m.tenant_id = c.tenant_id AND m.id = c.id)
	UNION ALL
	-- A contract deleted since lists what it listed when it went.
	SELECT g.tenant_id, g.id, i.value::uuid, '-infinity'::timestamptz, NULL::timestamptz, 0, NULL::bigint
	  FROM gone g
	 CROSS JOIN LATERAL jsonb_array_elements_text(g.old_value::jsonb) AS i (value)
	 WHERE jsonb_typeof(g.old_value::jsonb) = 'array'
	   AND NOT EXISTS (SELECT 1 FROM moves m WHERE m.tenant_id = g.tenant_id AND m.id = g.id);--> statement-breakpoint
CREATE INDEX ON mail_subject_lists (tenant_id, contract_id);--> statement-breakpoint
ANALYZE mail_subject_lists;--> statement-breakpoint
-- Every mail with the place of its first entry in the change log, if any.
CREATE TEMPORARY TABLE mail_subject_mails AS
	SELECT o.id, o.tenant_id, o.task_id, o.deadline_id, o.document_id, o.created_at,
	       (SELECT min(a.sequence) FROM audit_entries a
	         WHERE a.tenant_id = o.tenant_id AND a.table_name = 'mail_outbox' AND a.record_id = o.id
	           AND a.operation = 'insert') AS seq
	  FROM mail_outbox o;--> statement-breakpoint
CREATE INDEX ON mail_subject_mails (id);--> statement-breakpoint
ANALYZE mail_subject_mails;--> statement-breakpoint
WITH mail_jobs AS (
	SELECT o.id AS mail_id, o.job_id FROM mail_outbox o WHERE o.job_id IS NOT NULL
	UNION
	SELECT o.id, a.job_id FROM mail_outbox o JOIN appointments a ON a.tenant_id = o.tenant_id AND a.id = o.appointment_id
	UNION
	SELECT o.id, r.job_id FROM mail_outbox o
	  JOIN early_start_requests r ON r.tenant_id = o.tenant_id AND r.id = o.early_start_request_id
)
INSERT INTO "mail_subjects" ("tenant_id", "mail_id", "kind", "record_id", "recalculated")
SELECT DISTINCT s.tenant_id, s.mail_id, s.kind, s.record_id, true
  FROM (
	SELECT o.tenant_id, o.id, 'customer', x.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'tasks' AND x.id = o.task_id AND x.fld = 'customer_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'customer', y.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'tasks' AND x.id = o.task_id AND x.fld = 'job_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	  JOIN mail_subject_links y ON y.tenant_id = o.tenant_id AND y.tbl = 'jobs' AND y.id = x.val AND y.fld = 'customer_id' AND (CASE WHEN o.seq IS NOT NULL THEN y.from_seq <= o.seq AND (y.to_seq IS NULL OR o.seq < y.to_seq) ELSE y.since <= o.created_at AND (y.until IS NULL OR o.created_at < y.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'customer', y.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'tasks' AND x.id = o.task_id AND x.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	  JOIN mail_subject_links y ON y.tenant_id = o.tenant_id AND y.tbl = 'sites' AND y.id = x.val AND y.fld = 'customer_id' AND (CASE WHEN o.seq IS NOT NULL THEN y.from_seq <= o.seq AND (y.to_seq IS NULL OR o.seq < y.to_seq) ELSE y.since <= o.created_at AND (y.until IS NULL OR o.created_at < y.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', x.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'tasks' AND x.id = o.task_id AND x.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', y.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'tasks' AND x.id = o.task_id AND x.fld = 'job_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	  JOIN mail_subject_links y ON y.tenant_id = o.tenant_id AND y.tbl = 'jobs' AND y.id = x.val AND y.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN y.from_seq <= o.seq AND (y.to_seq IS NULL OR o.seq < y.to_seq) ELSE y.since <= o.created_at AND (y.until IS NULL OR o.created_at < y.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'customer', x.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'deadlines' AND x.id = o.deadline_id AND x.fld = 'customer_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'customer', y.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'deadlines' AND x.id = o.deadline_id AND x.fld = 'job_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	  JOIN mail_subject_links y ON y.tenant_id = o.tenant_id AND y.tbl = 'jobs' AND y.id = x.val AND y.fld = 'customer_id' AND (CASE WHEN o.seq IS NOT NULL THEN y.from_seq <= o.seq AND (y.to_seq IS NULL OR o.seq < y.to_seq) ELSE y.since <= o.created_at AND (y.until IS NULL OR o.created_at < y.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'customer', y.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'deadlines' AND x.id = o.deadline_id AND x.fld = 'document_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	  JOIN mail_subject_links y ON y.tenant_id = o.tenant_id AND y.tbl = 'documents' AND y.id = x.val AND y.fld = 'customer_id' AND (CASE WHEN o.seq IS NOT NULL THEN y.from_seq <= o.seq AND (y.to_seq IS NULL OR o.seq < y.to_seq) ELSE y.since <= o.created_at AND (y.until IS NULL OR o.created_at < y.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', x.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'deadlines' AND x.id = o.deadline_id AND x.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', y.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'deadlines' AND x.id = o.deadline_id AND x.fld = 'installation_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	  JOIN mail_subject_links y ON y.tenant_id = o.tenant_id AND y.tbl = 'installations' AND y.id = x.val AND y.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN y.from_seq <= o.seq AND (y.to_seq IS NULL OR o.seq < y.to_seq) ELSE y.since <= o.created_at AND (y.until IS NULL OR o.created_at < y.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', y.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'deadlines' AND x.id = o.deadline_id AND x.fld = 'job_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	  JOIN mail_subject_links y ON y.tenant_id = o.tenant_id AND y.tbl = 'jobs' AND y.id = x.val AND y.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN y.from_seq <= o.seq AND (y.to_seq IS NULL OR o.seq < y.to_seq) ELSE y.since <= o.created_at AND (y.until IS NULL OR o.created_at < y.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', x.val
	  FROM mail_subject_mails o
	  JOIN deadlines d ON d.tenant_id = o.tenant_id AND d.id = o.deadline_id
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'appliances' AND x.id = d.source_id AND x.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', y.val
	  FROM mail_subject_mails o
	  JOIN deadlines d ON d.tenant_id = o.tenant_id AND d.id = o.deadline_id
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'defects' AND x.id = d.source_id AND x.fld = 'installation_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	  JOIN mail_subject_links y ON y.tenant_id = o.tenant_id AND y.tbl = 'installations' AND y.id = x.val AND y.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN y.from_seq <= o.seq AND (y.to_seq IS NULL OR o.seq < y.to_seq) ELSE y.since <= o.created_at AND (y.until IS NULL OR o.created_at < y.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', y.val
	  FROM mail_subject_mails o
	  JOIN deadlines d ON d.tenant_id = o.tenant_id AND d.id = o.deadline_id
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'defects' AND x.id = d.source_id AND x.fld = 'job_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	  JOIN mail_subject_links y ON y.tenant_id = o.tenant_id AND y.tbl = 'jobs' AND y.id = x.val AND y.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN y.from_seq <= o.seq AND (y.to_seq IS NULL OR o.seq < y.to_seq) ELSE y.since <= o.created_at AND (y.until IS NULL OR o.created_at < y.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', x.val
	  FROM mail_subject_mails o
	  JOIN deadlines d ON d.tenant_id = o.tenant_id AND d.id = o.deadline_id
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'maintenance_contracts' AND x.id = d.source_id AND x.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', x.val
	  FROM mail_subject_mails o
	  JOIN deadlines d ON d.tenant_id = o.tenant_id AND d.id = o.deadline_id
	  JOIN mail_subject_lists l ON l.tenant_id = d.tenant_id AND l.contract_id = d.source_id AND (CASE WHEN o.seq IS NOT NULL THEN l.from_seq <= o.seq AND (l.to_seq IS NULL OR o.seq < l.to_seq) ELSE l.since <= o.created_at AND (l.until IS NULL OR o.created_at < l.until) END)
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'installations' AND x.id = l.installation_id AND x.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'customer', x.val
	  FROM mail_subject_mails o
	  JOIN mail_jobs mj ON mj.mail_id = o.id
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'jobs' AND x.id = mj.job_id AND x.fld = 'customer_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'site', x.val
	  FROM mail_subject_mails o
	  JOIN mail_jobs mj ON mj.mail_id = o.id
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'jobs' AND x.id = mj.job_id AND x.fld = 'site_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'customer', x.val
	  FROM mail_subject_mails o
	  JOIN mail_subject_links x ON x.tenant_id = o.tenant_id AND x.tbl = 'documents' AND x.id = o.document_id AND x.fld = 'customer_id' AND (CASE WHEN o.seq IS NOT NULL THEN x.from_seq <= o.seq AND (x.to_seq IS NULL OR o.seq < x.to_seq) ELSE x.since <= o.created_at AND (x.until IS NULL OR o.created_at < x.until) END)
	UNION ALL
	SELECT o.tenant_id, o.id, 'customer', r.customer_id
	  FROM mail_outbox o
	  JOIN deadlines d ON d.tenant_id = o.tenant_id AND d.kind = 'privacy.erasure_request' AND d.task_id = o.task_id
	  JOIN erasure_requests r ON r.tenant_id = d.tenant_id AND r.id = d.source_id
	UNION ALL
	SELECT o.tenant_id, o.id, 'customer',
	       coalesce((SELECT nullif(a.new_value, '')::uuid FROM audit_entries a
	                  WHERE a.tenant_id = o.tenant_id AND a.table_name = 'mail_outbox' AND a.record_id = o.id
	                    AND a.operation = 'insert' AND a.field = 'customer_id'
	                  ORDER BY a.sequence LIMIT 1),
	                CASE WHEN NOT EXISTS (SELECT 1 FROM audit_entries a
	                                       WHERE a.tenant_id = o.tenant_id AND a.table_name = 'mail_outbox'
	                                         AND a.record_id = o.id AND a.operation = 'update'
	                                         AND a.field = 'customer_id')
	                     THEN o.customer_id END)
	  FROM mail_outbox o
	UNION ALL
	SELECT o.tenant_id, o.id, 'customer', split_part(o.cause, ':', 3)::uuid
	  FROM mail_outbox o
	 WHERE o.kind::text = 'customer_reminder'
	   AND split_part(o.cause, ':', 3) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) AS s (tenant_id, mail_id, kind, record_id)
 WHERE s.record_id IS NOT NULL;--> statement-breakpoint
DROP TABLE mail_subject_links;--> statement-breakpoint
DROP TABLE mail_subject_lists;--> statement-breakpoint
DROP TABLE mail_subject_mails;--> statement-breakpoint
ALTER TABLE "tasks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sites" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deadlines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "installations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appliances" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "defects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "maintenance_contracts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appointments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "early_start_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "erasure_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail_outbox" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail_subjects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- The mails of a deletion: every mail that was about the deleted customer or
-- site when it was written, as `mail_subjects` holds it, and written before
-- the deletion, and a mail to the customer whenever it was written. Before
-- means before in the change log: a logged write waits for every other of
-- the business until it commits, so a mail written while the deletion ran
-- stands before or after all of it, and the time of either is only when its
-- transaction began. Without an entry of either there, their times decide.
-- The exceptions of 0177 stay for a task deleted by then, and for a deadline
-- where the order is not sure. Then every reminder to him from before 0136,
-- named by its cause alone, and the mails about the task of a request to
-- delete him. A mail about what was his and has moved since goes with him,
-- one about what came to him later does not (opengewerk#1215). With
-- erasures, only their own mails.
DROP FUNCTION IF EXISTS "erasure_mails"();--> statement-breakpoint
CREATE FUNCTION "erasure_mails"(p_erasures uuid[] DEFAULT NULL) RETURNS TABLE (erasure_id uuid, mail_id uuid)
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
	-- By hashing: right after many mails or deletions were written, the
	-- statistics still count a few, and nested loops would read the outbox
	-- once for every deletion. The places in the change log are read per row,
	-- through its index.
	SET enable_nestloop = off
AS $$
	WITH tenant AS (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid AS id),
	erased AS MATERIALIZED (
		SELECT e.id, e.kind::text AS kind, e.record_id, e.created_at,
		       (SELECT min(a.sequence) FROM public.audit_entries a
		         WHERE a.tenant_id = e.tenant_id AND a.table_name = 'erasures' AND a.record_id = e.id
		           AND a.operation = 'insert') AS place
		  FROM public.erasures e, tenant
		 WHERE e.tenant_id = tenant.id AND e.kind::text IN ('customer', 'site')
		   AND (p_erasures IS NULL OR e.id = ANY (p_erasures))
	),
	candidates AS MATERIALIZED (
		SELECT e.id AS erasure_id, e.kind, e.record_id, e.created_at AS erased_at, e.place AS erased_place,
		       o.id AS mail_id, o.created_at, o.customer_id, o.task_id, o.deadline_id, o.subject,
		       s.recalculated,
		       (SELECT min(a.sequence) FROM public.audit_entries a
		         WHERE a.tenant_id = o.tenant_id AND a.table_name = 'mail_outbox' AND a.record_id = o.id
		           AND a.operation = 'insert') AS place
		  FROM erased e
		  JOIN public.mail_subjects s ON s.kind = e.kind AND s.record_id = e.record_id
		  JOIN public.mail_outbox o ON o.tenant_id = s.tenant_id AND o.id = s.mail_id, tenant
		 WHERE s.tenant_id = tenant.id
	),
	-- The reminders from before 0136 that name a customer in their cause
	-- alone, read once: joined by an expression, the outbox would be read
	-- again for every deleted customer. Their kind as text: an update from
	-- before 0125 adds the value in the same transaction.
	reminders AS MATERIALIZED (
		SELECT o.id, split_part(o.cause, ':', 3) AS customer
		  FROM public.mail_outbox o, tenant
		 WHERE o.kind::text = 'customer_reminder' AND o.customer_id IS NULL AND o.tenant_id = tenant.id
	)
	SELECT c.erasure_id, c.mail_id
	  FROM candidates c
	 WHERE (c.kind = 'customer' AND c.customer_id = c.record_id)
	    OR (CASE WHEN c.place IS NOT NULL AND c.erased_place IS NOT NULL THEN c.place < c.erased_place
	             ELSE c.created_at <= c.erased_at END)
	    -- A mail about a task deleted by then: no mail is written for such a
	    -- task any more, but before #1173 a run that had read it could still
	    -- write one after the deletion.
	    OR EXISTS (SELECT 1 FROM public.tasks t
	                WHERE t.id = c.task_id AND t.deleted_at <= c.erased_at)
	    -- And as in 0177 one about a deadline there was by then, written up to
	    -- an hour after it, unless it says the deletion: only where its order
	    -- is not sure, a mail from before 0178 or one without its place. Whether
	    -- the deadline was there goes by its place in the log as well.
	    OR ((c.recalculated OR c.place IS NULL OR c.erased_place IS NULL)
	        AND c.deadline_id IS NOT NULL AND c.created_at < c.erased_at + interval '1 hour'
	        AND c.subject NOT LIKE '%, Gelöscht'
	        AND EXISTS (SELECT 1 FROM public.deadlines d
	                     WHERE d.id = c.deadline_id
	                       AND (SELECT CASE WHEN c.erased_place IS NOT NULL AND min(a.sequence) IS NOT NULL
	                                        THEN min(a.sequence) < c.erased_place
	                                        ELSE d.created_at <= c.erased_at END
	                              FROM public.audit_entries a
	                             WHERE a.tenant_id = d.tenant_id AND a.table_name = 'deadlines'
	                               AND a.record_id = d.id AND a.operation = 'insert')))
	UNION
	SELECT e.id, o.id
	  FROM erased e
	  JOIN public.erasure_requests r ON r.customer_id = e.record_id
	  JOIN public.deadlines d ON d.tenant_id = r.tenant_id AND d.source_id = r.id
	                         AND d.kind = 'privacy.erasure_request' AND d.task_id IS NOT NULL
	  JOIN public.mail_outbox o ON o.tenant_id = d.tenant_id AND o.task_id = d.task_id, tenant
	 WHERE e.kind = 'customer' AND r.tenant_id = tenant.id
	UNION
	-- A reminder to him from before 0136 names him in its cause alone,
	-- customer_reminder:<kind>:<customer>:..., read as its third part.
	SELECT e.id, r.id
	  FROM erased e
	  JOIN reminders r ON r.customer = e.record_id::text
	 WHERE e.kind = 'customer'
$$;
