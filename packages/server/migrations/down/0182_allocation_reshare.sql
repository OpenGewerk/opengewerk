-- Takes back 0182 (#1236). A reshare moves what a payment paid between the
-- rates of an invoice, and the version before has no place for it: while
-- there is one, the rollback stops. Which they are, this shows:
--
--   select id, payment_id, correction_id from payment_allocations where kind = 'reshare';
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

	IF EXISTS (SELECT 1 FROM payment_allocations WHERE kind = 'reshare') THEN
		RAISE EXCEPTION 'Es gibt Umverteilungen nach Rechnungskorrekturen. Die Fassung davor kennt sie nicht, und die Anteile je Steuersatz stimmten danach nicht mehr; die Rücknahme von 0182 bricht deshalb ab. Welche es sind, zeigt die Abfrage in der Rücknahme von 0182.';
	END IF;

	IF forced THEN
		ALTER TABLE payment_allocations FORCE ROW LEVEL SECURITY;
	END IF;

	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_amount_positive";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_kind_known";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_invoice_names_document";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_release_names_correction";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_release_with_split";
	ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_returned_from_credit";
	ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_amount_positive" CHECK ("payment_allocations"."amount_cents" > 0);
	ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_kind_known" CHECK ("payment_allocations"."kind" in ('invoice', 'refund', 'release'));
	ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_invoice_names_document" CHECK (("payment_allocations"."kind" in ('invoice', 'release')) = ("payment_allocations"."document_id" is not null));
	ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_release_names_correction" CHECK (("payment_allocations"."kind" = 'release') = ("payment_allocations"."correction_id" is not null));
	ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_release_with_split" CHECK ("payment_allocations"."kind" <> 'release' or "payment_allocations"."split" is not null);
	ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_returned_from_credit" CHECK ("payment_allocations"."kind" <> 'release' or "payment_allocations"."returned_split" is null);
END
$do$;
