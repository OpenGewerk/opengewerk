-- What an ordinance adds about an installation or its inspector goes with a
-- duty taken over (#1308), as its interval and its inspector do: a later
-- version of the package changes no duty the office already keeps. Duties from
-- before keep it empty; which note they were taken over with, nothing says.
--
-- **Fits the version before it**: it writes no note, and the column takes
-- nothing that is there.
ALTER TABLE "site_state_duties" ADD COLUMN "system_note" text;--> statement-breakpoint
ALTER TABLE "site_state_duties" ADD CONSTRAINT "site_state_duties_note_fits" CHECK ("site_state_duties"."system_note" is null or char_length("site_state_duties"."system_note") between 1 and 1000);
