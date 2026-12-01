-- The mails of customers and sites deleted before this release
-- (GHSA-vjv2-xvpr-pp34). A mail about a task due names the customer, his site
-- or his job and hangs on the task alone, a mail about a deadline at a site
-- names the site; the deletion left both in the outbox. From this release on
-- it empties them. Here the deletions done before are finished: their mails
-- are emptied, one still waiting is given up, and every value of them in the
-- log is blacked out, as the deletion does.
--
-- Only what a deletion emptied is taken: a task marked as deleted by the time
-- it was done, and a deadline there before it. A site outlives its customer,
-- and what was made or deleted there afterwards is not his.
--
-- Blacking out is for whoever leads the business, and the log names who did.
-- So every deletion is finished in the name of who did it, as the automatic
-- deletion goes in the name of who switched it on, and only while that person
-- still leads; a deletion of somebody who no longer does stays as it is.
--
-- An installation migrates as the owner of the tables, under FORCE, where the
-- statements would meet no row: the tables they touch go without FORCE for
-- the block, those that had it get it back right after.
DO $$
DECLARE
	touched constant text[] := ARRAY[
		'mail_outbox', 'tasks', 'jobs', 'sites', 'documents', 'deadlines', 'installations', 'appliances',
		'defects', 'maintenance_contracts', 'erasures', 'erasure_requests', 'memberships', 'tenant_roles',
		'audit_entries', 'audit_redactions'];
	reasons constant jsonb := jsonb_build_object(
		'customer', 'Gelöscht nach dem Löschkonzept: ein Kunde, mit dem nichts mehr läuft, oder einer, der um das Löschen gebeten hat.',
		'site', 'Gelöscht nach dem Löschkonzept: ein Objekt eines gelöschten Kunden mit seinen Anlagen, dreißig Jahre nach dem letzten Protokoll oder Auftrag dort.');
	forced text[];
	name text;
	line record;
	mails uuid[];
