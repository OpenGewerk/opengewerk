-- Takes back 0173: a conflict about a record a deletion emptied keeps its
-- values again when it is written. What the update emptied stays empty, as
-- everything a deletion under the concept empties.
DROP TRIGGER IF EXISTS "conflicts_of_erased_records_kept_empty" ON "sync_conflicts";--> statement-breakpoint
DROP FUNCTION IF EXISTS "conflict_of_erased_record_kept_empty"();
