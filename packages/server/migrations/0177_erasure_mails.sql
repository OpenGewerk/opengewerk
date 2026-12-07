-- The mails a deletion of a customer or a site emptied, or should have, found
-- the way 0170 found them for the deletions before it (#1171). 0170 finished
-- only the deletions of somebody who still led the business, since blacking
-- out is for whoever leads and the log names who did. The others stay until
-- somebody who leads now finishes them in their own name, under "Datenschutz"
-- in the settings; this is how the office finds what is left of them.
--
-- A task marked as deleted by the time of the deletion and a deadline there
-- before it, as 0170 takes them: a site outlives its customer, and what was
-- made or deleted there afterwards is not his. Of the business of the
-- transaction alone, and with the rights of whoever asks.
CREATE OR REPLACE FUNCTION "erasure_mails"(p_kind text, p_record uuid, p_at timestamptz) RETURNS SETOF uuid
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
	WITH tenant AS (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid AS id)
	SELECT o.id
	  FROM public.mail_outbox o, tenant
	 WHERE o.tenant_id = tenant.id
	   AND p_kind = 'customer'
	   AND (o.task_id IN (
	         SELECT t.id FROM public.tasks t
	          WHERE t.tenant_id = tenant.id
	            AND t.deleted_at <= p_at
	            AND (t.customer_id = p_record
	              OR t.job_id IN (SELECT j.id FROM public.jobs j
	                               WHERE j.tenant_id = tenant.id AND j.customer_id = p_record)
	              OR t.site_id IN (SELECT s.id FROM public.sites s
	                                WHERE s.tenant_id = tenant.id AND s.customer_id = p_record)))
	     OR o.task_id IN (
	         SELECT d.task_id FROM public.deadlines d
	           JOIN public.erasure_requests r ON r.tenant_id = d.tenant_id AND r.id = d.source_id
	          WHERE d.tenant_id = tenant.id AND d.kind = 'privacy.erasure_request'
	            AND r.customer_id = p_record AND d.task_id IS NOT NULL)
	     OR o.deadline_id IN (
	         SELECT d.id FROM public.deadlines d
	          WHERE d.tenant_id = tenant.id AND d.created_at <= p_at
	            AND (d.customer_id = p_record
	              OR d.job_id IN (SELECT j.id FROM public.jobs j
	                               WHERE j.tenant_id = tenant.id AND j.customer_id = p_record)
	              OR d.document_id IN (SELECT c.id FROM public.documents c
	                                    WHERE c.tenant_id = tenant.id AND c.customer_id = p_record))))
	UNION
	SELECT o.id
	  FROM public.mail_outbox o, tenant
	 WHERE o.tenant_id = tenant.id
	   AND p_kind = 'site'
	   AND (o.task_id IN (
	         SELECT t.id FROM public.tasks t
	          WHERE t.tenant_id = tenant.id
	            AND t.deleted_at <= p_at
	            AND (t.site_id = p_record
	              OR t.job_id IN (SELECT j.id FROM public.jobs j
	                               WHERE j.tenant_id = tenant.id AND j.site_id = p_record)))
	     OR o.deadline_id IN (
	         SELECT d.id FROM public.deadlines d
	          WHERE d.tenant_id = tenant.id AND d.created_at <= p_at
	            AND (d.site_id = p_record
	              OR d.installation_id IN (SELECT i.id FROM public.installations i
	                                        WHERE i.tenant_id = tenant.id AND i.site_id = p_record)
	              OR d.job_id IN (SELECT j.id FROM public.jobs j
	                               WHERE j.tenant_id = tenant.id AND j.site_id = p_record)
	              OR d.source_id IN (SELECT a.id FROM public.appliances a
	                                  WHERE a.tenant_id = tenant.id AND a.site_id = p_record)
	              OR d.source_id IN (SELECT f.id FROM public.defects f
	                                  WHERE f.tenant_id = tenant.id
	                                    AND (f.installation_id IN (SELECT i.id FROM public.installations i
	                                                                WHERE i.tenant_id = tenant.id
	                                                                  AND i.site_id = p_record)
	                                      OR f.job_id IN (SELECT j.id FROM public.jobs j
	                                                       WHERE j.tenant_id = tenant.id
	                                                         AND j.site_id = p_record)))
	              OR d.source_id IN (SELECT c.id FROM public.maintenance_contracts c
	                                  WHERE c.tenant_id = tenant.id
	                                    AND (c.site_id = p_record
	                                      OR c.installation_ids && coalesce((
	                                           SELECT array_agg(i.id) FROM public.installations i
	                                            WHERE i.tenant_id = tenant.id
	                                              AND i.site_id = p_record), '{}'::uuid[]))))))
$$;
