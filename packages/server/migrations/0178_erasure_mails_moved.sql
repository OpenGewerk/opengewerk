-- The mails of a deletion include those about what was the customer's or the
-- site's when they were written and has moved since (opengewerk#1215): a site
-- given to another customer, a job, task, document or deadline moved to
-- another customer, or a task, job, installation, appliance, defect, contract
-- or deadline moved to another site, one step or two (a task moved off a site
-- that went to another customer since). The log writes every field when a row
-- is made and each change after it, so it holds which key a field had from
-- when until when. A mail belongs to the deleted one where every link of its
-- way to him held when it was written; one written before a row came to him
-- or after it went names another, and stays. The deletion takes these mails
-- as well (`emptyCustomer`, `emptySite`), and finishing a deletion of before
-- finds them.
--
-- It takes the deletion to look for, or every one. What it costs is the
-- history and the links of the whole business either way, so a confirmation
-- asks once for all its lines. Its plan joins by hashing: the history and the
-- links are many rows without statistics, and joined in nested loops they
-- grew with every deletion ever made.
--
-- The rest is 0177 as it was.
DROP FUNCTION IF EXISTS "erasure_mails"();--> statement-breakpoint
CREATE FUNCTION "erasure_mails"(p_erasure uuid DEFAULT NULL) RETURNS TABLE (erasure_id uuid, mail_id uuid)
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
	SET enable_nestloop = off
