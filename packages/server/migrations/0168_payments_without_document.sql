-- The invoice of a payment is in its allocations since 0167 (#327); the column
-- that held it from #189 on goes.
ALTER TABLE "payments" DROP CONSTRAINT "payments_document_in_tenant";
--> statement-breakpoint
DROP INDEX "payments_document_idx";--> statement-breakpoint
ALTER TABLE "payments" DROP COLUMN "document_id";