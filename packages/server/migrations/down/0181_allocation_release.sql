-- Takes back 0181 (#330). A release gives a customer a credit, and one of a
-- reversed payment is part of what that payment did: while there is one, the
-- rollback stops, as the version before has no place for it. Which they are,
-- this shows:
--
--   select id, payment_id, correction_id from payment_allocations where kind = 'release';
--
-- Everything is one block, so that however the rollback runs its statements,
-- nothing changes when the check fails. Run as the superuser, like every
-- rollback.
DO $do$
DECLARE
	forced boolean := (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'public.payment_allocations'::regclass);
BEGIN
	IF forced THEN
		ALTER TABLE payment_allocations NO FORCE ROW LEVEL SECURITY;
	END IF;

	IF EXISTS (SELECT 1 FROM payment_allocations WHERE kind = 'release') THEN
		RAISE EXCEPTION 'Es gibt Freigaben aus Rechnungskorrekturen. Die Fassung davor kennt sie nicht, und ein Guthaben ginge verloren; die Rücknahme von 0181 bricht deshalb ab. Welche es sind, zeigt die Abfrage in der Rücknahme von 0181.';
	END IF;

	IF forced THEN
		ALTER TABLE payment_allocations FORCE ROW LEVEL SECURITY;
	END IF;

	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_kind_known";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_invoice_names_document";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_refund_without_split";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_release_names_correction";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_release_with_split";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_correction_in_tenant";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_returned_from_credit";
	ALTER TABLE "payment_allocations" DROP COLUMN "correction_id";
	ALTER TABLE "payment_allocations" DROP COLUMN "returned_split";
	ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_kind_known" CHECK ("payment_allocations"."kind" in ('invoice', 'refund'));
	ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_invoice_names_document" CHECK (("payment_allocations"."kind" = 'invoice') = ("payment_allocations"."document_id" is not null));
	ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_refund_without_split" CHECK ("payment_allocations"."kind" = 'invoice' or "payment_allocations"."split" is null);
	CREATE OR REPLACE FUNCTION "payment_allocation_stays_fixed"() RETURNS trigger
		LANGUAGE plpgsql
		SET search_path = pg_catalog, public, pg_temp
	AS $body$
	BEGIN
		IF (new.id, new.tenant_id, new.payment_id, new.kind, new.document_id, new.amount_cents,
			new.allocated_on, new.created_at, new.discount_cents, new.discount_split)
			IS DISTINCT FROM
			(old.id, old.tenant_id, old.payment_id, old.kind, old.document_id, old.amount_cents,
			old.allocated_on, old.created_at, old.discount_cents, old.discount_split)
			OR old.split IS NOT NULL
			OR new.split IS NULL
		THEN
			RAISE EXCEPTION 'Eine Zuordnung ändert sich nicht. Eine falsch erfasste Zahlung wird storniert.'
				USING ERRCODE = 'OG021';
		END IF;
	
		RETURN new;
	END;
	$body$;
END
$do$;