BEGIN
	SELECT coalesce(array_agg(c.relname::text), '{}') INTO forced
	  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
	 WHERE n.nspname = 'public' AND c.relforcerowsecurity AND c.relname = ANY (touched);

	FOREACH name IN ARRAY forced LOOP
		EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY', name);
	END LOOP;

	FOR line IN
		SELECT e.tenant_id, e.kind::text AS kind, e.record_id, e.created_by, e.created_at
		  FROM public.erasures e
		 WHERE e.kind::text IN ('customer', 'site')
		   AND EXISTS (
		     SELECT 1 FROM public.memberships m
		       JOIN public.tenant_roles r ON r.tenant_id = m.tenant_id AND r.key = ANY (m.roles) AND r.leads
		      WHERE m.tenant_id = e.tenant_id AND m.user_id = e.created_by AND m.blocked_at IS NULL
		        AND (m.last_day IS NULL OR m.last_day >= (now() AT TIME ZONE 'Europe/Berlin')::date))
		 ORDER BY e.tenant_id, e.created_at, e.id
	LOOP
		IF line.kind = 'customer' THEN
			-- The mails of its jobs and documents it emptied already, and those
			-- of its deadlines; a mail about one of them written while it ran
			-- came after it, and is taken here. The task of a request for
			-- deletion lost its customer with 0169; a mail written for it before
			-- names him.
			SELECT array_agg(o.id) INTO mails
			  FROM public.mail_outbox o
			 WHERE o.tenant_id = line.tenant_id
			   AND (o.task_id IN (
			         SELECT t.id FROM public.tasks t
			          WHERE t.tenant_id = line.tenant_id
			            AND t.deleted_at <= line.created_at
			            AND (t.customer_id = line.record_id
			              OR t.job_id IN (SELECT j.id FROM public.jobs j
			                               WHERE j.tenant_id = line.tenant_id AND j.customer_id = line.record_id)
			              OR t.site_id IN (SELECT s.id FROM public.sites s
			                                WHERE s.tenant_id = line.tenant_id AND s.customer_id = line.record_id)))
			     OR o.task_id IN (
			         SELECT d.task_id FROM public.deadlines d
			           JOIN public.erasure_requests r ON r.tenant_id = d.tenant_id AND r.id = d.source_id
			          WHERE d.tenant_id = line.tenant_id AND d.kind = 'privacy.erasure_request'
			            AND r.customer_id = line.record_id AND d.task_id IS NOT NULL)
			     OR o.deadline_id IN (
			         SELECT d.id FROM public.deadlines d
			          WHERE d.tenant_id = line.tenant_id AND d.created_at <= line.created_at
			            AND (d.customer_id = line.record_id
			              OR d.job_id IN (SELECT j.id FROM public.jobs j
			                               WHERE j.tenant_id = line.tenant_id AND j.customer_id = line.record_id)
			              OR d.document_id IN (SELECT c.id FROM public.documents c
			                                    WHERE c.tenant_id = line.tenant_id AND c.customer_id = line.record_id))));
		ELSE
			-- What the deletion of a site empties: its tasks and its deadlines.
			SELECT array_agg(o.id) INTO mails
			  FROM public.mail_outbox o
			 WHERE o.tenant_id = line.tenant_id
			   AND (o.task_id IN (
			         SELECT t.id FROM public.tasks t
			          WHERE t.tenant_id = line.tenant_id
			            AND t.deleted_at <= line.created_at
			            AND (t.site_id = line.record_id
			              OR t.job_id IN (SELECT j.id FROM public.jobs j
			                               WHERE j.tenant_id = line.tenant_id AND j.site_id = line.record_id)))
			     OR o.deadline_id IN (
			         SELECT d.id FROM public.deadlines d
			          WHERE d.tenant_id = line.tenant_id AND d.created_at <= line.created_at
			            AND (d.site_id = line.record_id
			              OR d.installation_id IN (SELECT i.id FROM public.installations i
			                                        WHERE i.tenant_id = line.tenant_id AND i.site_id = line.record_id)
			              OR d.job_id IN (SELECT j.id FROM public.jobs j
			                               WHERE j.tenant_id = line.tenant_id AND j.site_id = line.record_id)
			              OR d.source_id IN (SELECT a.id FROM public.appliances a
			                                  WHERE a.tenant_id = line.tenant_id AND a.site_id = line.record_id)
			              OR d.source_id IN (SELECT f.id FROM public.defects f
			                                  WHERE f.tenant_id = line.tenant_id
			                                    AND (f.installation_id IN (SELECT i.id FROM public.installations i
			                                                                WHERE i.tenant_id = line.tenant_id
			                                                                  AND i.site_id = line.record_id)
			                                      OR f.job_id IN (SELECT j.id FROM public.jobs j
			                                                       WHERE j.tenant_id = line.tenant_id
			                                                         AND j.site_id = line.record_id)))
			              OR d.source_id IN (SELECT c.id FROM public.maintenance_contracts c
			                                  WHERE c.tenant_id = line.tenant_id
			                                    AND (c.site_id = line.record_id
			                                      OR c.installation_ids && coalesce((
			                                           SELECT array_agg(i.id) FROM public.installations i
			                                            WHERE i.tenant_id = line.tenant_id
			                                              AND i.site_id = line.record_id), '{}'::uuid[]))))));
		END IF;

		CONTINUE WHEN mails IS NULL;

		PERFORM set_config('app.tenant_id', line.tenant_id::text, true);
		PERFORM set_config('app.user_id', line.created_by, true);
		PERFORM set_config('app.reason', reasons ->> line.kind, true);

		UPDATE public.mail_outbox
		   SET recipient_address = '', recipient_name = NULL, subject = '', body = '', attachment = NULL,
		       status = CASE WHEN status = 'pending' THEN 'failed' ELSE status END,
		       last_error = CASE WHEN status = 'pending'
		         THEN CASE WHEN line.kind = 'customer' THEN 'Kunde gelöscht' ELSE 'Objekt gelöscht' END
		         ELSE last_error END
		 WHERE id = ANY (mails)
		   AND (recipient_address <> '' OR recipient_name IS NOT NULL OR subject <> '' OR body <> ''
		     OR attachment IS NOT NULL OR status = 'pending');

		-- Every value of these mails in the log, the one just written included.
		INSERT INTO public.audit_redactions (tenant_id, entry_id, side, reason, redacted_by)
		SELECT a.tenant_id, a.id, s.side, reasons ->> line.kind, line.created_by
		  FROM public.audit_entries a
		 CROSS JOIN LATERAL (VALUES ('old', a.old_value IS NOT NULL), ('new', a.new_value IS NOT NULL))
		   AS s (side, filled)
		 WHERE a.tenant_id = line.tenant_id AND a.table_name = 'mail_outbox' AND a.record_id = ANY (mails)
		   AND s.filled;
	END LOOP;

	PERFORM set_config('app.tenant_id', '', true);
	PERFORM set_config('app.user_id', '', true);
	PERFORM set_config('app.reason', '', true);

	FOREACH name IN ARRAY forced LOOP
		EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', name);
	END LOOP;
END
$$;
