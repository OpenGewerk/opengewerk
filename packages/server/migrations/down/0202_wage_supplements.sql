-- Takes back 0202 (#347): the nights somebody spent away. The office entered
-- them by hand and nothing else says them, so the rollback stops while there
-- is one. Which they are, this shows:
--
--   select person_id, night_of from nights_away order by person_id, night_of;
--
-- The values of tenant_parameter_key stay, and so do the settings stored under
-- them: the version before does not read them. They go with the rollback of
-- 0125, which makes the type anew (#1525). Run as the superuser, like every
-- rollback.
LOCK TABLE "nights_away" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "nights_away") THEN
		RAISE EXCEPTION 'Es gibt eingetragene Übernachtungen auswärts. Sie stehen nirgends sonst; die Rücknahme von 0202 bricht ab. Welche es sind, zeigt die Abfrage in der Rücknahme.';
	END IF;
END
$$;--> statement-breakpoint
DROP TABLE "nights_away";
