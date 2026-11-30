-- One booking per document (#322). An issued document books once, in the
-- transaction that issues it; a second booking of the same document would
-- count its revenue twice. Its cancellation books a reversal of that booking,
-- which names the cancellation and not the invoice.
CREATE UNIQUE INDEX "journal_entries_document" ON "journal_entries" USING btree ("tenant_id","document_id") WHERE "journal_entries"."document_id" is not null and "journal_entries"."kind" = 'regular';