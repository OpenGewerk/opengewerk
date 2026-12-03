-- Takes back 0174: the mark whether a protocol was written without the right
-- to see customers goes, and with it the trigger that sets it. The mark is no
-- record of anything, it only says who may see the protocol; the version
-- before this one does not know it.
DROP TRIGGER IF EXISTS "form_records_written_without_customers" ON "form_records";--> statement-breakpoint
DROP FUNCTION IF EXISTS "form_record_written_without_customers"();--> statement-breakpoint
ALTER TABLE "form_records" DROP COLUMN IF EXISTS "written_without_customers";
