-- Takes back 0206 (#1329). It stops while an account is summed up: the
-- records before that day may be deleted, and without the sum nobody could
-- say where the account stood. Which they are, this shows:
--
--   select person_id, through_day, balance_minutes from time_account_carries;
--
-- Run as the superuser, like every rollback.
LOCK TABLE "time_account_carries" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "time_account_carries") THEN
		RAISE EXCEPTION 'Es gibt festgehaltene Stände von Zeitkonten. Die Tage davor können gelöscht sein; die Rücknahme von 0206 bricht ab. Welche es sind, zeigt die Abfrage in der Rücknahme.';
	END IF;
END
$$;--> statement-breakpoint
DROP TABLE "time_account_carries";
