-- Takes back 0175: the marks of the conflicts of the sync go. They are no
-- record of anything, only what was measured of values the conflicts keep
-- themselves; the version before this one does not know them.
ALTER TABLE "sync_conflicts" DROP COLUMN IF EXISTS "kept_marks";
