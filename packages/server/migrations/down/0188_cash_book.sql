-- Takes back 0188 (#336): the cash book and the notes of cash from the site.
--
-- What it costs an installation that runs it: every line of the cash book,
-- which is a record the business has to keep, and every note of money still
-- with a technician. The rollback therefore stops while there is a single
-- line or note, and while a payment is on the cash account or in transit,
-- which the version before does not know.
--
-- Run as the superuser, like every rollback. The audit log keeps its entries
-- about the tables, the same choice as in every earlier rollback.
DO $$
BEGIN
	ALTER TABLE payments NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "cash_entries") OR EXISTS (SELECT 1 FROM "cash_notes")
	   OR EXISTS (SELECT 1 FROM payments WHERE account <> 'bank') THEN
		RAISE EXCEPTION 'Es gibt Zeilen im Kassenbuch, Vermerke über Bargeld oder Zahlungen in bar. Sie stehen nirgends sonst; die Rücknahme von 0188 bricht ab, damit keine verloren geht.';
	END IF;

	ALTER TABLE payments FORCE ROW LEVEL SECURITY;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "cash_entries_stay" ON "cash_entries";--> statement-breakpoint
DROP TRIGGER IF EXISTS "cash_notes_as_noted" ON "cash_notes";--> statement-breakpoint
DROP TRIGGER IF EXISTS "cash_notes_record_author" ON "cash_notes";--> statement-breakpoint
DROP TRIGGER IF EXISTS "cash_entries_record_author" ON "cash_entries";--> statement-breakpoint
DROP TRIGGER IF EXISTS "stamp_sync_columns" ON "cash_notes";--> statement-breakpoint
DROP TRIGGER IF EXISTS "audit_changes" ON "cash_notes";--> statement-breakpoint
DROP TRIGGER IF EXISTS "audit_changes" ON "cash_entries";--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "cash_entries";--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "cash_notes";--> statement-breakpoint
DROP TABLE IF EXISTS "cash_entries";--> statement-breakpoint
DROP TABLE IF EXISTS "cash_notes";--> statement-breakpoint
DROP FUNCTION IF EXISTS "cash_entries_stay"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "cash_note_as_noted"();--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_account_known";--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_account_known" CHECK ("payments"."account" in ('bank'));
