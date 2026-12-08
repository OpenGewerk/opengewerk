-- The taxation a document was booked under goes with its booking (#1230):
-- whether the business was taxed on what was received on the day of its
-- work. The payments and cash discounts on an invoice book their tax by it.
-- Read from the lines of the booking, it is not always to be told, and the
-- setting can change after the booking. Bookings from before keep it empty
-- and are read by their lines as before.
--
-- **Fits the version before it**: it writes no booking with the column, and
-- the column takes nothing that is there.
ALTER TABLE "journal_entries" ADD COLUMN "cash_accounting" boolean;
