-- Takes back 0204 (#333). It stops while there is a statement, also one
-- without a transaction: they are papers of the books, and the payments and
-- bookings made from them would lose what they were made from. Which there
-- are, this shows:
--
--   select s.file_name, count(t.id) from bank_statements s
--     left join bank_transactions t on t.statement_id = s.id group by s.id, s.file_name;
--
-- The rules of the business go with their table. Run as the superuser, like
-- every rollback.
LOCK TABLE "bank_statements", "bank_transactions" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "bank_statements") THEN
		RAISE EXCEPTION 'Es gibt eingelesene Kontoauszüge. Sie gehören zu den Büchern; die Rücknahme von 0204 bricht ab. Welche es sind, zeigt die Abfrage in der Rücknahme.';
	END IF;
END
$$;--> statement-breakpoint
DROP TABLE "bank_links";--> statement-breakpoint
DROP TABLE "bank_transactions";--> statement-breakpoint
DROP TABLE "bank_statements";--> statement-breakpoint
DROP TABLE "bank_rules";--> statement-breakpoint
DROP TABLE "bank_accounts";
