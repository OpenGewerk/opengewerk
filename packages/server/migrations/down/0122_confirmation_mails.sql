-- Takes back 0122 (#315). A confirmation that went out about an appointment
-- and a snippet for mails are records the business keeps: while there is one,
-- this rollback stops. Its two settings go with their rows, and its values of
-- mail_kind, tenant_parameter_key and snippet_purpose with them.

DO $$
BEGIN
	ALTER TABLE mail_outbox NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE text_snippets NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM mail_outbox WHERE appointment_id IS NOT NULL OR kind IN ('appointment_confirmation', 'job_received'))
		OR EXISTS (SELECT 1 FROM text_snippets WHERE purpose = 'mail') THEN
		RAISE EXCEPTION 'Es gibt schon Bestätigungen per E-Mail oder Textbausteine für E-Mails. Die Rücknahme von 0122 würde sie löschen und bricht deshalb ab.';
	END IF;

	ALTER TABLE mail_outbox FORCE ROW LEVEL SECURITY;
	ALTER TABLE text_snippets FORCE ROW LEVEL SECURITY;
END
$$;

DROP INDEX "text_snippets_one_per_occasion";
ALTER TABLE "text_snippets" DROP COLUMN "mail_occasion";
DROP TYPE "public"."mail_occasion";
DROP INDEX "mail_outbox_appointment_idx";
ALTER TABLE "mail_outbox" DROP CONSTRAINT "mail_outbox_appointment_in_tenant";
ALTER TABLE "mail_outbox" DROP COLUMN "appointment_id";

-- The types are made anew without what 0122 added, and go to the owner of the
-- tables: the next update adds it again as that owner (#1525).
ALTER TYPE "public"."mail_kind" RENAME TO "mail_kind_before";
CREATE TYPE "public"."mail_kind" AS ENUM('task_due', 'document', 'invitation', 'deadline_due', 'passkey_added', 'job_instructions');
ALTER TABLE "mail_outbox" ALTER COLUMN "kind" TYPE "public"."mail_kind" USING "kind"::text::"public"."mail_kind";
DROP TYPE "public"."mail_kind_before";
ALTER TYPE "public"."snippet_purpose" RENAME TO "snippet_purpose_before";
CREATE TYPE "public"."snippet_purpose" AS ENUM('line', 'intro', 'closing');
ALTER TABLE "text_snippets" ALTER COLUMN "purpose" TYPE "public"."snippet_purpose" USING "purpose"::text::"public"."snippet_purpose";
DROP TYPE "public"."snippet_purpose_before";
ALTER TABLE "tenant_parameters" NO FORCE ROW LEVEL SECURITY;
SELECT set_config('app.reason', 'migration', true);
DELETE FROM "tenant_parameters" WHERE "key"::text IN ('appointment.mail_to_customer', 'service_call.mail_on_receipt');
SELECT set_config('app.reason', '', true);
ALTER TABLE "tenant_parameters" FORCE ROW LEVEL SECURITY;
ALTER TYPE "public"."tenant_parameter_key" RENAME TO "tenant_parameter_key_before";
CREATE TYPE "public"."tenant_parameter_key" AS ENUM('small_business.claimed', 'invoice.payment_term_days', 'e_invoice.transition_claimed', 'cash_accounting.permitted', 'report.mail_on_signature', 'material.markup_basis_points', 'material.markup_on_metal', 'delivery_note.mail_on_signature', 'emergency.night_flat_cents', 'emergency.night_basis_points', 'emergency.weekend_flat_cents', 'emergency.weekend_basis_points', 'emergency.holiday_flat_cents', 'emergency.holiday_basis_points', 'emergency.night_from_minute', 'emergency.night_until_minute');
ALTER TABLE "tenant_parameters" ALTER COLUMN "key" TYPE "public"."tenant_parameter_key" USING "key"::text::"public"."tenant_parameter_key";
DROP TYPE "public"."tenant_parameter_key_before";
DO $$
DECLARE
	owner name := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants');
BEGIN
	EXECUTE format('ALTER TYPE "public"."mail_kind" OWNER TO %I', owner);
	EXECUTE format('ALTER TYPE "public"."snippet_purpose" OWNER TO %I', owner);
	EXECUTE format('ALTER TYPE "public"."tenant_parameter_key" OWNER TO %I', owner);
END
$$;
