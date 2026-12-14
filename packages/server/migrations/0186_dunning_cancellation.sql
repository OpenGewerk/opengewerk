-- The cancellation of a reminder (#1261): a document of the kind
-- `dunning_cancellation`, made in one step out of the issued reminder it takes
-- back, with the next number of the reminders. It turns round what the
-- reminder asked for on top of its invoices, its booking is reversed, and the
-- reminder is `cancelled` from then on. PostgreSQL cannot take the enum value
-- back, so the rollback leaves it; IF NOT EXISTS lets the migration run again
-- after that.
ALTER TYPE "public"."document_kind" ADD VALUE IF NOT EXISTS 'dunning_cancellation';--> statement-breakpoint
-- Made by the route that cancels a reminder, under the mark `app.cancelling`
-- it sets for its own transaction, as a cancellation invoice is (0016):
-- created by hand or through the sync, or turned into one from another
-- draft, it would cancel something else than it claims to. The kind is
-- compared as text: the value is new in this transaction.
CREATE FUNCTION "reminder_cancellation_only_from_its_reminder"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF (tg_op = 'INSERT' OR old.kind::text IS DISTINCT FROM new.kind::text)
	   AND current_setting('app.cancelling', true) IS DISTINCT FROM 'on' THEN
		RAISE EXCEPTION 'Ein Storno einer Mahnung entsteht nur aus der Mahnung, die es aufhebt, und nie von Hand.'
			USING ERRCODE = 'OG001';
	END IF;

	RETURN new;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "documents_reminder_cancellation_only_from_its_reminder"
	BEFORE INSERT OR UPDATE OF "kind" ON "documents"
	FOR EACH ROW WHEN (new.kind::text = 'dunning_cancellation')
	EXECUTE FUNCTION "reminder_cancellation_only_from_its_reminder"();--> statement-breakpoint
-- No lines on it either: what it takes back is in its content, as on the
-- reminder (0185).
CREATE OR REPLACE FUNCTION "document_lines_not_on_dunning_notice"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF EXISTS (SELECT 1 FROM public.documents d
	            WHERE d.tenant_id = new.tenant_id AND d.id = new.document_id
	              AND d.kind::text IN ('dunning_notice', 'dunning_cancellation')) THEN
		RAISE EXCEPTION 'Eine Mahnung und ihr Storno haben keine Positionen; was sie verlangen, sagt das Mahnwesen.'
			USING ERRCODE = 'OG023';
	END IF;

	RETURN new;
END;
$$;
