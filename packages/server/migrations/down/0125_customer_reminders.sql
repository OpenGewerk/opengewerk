-- Takes back 0125 (#316). The ground of a customer for reminders is a record
-- the business keeps, a consent above all, and a reminder that went out and
-- a snippet for it are records as well: while there is one, this rollback
-- stops. The switch goes with its rows, and the values of mail_kind,
-- tenant_parameter_key and mail_occasion with it.

DO $$
BEGIN
	ALTER TABLE customers NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE mail_outbox NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE text_snippets NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM customers WHERE reminder_ground IS NOT NULL)
		OR EXISTS (SELECT 1 FROM mail_outbox WHERE kind = 'customer_reminder')
		OR EXISTS (SELECT 1 FROM text_snippets WHERE mail_occasion = 'due_reminder') THEN
		RAISE EXCEPTION 'Es gibt schon Grundlagen für Erinnerungen an Kunden, verschickte Erinnerungen oder einen Text dafür. Die Rücknahme von 0125 würde sie löschen und bricht deshalb ab.';
	END IF;

	ALTER TABLE customers FORCE ROW LEVEL SECURITY;
	ALTER TABLE mail_outbox FORCE ROW LEVEL SECURITY;
	ALTER TABLE text_snippets FORCE ROW LEVEL SECURITY;
END
$$;

ALTER TABLE "customers" DROP CONSTRAINT "customers_reminder_ground_on";
ALTER TABLE "customers" DROP COLUMN "reminder_ground_on";
ALTER TABLE "customers" DROP COLUMN "reminder_ground";
DROP TYPE "public"."reminder_ground";

-- The types are made anew without what 0125 added, and go to the owner of the
-- tables: the next update adds it again as that owner (#1525). What later
-- rollbacks left goes as well, settings and the mails about an infected file
-- (0189): the types do not know their values any more.
ALTER TYPE "public"."mail_kind" RENAME TO "mail_kind_before";
CREATE TYPE "public"."mail_kind" AS ENUM('task_due', 'document', 'invitation', 'deadline_due', 'passkey_added', 'job_instructions', 'appointment_confirmation', 'job_received');
ALTER TABLE "mail_outbox" NO FORCE ROW LEVEL SECURITY;
SELECT set_config('app.reason', 'migration', true);
DELETE FROM "mail_outbox" WHERE "kind"::text <> ALL (enum_range(NULL::"public"."mail_kind")::text[]);
SELECT set_config('app.reason', '', true);
ALTER TABLE "mail_outbox" FORCE ROW LEVEL SECURITY;
ALTER TABLE "mail_outbox" ALTER COLUMN "kind" TYPE "public"."mail_kind" USING "kind"::text::"public"."mail_kind";
DROP TYPE "public"."mail_kind_before";
ALTER TYPE "public"."mail_occasion" RENAME TO "mail_occasion_before";
CREATE TYPE "public"."mail_occasion" AS ENUM('appointment_arranged', 'appointment_moved', 'appointment_cancelled', 'job_received');
ALTER TABLE "text_snippets" ALTER COLUMN "mail_occasion" TYPE "public"."mail_occasion" USING "mail_occasion"::text::"public"."mail_occasion";
DROP TYPE "public"."mail_occasion_before";
ALTER TYPE "public"."tenant_parameter_key" RENAME TO "tenant_parameter_key_before";
CREATE TYPE "public"."tenant_parameter_key" AS ENUM('small_business.claimed', 'invoice.payment_term_days', 'e_invoice.transition_claimed', 'cash_accounting.permitted', 'report.mail_on_signature', 'material.markup_basis_points', 'material.markup_on_metal', 'delivery_note.mail_on_signature', 'emergency.night_flat_cents', 'emergency.night_basis_points', 'emergency.weekend_flat_cents', 'emergency.weekend_basis_points', 'emergency.holiday_flat_cents', 'emergency.holiday_basis_points', 'appointment.mail_to_customer', 'service_call.mail_on_receipt', 'emergency.night_from_minute', 'emergency.night_until_minute');
ALTER TABLE "tenant_parameters" NO FORCE ROW LEVEL SECURITY;
SELECT set_config('app.reason', 'migration', true);
DELETE FROM "tenant_parameters" WHERE "key"::text <> ALL (enum_range(NULL::"public"."tenant_parameter_key")::text[]);
SELECT set_config('app.reason', '', true);
ALTER TABLE "tenant_parameters" FORCE ROW LEVEL SECURITY;
ALTER TABLE "tenant_parameters" ALTER COLUMN "key" TYPE "public"."tenant_parameter_key" USING "key"::text::"public"."tenant_parameter_key";
DROP TYPE "public"."tenant_parameter_key_before";
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."mail_kind" OWNER TO %I', owner);
	EXECUTE format('ALTER TYPE "public"."mail_occasion" OWNER TO %I', owner);
	EXECUTE format('ALTER TYPE "public"."tenant_parameter_key" OWNER TO %I', owner);
END
$$;
