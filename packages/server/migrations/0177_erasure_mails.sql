-- The mails the deletions of customers and sites emptied, or should have, as
-- pairs of deletion and mail, found the way 0170 found them for the deletions
-- before it (#1171). 0170 finished only the deletions of somebody who still
-- led the business, since blacking out is for whoever leads and the log names
-- who did. The others stay until somebody who leads now finishes them in their
-- own name, under "Datenschutz" in the settings; this is how the office finds
-- what is left of them.
--
-- A task marked as deleted by the time of the deletion and a deadline there
-- before it, as 0170 takes them: a site outlives its customer, and what was
-- made or deleted there afterwards is not his. Every mail of such a task, as
-- 0170 takes them, one the run of mails wrote while the deletion ran included:
-- none is written for a deleted task later. A deadline outlives the deletion
-- as "Gelöscht" and may remind again, from what the deletion left, so of its
-- mails written after the deletion only one within the hour, which takes in
-- the run that crossed it and leaves the reminders of a later day, and none
-- whose subject already names the deadline as "Gelöscht", which a run that
-- crossed a deletion of today writes again once it is done. All
-- deletions at once, joined by sets: one pass per deletion over every mail of
-- the business grew with each deletion ever made. Of the business of the
-- transaction alone, and with the rights of whoever asks.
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
	)
	SELECT p.erasure_id, p.mail_id FROM pairs p
$$;
