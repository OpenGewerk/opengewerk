-- Takes back 0203 (#348). It stops while a month went out to the payroll or
-- overtime was paid out: without these rows nobody could say what the tax
-- firm was told, and the time accounts would show the hours paid out again.
-- Which they are, this shows:
--
--   select month, created_at from payroll_exports order by month;
--   select person_id, month, minutes from overtime_payouts where minutes > 0 order by month;
--
-- The numbers of the tax firm and of the people go with their tables. Run as
-- the superuser, like every rollback.
LOCK TABLE "payroll_exports", "overtime_payouts" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "payroll_exports") OR EXISTS (SELECT 1 FROM "overtime_payouts" WHERE "minutes" > 0) THEN
		RAISE EXCEPTION 'Es gibt übergebene Monate oder ausgezahlte Überstunden. Sie stehen nirgends sonst; die Rücknahme von 0203 bricht ab. Welche es sind, zeigen die Abfragen in der Rücknahme.';
	END IF;
END
$$;--> statement-breakpoint
DROP TABLE "payroll_lines";--> statement-breakpoint
DROP TABLE "payroll_exports";--> statement-breakpoint
DROP TABLE "overtime_payouts";--> statement-breakpoint
DROP TABLE "payroll_people";--> statement-breakpoint
DROP TABLE "payroll_settings";--> statement-breakpoint
DROP FUNCTION IF EXISTS "payroll_line_goes_with_its_month_or_year"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "payroll_export_goes_last_first"();
