-- A site with several installations of a kind takes an inspection of the
-- ordinance over once for each (#1304): two ventilation systems that went
-- into operation at different times are inspected on different days. Beside
-- those there is at most one that names no installation, in an index of its
-- own, as a unique index takes any number of rows without a value.
--
-- **Fits the version before it**: it asks for one duty per kind of
-- installation and finds nothing here that is not allowed. It writes a second
-- one where an older page offers the suggestion again, as a page does that
-- was opened before somebody else took it over.
DROP INDEX "site_state_duties_one_living";--> statement-breakpoint
CREATE UNIQUE INDEX "site_state_duties_one_installation" ON "site_state_duties" USING btree ("tenant_id","site_id","state","rule_key","system_kind","installation_id") WHERE "site_state_duties"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "site_state_duties_one_without_installation" ON "site_state_duties" USING btree ("tenant_id","site_id","state","rule_key","system_kind") WHERE "site_state_duties"."deleted_at" is null and "site_state_duties"."installation_id" is null;
