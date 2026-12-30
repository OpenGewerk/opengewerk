-- Takes back 0216 (#346). It stops while there is a version or something a
-- business wrote itself: how things were done at a time stands nowhere else,
-- and the books of that time are kept for ten years. The version before 0216
-- runs with the tables in place, so that an update can be taken back without
-- this. Which they are:
--
--   select tenant_id, number, created_at from procedure_versions order by 1, 2;
--   select tenant_id, paper, controls, outside, operation from procedure_notes;
--
-- Run as the superuser, like every rollback.
LOCK TABLE "procedure_versions", "procedure_notes" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	ALTER TABLE "procedure_versions" NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE "procedure_notes" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "procedure_versions")
	   OR EXISTS (SELECT 1 FROM "procedure_notes") THEN
		RAISE EXCEPTION 'Es gibt Fassungen der Verfahrensdokumentation, die nirgends sonst stehen; die Rücknahme von 0216 bricht ab. Welche es sind, zeigen die Abfragen in der Rücknahme.';
	END IF;
END
$$;--> statement-breakpoint
DROP TABLE "procedure_versions";--> statement-breakpoint
DROP TABLE "procedure_notes";--> statement-breakpoint
DROP FUNCTION "procedure_version_stays_as_written"();