AS $$
	WITH tenant AS (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid AS id),
	erased AS (
		SELECT e.id, e.kind::text AS kind, e.record_id, e.created_at
		  FROM public.erasures e, tenant
		 WHERE e.tenant_id = tenant.id AND e.kind::text IN ('customer', 'site')
		   AND (p_erasure IS NULL OR e.id = p_erasure)
	),
	-- Every customer a task deleted by now belongs to: its own, its job's, its site's.
	task_customers AS (
		SELECT t.id AS task_id, t.deleted_at, t.customer_id AS record_id
		  FROM public.tasks t, tenant
		 WHERE t.tenant_id = tenant.id AND t.deleted_at IS NOT NULL AND t.customer_id IS NOT NULL
		UNION
		SELECT t.id, t.deleted_at, j.customer_id
		  FROM public.tasks t
		  JOIN public.jobs j ON j.tenant_id = t.tenant_id AND j.id = t.job_id, tenant
		 WHERE t.tenant_id = tenant.id AND t.deleted_at IS NOT NULL
		UNION
		SELECT t.id, t.deleted_at, s.customer_id
		  FROM public.tasks t
		  JOIN public.sites s ON s.tenant_id = t.tenant_id AND s.id = t.site_id, tenant
		 WHERE t.tenant_id = tenant.id AND t.deleted_at IS NOT NULL
	),
	-- Every customer a deadline belongs to: its own, its job's, its document's.
	deadline_customers AS (
		SELECT d.id AS deadline_id, d.created_at, d.customer_id AS record_id
		  FROM public.deadlines d, tenant
		 WHERE d.tenant_id = tenant.id AND d.customer_id IS NOT NULL
		UNION
		SELECT d.id, d.created_at, j.customer_id
		  FROM public.deadlines d
		  JOIN public.jobs j ON j.tenant_id = d.tenant_id AND j.id = d.job_id, tenant
		 WHERE d.tenant_id = tenant.id
		UNION
		SELECT d.id, d.created_at, c.customer_id
		  FROM public.deadlines d
		  JOIN public.documents c ON c.tenant_id = d.tenant_id AND c.id = d.document_id, tenant
		 WHERE d.tenant_id = tenant.id
	),
	-- The task of the deadline of every request to delete a customer.
	request_tasks AS (
		SELECT d.task_id, r.customer_id AS record_id
		  FROM public.deadlines d
		  JOIN public.erasure_requests r ON r.tenant_id = d.tenant_id AND r.id = d.source_id, tenant
		 WHERE d.tenant_id = tenant.id AND d.kind = 'privacy.erasure_request' AND d.task_id IS NOT NULL
	),
	-- Every site a task deleted by now belongs to: its own, its job's.
	task_sites AS (
		SELECT t.id AS task_id, t.deleted_at, t.site_id AS record_id
		  FROM public.tasks t, tenant
		 WHERE t.tenant_id = tenant.id AND t.deleted_at IS NOT NULL AND t.site_id IS NOT NULL
		UNION
		SELECT t.id, t.deleted_at, j.site_id
		  FROM public.tasks t
		  JOIN public.jobs j ON j.tenant_id = t.tenant_id AND j.id = t.job_id, tenant
		 WHERE t.tenant_id = tenant.id AND t.deleted_at IS NOT NULL
	),
	-- Every site a deadline belongs to: its own, its installation's, its job's,
	-- the appliance, defect or maintenance contract it comes from.
	deadline_sites AS (
		SELECT d.id AS deadline_id, d.created_at, d.site_id AS record_id
		  FROM public.deadlines d, tenant
		 WHERE d.tenant_id = tenant.id AND d.site_id IS NOT NULL
		UNION
		SELECT d.id, d.created_at, i.site_id
		  FROM public.deadlines d
		  JOIN public.installations i ON i.tenant_id = d.tenant_id AND i.id = d.installation_id, tenant
		 WHERE d.tenant_id = tenant.id
		UNION
		SELECT d.id, d.created_at, j.site_id
		  FROM public.deadlines d
		  JOIN public.jobs j ON j.tenant_id = d.tenant_id AND j.id = d.job_id, tenant
		 WHERE d.tenant_id = tenant.id
		UNION
		SELECT d.id, d.created_at, a.site_id
		  FROM public.deadlines d
		  JOIN public.appliances a ON a.tenant_id = d.tenant_id AND a.id = d.source_id, tenant
		 WHERE d.tenant_id = tenant.id
		UNION
		SELECT d.id, d.created_at, i.site_id
		  FROM public.deadlines d
		  JOIN public.defects f ON f.tenant_id = d.tenant_id AND f.id = d.source_id
		  JOIN public.installations i ON i.tenant_id = f.tenant_id AND i.id = f.installation_id, tenant
		 WHERE d.tenant_id = tenant.id
		UNION
		SELECT d.id, d.created_at, j.site_id
		  FROM public.deadlines d
		  JOIN public.defects f ON f.tenant_id = d.tenant_id AND f.id = d.source_id
		  JOIN public.jobs j ON j.tenant_id = f.tenant_id AND j.id = f.job_id, tenant
		 WHERE d.tenant_id = tenant.id
		UNION
		SELECT d.id, d.created_at, c.site_id
		  FROM public.deadlines d
		  JOIN public.maintenance_contracts c ON c.tenant_id = d.tenant_id AND c.id = d.source_id, tenant
		 WHERE d.tenant_id = tenant.id
		UNION
		SELECT d.id, d.created_at, i.site_id
		  FROM public.deadlines d
		  JOIN public.maintenance_contracts c ON c.tenant_id = d.tenant_id AND c.id = d.source_id
		  CROSS JOIN LATERAL unnest(c.installation_ids) AS ci (id)
		  JOIN public.installations i ON i.tenant_id = c.tenant_id AND i.id = ci.id, tenant
		 WHERE d.tenant_id = tenant.id
	),
	-- Which key a field held, from when until when, for each field that ever
	-- changed (opengewerk#1215): the log writes every field when a row is
	-- made and every change after, so the entries of a field in order are its
	-- history. A field that never changed holds its value today for all time.
	moved_keys AS (
		SELECT DISTINCT a.table_name, a.record_id, a.field
		  FROM public.audit_entries a, tenant
		 WHERE a.tenant_id = tenant.id AND a.operation = 'update'
		   AND a.field IN ('customer_id', 'site_id', 'job_id', 'installation_id', 'document_id')
		   AND a.table_name IN ('sites', 'jobs', 'tasks', 'documents', 'deadlines', 'installations',
		                        'appliances', 'defects', 'maintenance_contracts')
	),
	-- Since when a value held: the latest time among the entries up to it in
	-- their order, so that a transaction that began earlier and wrote later
	-- cannot end the span of a value before it began.
	held AS (
		SELECT h.tbl, h.id, h.fld, h.val, h.since,
		       lead(h.since) OVER (PARTITION BY h.tbl, h.id, h.fld ORDER BY h.sequence) AS until
		  FROM (SELECT a.table_name AS tbl, a.record_id AS id, a.field AS fld, a.sequence,
		               nullif(a.new_value, '')::uuid AS val,
		               max(a.changed_at) OVER (PARTITION BY a.table_name, a.record_id, a.field
		                                       ORDER BY a.sequence) AS since
		          FROM public.audit_entries a
		          JOIN moved_keys k ON k.table_name = a.table_name AND k.record_id = a.record_id
		                           AND k.field = a.field, tenant
		         WHERE a.tenant_id = tenant.id AND a.operation IN ('insert', 'update')) h
	),
	today AS (
		SELECT 'tasks' AS tbl, t.id, 'customer_id' AS fld, t.customer_id AS val FROM public.tasks t, tenant WHERE t.tenant_id = tenant.id
		UNION ALL SELECT 'tasks', t.id, 'site_id', t.site_id FROM public.tasks t, tenant WHERE t.tenant_id = tenant.id
		UNION ALL SELECT 'tasks', t.id, 'job_id', t.job_id FROM public.tasks t, tenant WHERE t.tenant_id = tenant.id
		UNION ALL SELECT 'jobs', j.id, 'customer_id', j.customer_id FROM public.jobs j, tenant WHERE j.tenant_id = tenant.id
		UNION ALL SELECT 'jobs', j.id, 'site_id', j.site_id FROM public.jobs j, tenant WHERE j.tenant_id = tenant.id
		UNION ALL SELECT 'sites', s.id, 'customer_id', s.customer_id FROM public.sites s, tenant WHERE s.tenant_id = tenant.id
		UNION ALL SELECT 'documents', c.id, 'customer_id', c.customer_id FROM public.documents c, tenant WHERE c.tenant_id = tenant.id
		UNION ALL SELECT 'deadlines', d.id, 'customer_id', d.customer_id FROM public.deadlines d, tenant WHERE d.tenant_id = tenant.id
		UNION ALL SELECT 'deadlines', d.id, 'job_id', d.job_id FROM public.deadlines d, tenant WHERE d.tenant_id = tenant.id
		UNION ALL SELECT 'deadlines', d.id, 'document_id', d.document_id FROM public.deadlines d, tenant WHERE d.tenant_id = tenant.id
		UNION ALL SELECT 'deadlines', d.id, 'site_id', d.site_id FROM public.deadlines d, tenant WHERE d.tenant_id = tenant.id
		UNION ALL SELECT 'deadlines', d.id, 'installation_id', d.installation_id FROM public.deadlines d, tenant WHERE d.tenant_id = tenant.id
		UNION ALL SELECT 'installations', i.id, 'site_id', i.site_id FROM public.installations i, tenant WHERE i.tenant_id = tenant.id
		UNION ALL SELECT 'appliances', p.id, 'site_id', p.site_id FROM public.appliances p, tenant WHERE p.tenant_id = tenant.id
		UNION ALL SELECT 'defects', f.id, 'installation_id', f.installation_id FROM public.defects f, tenant WHERE f.tenant_id = tenant.id
		UNION ALL SELECT 'defects', f.id, 'job_id', f.job_id FROM public.defects f, tenant WHERE f.tenant_id = tenant.id
		UNION ALL SELECT 'maintenance_contracts', c.id, 'site_id', c.site_id FROM public.maintenance_contracts c, tenant WHERE c.tenant_id = tenant.id
	),
	-- A link from a row to a key, with the time it held: from the history for
	-- a field that changed, for all time otherwise. Only a path with at least
	-- one link that changed is new here; the rest the branches above find.
	link AS (
		SELECT h.tbl, h.id, h.fld, h.val, h.since, h.until, true AS moved
		  FROM held h WHERE h.val IS NOT NULL
		UNION ALL
		SELECT t.tbl, t.id, t.fld, t.val, NULL::timestamptz, NULL::timestamptz, false
		  FROM today t
		 WHERE t.val IS NOT NULL
		   AND NOT EXISTS (SELECT 1 FROM moved_keys k
		                    WHERE k.table_name = t.tbl AND k.record_id = t.id AND k.field = t.fld)
	),
	-- The tasks, deadlines, jobs and documents that were the deleted
	-- customer's or at the deleted site, with the time they were, through at
	-- least one link that changed.
	owned AS (
		-- Of a customer: his own, through his job, through his site.
		SELECT e.id AS erasure_id, e.created_at AS erased_at, x.tbl, x.id,
		       x.since AS since1, x.until AS until1, NULL::timestamptz AS since2, NULL::timestamptz AS until2,
		       x.moved AS moved
		  FROM erased e
		  JOIN link x ON x.fld = 'customer_id' AND x.val = e.record_id
		                 AND x.tbl IN ('tasks', 'deadlines', 'jobs', 'documents')
		 WHERE e.kind = 'customer'
		UNION ALL
		SELECT e.id, e.created_at, x.tbl, x.id, x.since, x.until, y.since, y.until, x.moved OR y.moved
		  FROM erased e
		  JOIN link y ON y.tbl = 'jobs' AND y.fld = 'customer_id' AND y.val = e.record_id
		  JOIN link x ON x.fld = 'job_id' AND x.val = y.id AND x.tbl IN ('tasks', 'deadlines')
		 WHERE e.kind = 'customer'
		UNION ALL
		SELECT e.id, e.created_at, x.tbl, x.id, x.since, x.until, y.since, y.until, x.moved OR y.moved
		  FROM erased e
		  JOIN link y ON y.tbl = 'sites' AND y.fld = 'customer_id' AND y.val = e.record_id
		  JOIN link x ON x.tbl = 'tasks' AND x.fld = 'site_id' AND x.val = y.id
		 WHERE e.kind = 'customer'
		UNION ALL
		SELECT e.id, e.created_at, x.tbl, x.id, x.since, x.until, y.since, y.until, x.moved OR y.moved
		  FROM erased e
		  JOIN link y ON y.tbl = 'documents' AND y.fld = 'customer_id' AND y.val = e.record_id
		  JOIN link x ON x.tbl = 'deadlines' AND x.fld = 'document_id' AND x.val = y.id
		 WHERE e.kind = 'customer'
		UNION ALL
		-- Of a site: what is there, through its job, through its installation,
		-- appliance or contract, a contract through an installation it lists,
		-- and a defect through its installation or job.
		SELECT e.id, e.created_at, x.tbl, x.id, x.since, x.until, NULL, NULL, x.moved
		  FROM erased e
		  JOIN link x ON x.fld = 'site_id' AND x.val = e.record_id AND x.tbl IN ('tasks', 'deadlines')
		 WHERE e.kind = 'site'
		UNION ALL
		SELECT e.id, e.created_at, x.tbl, x.id, x.since, x.until, y.since, y.until, x.moved OR y.moved
		  FROM erased e
		  JOIN link y ON y.tbl = 'jobs' AND y.fld = 'site_id' AND y.val = e.record_id
		  JOIN link x ON x.fld = 'job_id' AND x.val = y.id AND x.tbl IN ('tasks', 'deadlines')
		 WHERE e.kind = 'site'
		UNION ALL
		SELECT e.id, e.created_at, x.tbl, x.id, x.since, x.until, y.since, y.until, x.moved OR y.moved
		  FROM erased e
		  JOIN link y ON y.tbl = 'installations' AND y.fld = 'site_id' AND y.val = e.record_id
		  JOIN link x ON x.tbl = 'deadlines' AND x.fld = 'installation_id' AND x.val = y.id
		 WHERE e.kind = 'site'
		UNION ALL
		SELECT e.id, e.created_at, 'deadlines', d.id, y.since, y.until, NULL, NULL, y.moved
		  FROM erased e
		  JOIN link y ON y.tbl IN ('appliances', 'maintenance_contracts') AND y.fld = 'site_id'
		                 AND y.val = e.record_id
		  JOIN public.deadlines d ON d.source_id = y.id
		 WHERE e.kind = 'site'
		UNION ALL
		SELECT e.id, e.created_at, 'deadlines', d.id, y.since, y.until, NULL, NULL, y.moved
		  FROM erased e
		  JOIN link y ON y.tbl = 'installations' AND y.fld = 'site_id' AND y.val = e.record_id
		  JOIN (SELECT c.id AS contract_id, ci.id AS installation_id
		          FROM public.maintenance_contracts c
		         CROSS JOIN LATERAL unnest(c.installation_ids) AS ci (id)) c ON c.installation_id = y.id
		  JOIN public.deadlines d ON d.source_id = c.contract_id
		 WHERE e.kind = 'site'
		UNION ALL
		SELECT e.id, e.created_at, 'deadlines', d.id, f.since, f.until, y.since, y.until, f.moved OR y.moved
		  FROM erased e
		  JOIN link y ON y.tbl IN ('installations', 'jobs') AND y.fld = 'site_id' AND y.val = e.record_id
		  JOIN link f ON f.tbl = 'defects' AND f.fld IN ('installation_id', 'job_id') AND f.val = y.id
		                 AND (f.fld = 'installation_id') = (y.tbl = 'installations')
		  JOIN public.deadlines d ON d.source_id = f.id
		 WHERE e.kind = 'site'
	),
	moved_owned AS (SELECT * FROM owned WHERE moved),
	pairs AS (
		SELECT e.id AS erasure_id, o.id AS mail_id
		  FROM erased e
		  JOIN task_customers t ON t.record_id = e.record_id AND t.deleted_at <= e.created_at
		  JOIN public.mail_outbox o ON o.task_id = t.task_id, tenant
		 WHERE e.kind = 'customer' AND o.tenant_id = tenant.id
		UNION
		SELECT e.id, o.id
		  FROM erased e
		  JOIN request_tasks r ON r.record_id = e.record_id
		  JOIN public.mail_outbox o ON o.task_id = r.task_id, tenant
		 WHERE e.kind = 'customer' AND o.tenant_id = tenant.id
		UNION
		SELECT e.id, o.id
		  FROM erased e
		  JOIN deadline_customers d ON d.record_id = e.record_id AND d.created_at <= e.created_at
		  JOIN public.mail_outbox o ON o.deadline_id = d.deadline_id
		                         AND (o.created_at <= e.created_at
		                           OR (o.created_at < e.created_at + interval '1 hour'
		                               AND o.subject NOT LIKE '%, Gelöscht')), tenant
		 WHERE e.kind = 'customer' AND o.tenant_id = tenant.id
		UNION
		-- Every mail to the customer, by him, his documents, his jobs and their
		-- appointments and early starts: the deletion empties them, and the
		-- answer of a mail server that refused one names his address
		-- (opengewerk#1214). One about a document or job of his written after
		-- the deletion went to somebody else.
		SELECT e.id, o.id
		  FROM erased e
		  JOIN public.mail_outbox o ON o.customer_id = e.record_id, tenant
		 WHERE e.kind = 'customer' AND o.tenant_id = tenant.id
		UNION
		-- A reminder to him from before 0136 names him in its cause alone,
		-- customer_reminder:<kind>:<customer>:..., as the deletion finds it; read
		-- as its third part, so that it joins by sets as well. Its kind as text:
		-- an update from before 0125 adds the value in the same transaction.
		SELECT e.id, o.id
		  FROM erased e
		  JOIN public.mail_outbox o ON o.kind::text = 'customer_reminder' AND o.customer_id IS NULL
		                         AND split_part(o.cause, ':', 3) = e.record_id::text, tenant
		 WHERE e.kind = 'customer' AND o.tenant_id = tenant.id
		UNION
		SELECT e.id, o.id
		  FROM erased e
		  JOIN public.documents c ON c.customer_id = e.record_id
		  JOIN public.mail_outbox o ON o.tenant_id = c.tenant_id AND o.document_id = c.id
		                         AND o.created_at <= e.created_at, tenant
		 WHERE e.kind = 'customer' AND c.tenant_id = tenant.id
		UNION
		SELECT e.id, o.id
		  FROM erased e
		  JOIN public.jobs j ON j.customer_id = e.record_id
		  JOIN public.mail_outbox o ON o.tenant_id = j.tenant_id AND o.job_id = j.id
		                         AND o.created_at <= e.created_at, tenant
		 WHERE e.kind = 'customer' AND j.tenant_id = tenant.id
		UNION
		-- A confirmation of an appointment or of an early start names the job
		-- only through them, as the deletion finds them.
		SELECT e.id, o.id
		  FROM erased e
		  JOIN public.jobs j ON j.customer_id = e.record_id
		  JOIN public.appointments a ON a.tenant_id = j.tenant_id AND a.job_id = j.id
		  JOIN public.mail_outbox o ON o.tenant_id = a.tenant_id AND o.appointment_id = a.id
		                         AND o.created_at <= e.created_at, tenant
		 WHERE e.kind = 'customer' AND j.tenant_id = tenant.id
		UNION
		SELECT e.id, o.id
		  FROM erased e
		  JOIN public.jobs j ON j.customer_id = e.record_id
		  JOIN public.early_start_requests r ON r.tenant_id = j.tenant_id AND r.job_id = j.id
		  JOIN public.mail_outbox o ON o.tenant_id = r.tenant_id AND o.early_start_request_id = r.id
		                         AND o.created_at <= e.created_at, tenant
		 WHERE e.kind = 'customer' AND j.tenant_id = tenant.id
		UNION
		SELECT e.id, o.id
		  FROM erased e
		  JOIN task_sites t ON t.record_id = e.record_id AND t.deleted_at <= e.created_at
		  JOIN public.mail_outbox o ON o.task_id = t.task_id, tenant
		 WHERE e.kind = 'site' AND o.tenant_id = tenant.id
		UNION
		SELECT e.id, o.id
		  FROM erased e
		  JOIN deadline_sites d ON d.record_id = e.record_id AND d.created_at <= e.created_at
		  JOIN public.mail_outbox o ON o.deadline_id = d.deadline_id
		                         AND (o.created_at <= e.created_at
		                           OR (o.created_at < e.created_at + interval '1 hour'
		                               AND o.subject NOT LIKE '%, Gelöscht')), tenant
		 WHERE e.kind = 'site' AND o.tenant_id = tenant.id
		UNION
		-- What was the deleted one's through a link that changed since, by a
		-- mail written while every link held and before the deletion: one
		-- written before the row came to him or after it went names another.
		SELECT w.erasure_id, o.id
		  FROM moved_owned w
		  JOIN public.mail_outbox o ON w.tbl = 'tasks' AND o.task_id = w.id, tenant
		 WHERE o.tenant_id = tenant.id AND o.created_at <= w.erased_at
		   AND o.created_at >= coalesce(w.since1, '-infinity') AND o.created_at < coalesce(w.until1, 'infinity')
		   AND o.created_at >= coalesce(w.since2, '-infinity') AND o.created_at < coalesce(w.until2, 'infinity')
		UNION
		SELECT w.erasure_id, o.id
		  FROM moved_owned w
		  JOIN public.mail_outbox o ON w.tbl = 'deadlines' AND o.deadline_id = w.id, tenant
		 WHERE o.tenant_id = tenant.id AND o.created_at <= w.erased_at
		   AND o.created_at >= coalesce(w.since1, '-infinity') AND o.created_at < coalesce(w.until1, 'infinity')
		   AND o.created_at >= coalesce(w.since2, '-infinity') AND o.created_at < coalesce(w.until2, 'infinity')
		UNION
		SELECT w.erasure_id, o.id
		  FROM moved_owned w
		  JOIN public.mail_outbox o ON w.tbl = 'jobs' AND o.job_id = w.id, tenant
		 WHERE o.tenant_id = tenant.id AND o.created_at <= w.erased_at
		   AND o.created_at >= coalesce(w.since1, '-infinity') AND o.created_at < coalesce(w.until1, 'infinity')
		   AND o.created_at >= coalesce(w.since2, '-infinity') AND o.created_at < coalesce(w.until2, 'infinity')
		UNION
		SELECT w.erasure_id, o.id
		  FROM moved_owned w
		  JOIN public.mail_outbox o ON w.tbl = 'documents' AND o.document_id = w.id, tenant
		 WHERE o.tenant_id = tenant.id AND o.created_at <= w.erased_at
		   AND o.created_at >= coalesce(w.since1, '-infinity') AND o.created_at < coalesce(w.until1, 'infinity')
		   AND o.created_at >= coalesce(w.since2, '-infinity') AND o.created_at < coalesce(w.until2, 'infinity')
		UNION
		-- An appointment or early start stays with its job, so its mail goes
		-- with the job as it was then.
		SELECT w.erasure_id, o.id
		  FROM moved_owned w
		  JOIN public.appointments a ON w.tbl = 'jobs' AND a.job_id = w.id
		  JOIN public.mail_outbox o ON o.appointment_id = a.id, tenant
		 WHERE o.tenant_id = tenant.id AND o.created_at <= w.erased_at
		   AND o.created_at >= coalesce(w.since1, '-infinity') AND o.created_at < coalesce(w.until1, 'infinity')
		UNION
		SELECT w.erasure_id, o.id
		  FROM moved_owned w
		  JOIN public.early_start_requests r ON w.tbl = 'jobs' AND r.job_id = w.id
		  JOIN public.mail_outbox o ON o.early_start_request_id = r.id, tenant
		 WHERE o.tenant_id = tenant.id AND o.created_at <= w.erased_at
		   AND o.created_at >= coalesce(w.since1, '-infinity') AND o.created_at < coalesce(w.until1, 'infinity')
	)
	SELECT p.erasure_id, p.mail_id FROM pairs p
$$;
