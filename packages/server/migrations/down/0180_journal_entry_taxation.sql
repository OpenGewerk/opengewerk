-- Takes back 0180: the taxation a booking was made under goes with its
-- column. The version before reads it from the lines of the booking, where
-- they tell it, and from the setting of today where they do not.
ALTER TABLE "journal_entries" DROP COLUMN "cash_accounting";
