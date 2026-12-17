-- A refund that stays when the cash book reverses its payment (#1318,
-- decided by Moritz on 17.12.2026): the money left the bank, and what was
-- paid back is a claim on the customer until a credit of his covers it.
--
-- **Kept**, `payments.refunds_kept`: set when a line of the cash book is
-- reversed whose payment paid back part of its credit; false for every other
-- payment, and only on a reversed one.
--
-- **Covered**, an allocation of the kind `claim`: a credit of the customer set
-- off against the claim, with `claim_payment_id` naming the reversed payment.
--
-- The foreign key is added with neither table under FORCE, as 0179 does: a
-- migration runs as the owner, and under FORCE PostgreSQL checks the key
-- against what the policies show. Every value is empty here, so nothing is
-- checked, but the next one may not be.
--
-- The application sets `refunds_kept` with the reversal, so it may update
-- it as it may `reversed_on` and `reversed_at` (0167).
--
-- `payment_stays_fixed` (0167) lets `refunds_kept` change only with the
-- reversal itself: a payment changes in no other way.
--
-- **Fits the version before it**: it writes no claim and keeps no refund,
-- and reads neither.
ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_kind_known";--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD COLUMN "claim_payment_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "refunds_kept" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_allocations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_claim_in_tenant" FOREIGN KEY ("tenant_id","claim_payment_id") REFERENCES "public"."payments"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_allocations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "payment_allocations_claim_idx" ON "payment_allocations" USING btree ("tenant_id","claim_payment_id");--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_claim_names_payment" CHECK (("payment_allocations"."kind" = 'claim') = ("payment_allocations"."claim_payment_id" is not null));--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_claim_without_split" CHECK ("payment_allocations"."kind" <> 'claim' or "payment_allocations"."split" is null);--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_kind_known" CHECK ("payment_allocations"."kind" in ('invoice', 'refund', 'release', 'reshare', 'claim'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_refunds_kept_reversed" CHECK (not "payments"."refunds_kept" or "payments"."reversed_at" is not null);--> statement-breakpoint
GRANT UPDATE ("refunds_kept") ON "payments" TO "opengewerk_app";--> statement-breakpoint
CREATE OR REPLACE FUNCTION "payment_stays_fixed"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	-- Without `document_id`, which 0168 takes away.
	IF (new.id, new.tenant_id, new.customer_id, new.amount_cents, new.received_on, new.account,
		new.created_at)
		IS DISTINCT FROM
		(old.id, old.tenant_id, old.customer_id, old.amount_cents, old.received_on, old.account,
		old.created_at)
	THEN
		RAISE EXCEPTION 'Eine Zahlung ändert sich nicht. Eine falsch erfasste wird storniert.'
			USING ERRCODE = 'OG021';
	END IF;

	IF new.journal IS DISTINCT FROM old.journal AND old.journal <> 'pending' THEN
		RAISE EXCEPTION 'Eine Zahlung wird nur einmal gebucht.' USING ERRCODE = 'OG021';
	END IF;

	IF (new.reversed_on, new.reversed_at) IS DISTINCT FROM (old.reversed_on, old.reversed_at)
		AND old.reversed_at IS NOT NULL
	THEN
		RAISE EXCEPTION 'Eine Zahlung wird nur einmal storniert.' USING ERRCODE = 'OG021';
	END IF;

	-- Whether a refund stays is said by the reversal, with it, once (#1318).
	IF new.refunds_kept IS DISTINCT FROM old.refunds_kept
		AND (old.reversed_at IS NOT NULL OR new.reversed_at IS NULL)
	THEN
		RAISE EXCEPTION 'Ob eine Rückzahlung stehen bleibt, sagt das Storno, mit ihm.' USING ERRCODE = 'OG021';
	END IF;

	RETURN new;
END;
$$;
