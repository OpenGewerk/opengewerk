-- Takes back 0191 (#1294). The value education_leave of absence_kind stays,
-- PostgreSQL cannot take one back; the version before neither writes nor
-- offers it, but it would read an absence of the kind it does not know, so
-- the rollback stops while there is one, taken out or not. Which they are,
-- this shows:
--
--   select id, person_id, first_day from absences where kind = 'education_leave';
--
-- The states of the people go with their table, the last day for an answer,
-- the arbitration board and the state of the law with their columns; the
-- version before counts everybody by the state of the business. Everything is
-- one block, so that nothing changes when the check fails. Run as the
-- superuser, like every rollback.
DO $$
DECLARE
	forced boolean := (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'public.absences'::regclass);
BEGIN
	IF forced THEN
		ALTER TABLE absences NO FORCE ROW LEVEL SECURITY;
	END IF;

	IF EXISTS (SELECT 1 FROM absences WHERE kind = 'education_leave') THEN
		RAISE EXCEPTION 'Es gibt Bildungsurlaub als Abwesenheit. Die Fassung davor kennt diese Art nicht; die Rücknahme von 0191 bricht deshalb ab. Welche es sind, zeigt die Abfrage in der Rücknahme von 0191.';
	END IF;

	IF forced THEN
		ALTER TABLE absences FORCE ROW LEVEL SECURITY;
	END IF;

	ALTER TABLE absences DROP COLUMN answer_by;
	ALTER TABLE absences DROP COLUMN arbitration_at;
	ALTER TABLE absences DROP COLUMN law_state;
	DROP TABLE person_work_states;
END
$$;
