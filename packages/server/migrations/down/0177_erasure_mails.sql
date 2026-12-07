-- Takes back 0177: the function that finds the mails of an earlier deletion
-- goes. What was finished with it stays finished, as with the deletion itself.
DROP FUNCTION IF EXISTS "erasure_mails"(text, uuid, timestamptz);
