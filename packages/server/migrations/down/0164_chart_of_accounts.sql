-- Takes the chart of accounts out again, back to how 0163 left things.
--
-- The rows go without asking. Which chart a business chose and which accounts
-- it kept stand in its audit log, which keeps its entries about the tables, the
-- same choice as in every earlier rollback.
--
-- Run as the superuser, like every rollback.
DROP TRIGGER IF EXISTS "audit_changes" ON "own_accounts";--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "own_accounts";--> statement-breakpoint
DROP TABLE IF EXISTS "own_accounts";--> statement-breakpoint
DROP TRIGGER IF EXISTS "audit_changes" ON "chart_choices";--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "chart_choices";--> statement-breakpoint
DROP TABLE IF EXISTS "chart_choices";
