-- Takes back 0192 (#1318). The version before knows neither a kept refund
-- nor a claim: it would show the claim of a reversed payment as nothing and a
-- credit set off against one as credit still there. So the rollback stops
-- while there is either. Which they are, this shows:
--
--   select id, customer_id, reversed_on from payments where refunds_kept;
--   select id, payment_id, claim_payment_id from payment_allocations where kind = 'claim';
--
-- Everything is one block, so that nothing changes when the check fails. Run
-- as the superuser, like every rollback.
DO $$
DECLARE
	payments_forced boolean := (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'public.payments'::regclass);
	allocations_forced boolean := (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'public.payment_allocations'::regclass);
BEGIN
	IF payments_forced THEN
		ALTER TABLE payments NO FORCE ROW LEVEL SECURITY;
	END IF;

	IF allocations_forced THEN
		ALTER TABLE payment_allocations NO FORCE ROW LEVEL SECURITY;
	END IF;

	IF EXISTS (SELECT 1 FROM payments WHERE refunds_kept)
		OR EXISTS (SELECT 1 FROM payment_allocations WHERE kind = 'claim') THEN
		RAISE EXCEPTION 'Es gibt eine Rückzahlung, die nach einem Storno stehen blieb, oder eine damit verrechnete Forderung. Die Fassung davor kennt beides nicht; die Rücknahme von 0192 bricht deshalb ab. Welche es sind, zeigt die Abfrage in der Rücknahme von 0192.';
	END IF;

	IF allocations_forced THEN
		ALTER TABLE payment_allocations FORCE ROW LEVEL SECURITY;
	END IF;

	IF payments_forced THEN
		ALTER TABLE payments FORCE ROW LEVEL SECURITY;
	END IF;

	REVOKE UPDATE (refunds_kept) ON payments FROM opengewerk_app;
	ALTER TABLE payments DROP CONSTRAINT payments_refunds_kept_reversed;
	ALTER TABLE payment_allocations DROP CONSTRAINT payment_allocations_kind_known;
	ALTER TABLE payment_allocations DROP CONSTRAINT payment_allocations_claim_without_split;
	ALTER TABLE payment_allocations DROP CONSTRAINT payment_allocations_claim_names_payment;
	DROP INDEX payment_allocations_claim_idx;
	ALTER TABLE payment_allocations DROP CONSTRAINT payment_allocations_claim_in_tenant;
	ALTER TABLE payments DROP COLUMN refunds_kept;
	ALTER TABLE payment_allocations DROP COLUMN claim_payment_id;
	ALTER TABLE payment_allocations ADD CONSTRAINT payment_allocations_kind_known CHECK (kind in ('invoice', 'refund', 'release', 'reshare'));
END $$;
