-- Takes back 0194 (#1308): the notes of the ordinances go with their column.
-- The version before shows a note only at a suggestion, from the package.
ALTER TABLE "site_state_duties" DROP CONSTRAINT "site_state_duties_note_fits";
ALTER TABLE "site_state_duties" DROP COLUMN "system_note";
