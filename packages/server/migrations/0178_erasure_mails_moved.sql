-- The mails of a deletion include those about what was the customer's or the
-- site's when they were written and has moved since (opengewerk#1215): a site
-- given to another customer, a job, task, document or deadline moved to
-- another customer, or a task, job, installation, appliance, contract or
-- deadline moved to another site. The log keeps every move, the value it had
-- and when it changed; a mail written by then names the one it was moved from.
-- One written afterwards names the one it was moved to, and stays. The
-- deletion takes these mails as well (`emptyCustomer`, `emptySite`), and
-- finishing a deletion of before finds them.
--
-- The rest is 0177 as it was.
CREATE OR REPLACE FUNCTION "erasure_mails"() RETURNS TABLE (erasure_id uuid, mail_id uuid)
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
	WITH tenant AS (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid AS id),
	erased AS (
		SELECT e.id, e.kind::text AS kind, e.record_id, e.created_at
		  FROM public.erasures e, tenant
		 WHERE e.tenant_id = tenant.id AND e.kind::text IN ('customer', 'site')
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
	-- What moved away from a deleted customer or site before it was
	-- deleted, and when. The log of a move holds the key it had.
	moved AS (
		SELECT e.id AS erasure_id, e.kind, a.table_name, a.record_id, a.changed_at
		  FROM erased e
		  JOIN public.audit_entries a ON a.old_value = e.record_id::text, tenant
		 WHERE a.tenant_id = tenant.id AND a.operation = 'update'
		   AND a.changed_at <= e.created_at
		   AND ((e.kind = 'customer' AND a.field = 'customer_id'
		         AND a.table_name IN ('sites', 'jobs', 'tasks', 'documents', 'deadlines'))
		     OR (e.kind = 'site' AND a.field = 'site_id'
		         AND a.table_name IN ('tasks', 'jobs', 'deadlines', 'installations', 'appliances',
		                              'maintenance_contracts')))
	),
	-- The tasks and deadlines that hung on it then, through what moved.
	moved_tasks AS (
		SELECT m.erasure_id, t.id AS task_id, m.changed_at
		  FROM moved m
		  JOIN public.tasks t ON t.id = m.record_id
		 WHERE m.table_name = 'tasks'
		UNION
		SELECT m.erasure_id, t.id, m.changed_at
		  FROM moved m
		  JOIN public.tasks t ON t.job_id = m.record_id
		 WHERE m.table_name = 'jobs'
		UNION
		SELECT m.erasure_id, t.id, m.changed_at
		  FROM moved m
		  JOIN public.tasks t ON t.site_id = m.record_id
		 WHERE m.table_name = 'sites'
	),
	moved_deadlines AS (
		SELECT m.erasure_id, d.id AS deadline_id, m.changed_at
		  FROM moved m
		  JOIN public.deadlines d ON d.id = m.record_id
		 WHERE m.table_name = 'deadlines'
		UNION
		SELECT m.erasure_id, d.id, m.changed_at
		  FROM moved m
		  JOIN public.deadlines d ON d.job_id = m.record_id
		 WHERE m.table_name = 'jobs'
		UNION
		SELECT m.erasure_id, d.id, m.changed_at
		  FROM moved m
		  JOIN public.deadlines d ON d.document_id = m.record_id
		 WHERE m.table_name = 'documents'
		UNION
		SELECT m.erasure_id, d.id, m.changed_at
		  FROM moved m
		  JOIN public.deadlines d ON d.installation_id = m.record_id
		 WHERE m.table_name = 'installations'
		UNION
		SELECT m.erasure_id, d.id, m.changed_at
		  FROM moved m
		  JOIN public.deadlines d ON d.source_id = m.record_id
		 WHERE m.table_name IN ('appliances', 'maintenance_contracts')
	),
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
		-- What moved away, by a mail written while it still hung on the
		-- deleted customer or site.
		SELECT t.erasure_id, o.id
		  FROM moved_tasks t
		  JOIN public.mail_outbox o ON o.task_id = t.task_id AND o.created_at <= t.changed_at, tenant
		 WHERE o.tenant_id = tenant.id
		UNION
		SELECT d.erasure_id, o.id
		  FROM moved_deadlines d
		  JOIN public.mail_outbox o ON o.deadline_id = d.deadline_id AND o.created_at <= d.changed_at, tenant
		 WHERE o.tenant_id = tenant.id
		UNION
		SELECT m.erasure_id, o.id
		  FROM moved m
		  JOIN public.mail_outbox o ON o.job_id = m.record_id AND o.created_at <= m.changed_at, tenant
		 WHERE m.kind = 'customer' AND m.table_name = 'jobs' AND o.tenant_id = tenant.id
		UNION
		SELECT m.erasure_id, o.id
		  FROM moved m
		  JOIN public.appointments a ON a.job_id = m.record_id
		  JOIN public.mail_outbox o ON o.appointment_id = a.id AND o.created_at <= m.changed_at, tenant
		 WHERE m.kind = 'customer' AND m.table_name = 'jobs' AND o.tenant_id = tenant.id
		UNION
		SELECT m.erasure_id, o.id
		  FROM moved m
		  JOIN public.early_start_requests r ON r.job_id = m.record_id
		  JOIN public.mail_outbox o ON o.early_start_request_id = r.id AND o.created_at <= m.changed_at, tenant
		 WHERE m.kind = 'customer' AND m.table_name = 'jobs' AND o.tenant_id = tenant.id
		UNION
		SELECT m.erasure_id, o.id
		  FROM moved m
		  JOIN public.mail_outbox o ON o.document_id = m.record_id AND o.created_at <= m.changed_at, tenant
		 WHERE m.kind = 'customer' AND m.table_name = 'documents' AND o.tenant_id = tenant.id
	)
	SELECT p.erasure_id, p.mail_id FROM pairs p
$$;
