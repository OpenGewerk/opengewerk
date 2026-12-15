-- Takes back 0190 (#1293). A duty taken over is what the office decided for a
-- site, with the day of its last inspection; and the state or kind of a site
-- is what the office chose. This rollback deletes none of them. While there
-- is one, it stops, the way the rollback of 0116 stops at a grid operator.
-- Which they are, this shows:
--
--   select id, site_id, state, rule_key, system_kind, last_inspected_on from site_state_duties;
--   select id, designation, federal_state, building_kind from sites where federal_state is not null or building_kind is not null;
--
-- The deadlines of the kind `state_inspection.recurring` stay in the table of
-- the deadlines; the version before knows no such kind and passes them over.
--
-- The owner sees no row of a table under FORCE, so the check looks past the
-- policy, and in one statement with switching it off and on again: if the
-- check stops, nothing of it stays changed.
DO $$
BEGIN
	ALTER TABLE "site_state_duties" NO FORCE ROW LEVEL SECURITY;
	ALTER TABLE "sites" NO FORCE ROW LEVEL SECURITY;

	IF EXISTS (SELECT 1 FROM "site_state_duties")
		OR EXISTS (
			SELECT 1 FROM "sites" WHERE "federal_state" IS NOT NULL OR "building_kind" IS NOT NULL
		) THEN
		RAISE EXCEPTION 'Es gibt übernommene Prüfpflichten des Landes oder Objekte mit Bundesland oder Gebäudeart (#1293). Die Rücknahme von 0190 löscht sie nicht und bricht deshalb ab; wer sie trotzdem braucht, sichert die Datenbank und entfernt sie vorher selbst. Welche es sind, zeigen die Abfragen in der Rücknahme von 0190.';
	END IF;

	ALTER TABLE "sites" FORCE ROW LEVEL SECURITY;
END
$$;--> statement-breakpoint
DROP TABLE "site_state_duties";--> statement-breakpoint
ALTER TABLE "sites" DROP CONSTRAINT "sites_federal_state";--> statement-breakpoint
ALTER TABLE "sites" DROP CONSTRAINT "sites_building_kind";--> statement-breakpoint
ALTER TABLE "sites" DROP COLUMN "federal_state";--> statement-breakpoint
ALTER TABLE "sites" DROP COLUMN "building_kind";
