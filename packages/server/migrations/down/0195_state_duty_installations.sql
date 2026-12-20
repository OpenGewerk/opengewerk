-- Takes back 0195 (#1304). The version before keeps one living duty per kind
-- of installation at a site, so a site that has one for each of several
-- installations has too many. Which of them is right, this rollback does not
-- know, and it deletes none: while there is such a site, it stops, the way the
-- rollback of 0190 stops at a duty. Which they are, this shows:
--
--   select site_id, state, rule_key, system_kind, count(*) from site_state_duties
--    where deleted_at is null group by 1, 2, 3, 4 having count(*) > 1;
--
-- The owner sees no row of a table under FORCE, so the check looks past the
-- policy, and in one statement with switching it off and on again: if the
-- check stops, nothing of it stays changed.
DO $$
BEGIN
	ALTER TABLE "site_state_duties" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (
		SELECT 1 FROM "site_state_duties" WHERE "deleted_at" IS NULL
		GROUP BY "tenant_id", "site_id", "state", "rule_key", "system_kind" HAVING count(*) > 1
	) THEN
		RAISE EXCEPTION 'An mindestens einem Objekt ist eine Prüfpflicht des Landes für mehrere Anlagen übernommen (#1304). Die Rücknahme von 0195 löscht keine davon und bricht deshalb ab; wer sie trotzdem braucht, sichert die Datenbank und entfernt vorher am Objekt, was zu viel ist. Welche es sind, zeigt die Abfrage in der Rücknahme von 0195.';
	END IF;

	ALTER TABLE "site_state_duties" FORCE ROW LEVEL SECURITY;
END
$$;--> statement-breakpoint
DROP INDEX "site_state_duties_one_without_installation";--> statement-breakpoint
DROP INDEX "site_state_duties_one_installation";--> statement-breakpoint
CREATE UNIQUE INDEX "site_state_duties_one_living" ON "site_state_duties" USING btree ("tenant_id","site_id","state","rule_key","system_kind") WHERE "site_state_duties"."deleted_at" is null;
