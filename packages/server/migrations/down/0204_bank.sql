-- Takes back 0204 (#333). It stops while there are transactions: they are
-- papers of the books, and the payments and bookings made from them would lose
-- what they were made from. How many there are, this shows:
--
--   select a.name, count(*) from bank_transactions t
--     join bank_accounts a on a.id = t.account_id group by a.name;
--
-- The rules of the business go with their table. Run as the superuser, like
-- every rollback.
LOCK TABLE "bank_transactions" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "bank_transactions") THEN
		RAISE EXCEPTION 'Es gibt eingelesene Bankumsätze. Sie gehören zu den Büchern; die Rücknahme von 0204 bricht ab. Wie viele es sind, zeigt die Abfrage in der Rücknahme.';
	END IF;
END
$$;--> statement-breakpoint
DROP TABLE "bank_links";--> statement-breakpoint
DROP TABLE "bank_transactions";--> statement-breakpoint
DROP TABLE "bank_statements";--> statement-breakpoint
DROP TABLE "bank_rules";--> statement-breakpoint
DROP TABLE "bank_accounts";
