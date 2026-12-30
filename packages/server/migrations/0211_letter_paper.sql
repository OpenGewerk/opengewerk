-- The letter paper of a business (#1411): a picture of an A4 page that lies
-- behind the pages of a new document, with how the document is laid out on
-- it. The letterhead holds the one in use and the draft that is not activated
-- yet, each with its file and its layout together or not at all. The layout is
-- one record with a version of its own, in millimetres from the edge of the
-- sheet, so that a later version can place the parts of a page freely. It says
-- which pages the picture lies behind, the room at the top of the following
-- pages, whether the line with the sender is printed, and how much further up
-- the footer stands; the check holds each of them.
--
-- **Kept for good.** A document names its letter paper by a value in its
-- content, as it names its logo. `application_file_named_by_a_value` (0140)
-- asks for both now, with an index for each, and keeps the search path of 0150.
--
-- **Fits the version before it**, which reads none of the columns and goes on
-- printing name and logo. A document fixed with version 20 of its content it
-- cannot read, as with every version of the content.
ALTER TABLE "letterheads" ADD COLUMN "paper_file_id" uuid;--> statement-breakpoint
ALTER TABLE "letterheads" ADD COLUMN "paper_layout" jsonb;--> statement-breakpoint
ALTER TABLE "letterheads" ADD COLUMN "paper_draft_file_id" uuid;--> statement-breakpoint
ALTER TABLE "letterheads" ADD COLUMN "paper_draft_layout" jsonb;--> statement-breakpoint
ALTER TABLE "letterheads" ADD CONSTRAINT "letterheads_paper_in_tenant" FOREIGN KEY ("tenant_id","paper_file_id") REFERENCES "public"."files"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "letterheads" ADD CONSTRAINT "letterheads_paper_draft_in_tenant" FOREIGN KEY ("tenant_id","paper_draft_file_id") REFERENCES "public"."files"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_snapshots_paper" ON "document_snapshots" USING btree ("tenant_id",("content" #>> '{issuer,paper,sha256}'));--> statement-breakpoint
ALTER TABLE "letterheads" ADD CONSTRAINT "letterheads_paper_whole" CHECK (("letterheads"."paper_file_id" IS NULL AND "letterheads"."paper_layout" IS NULL) OR ("letterheads"."paper_file_id" IS NOT NULL AND coalesce(
    "letterheads"."paper_layout" -> 'version' = '1'::jsonb
    AND "letterheads"."paper_layout" -> 'pages' IN ('"all"'::jsonb, '"first"'::jsonb)
    AND "letterheads"."paper_layout" -> 'followingPagesTopMm' >= '15'::jsonb
    AND "letterheads"."paper_layout" -> 'followingPagesTopMm' <= '80'::jsonb
    AND "letterheads"."paper_layout" -> 'senderLine' IN ('true'::jsonb, 'false'::jsonb)
    AND "letterheads"."paper_layout" -> 'footerRaiseMm' >= '0'::jsonb
    AND "letterheads"."paper_layout" -> 'footerRaiseMm' <= '20'::jsonb
    AND "letterheads"."paper_layout" @@ '$.followingPagesTopMm == $.followingPagesTopMm.floor() && $.footerRaiseMm == $.footerRaiseMm.floor()', false)));--> statement-breakpoint
ALTER TABLE "letterheads" ADD CONSTRAINT "letterheads_paper_draft_whole" CHECK (("letterheads"."paper_draft_file_id" IS NULL AND "letterheads"."paper_draft_layout" IS NULL) OR ("letterheads"."paper_draft_file_id" IS NOT NULL AND coalesce(
    "letterheads"."paper_draft_layout" -> 'version' = '1'::jsonb
    AND "letterheads"."paper_draft_layout" -> 'pages' IN ('"all"'::jsonb, '"first"'::jsonb)
    AND "letterheads"."paper_draft_layout" -> 'followingPagesTopMm' >= '15'::jsonb
    AND "letterheads"."paper_draft_layout" -> 'followingPagesTopMm' <= '80'::jsonb
    AND "letterheads"."paper_draft_layout" -> 'senderLine' IN ('true'::jsonb, 'false'::jsonb)
    AND "letterheads"."paper_draft_layout" -> 'footerRaiseMm' >= '0'::jsonb
    AND "letterheads"."paper_draft_layout" -> 'footerRaiseMm' <= '20'::jsonb
    AND "letterheads"."paper_draft_layout" @@ '$.followingPagesTopMm == $.followingPagesTopMm.floor() && $.footerRaiseMm == $.footerRaiseMm.floor()', false)));--> statement-breakpoint
CREATE OR REPLACE FUNCTION "application_file_named_by_a_value"(p_tenant uuid, p_hash text) RETURNS boolean
	LANGUAGE sql
	STABLE
	SET search_path = pg_catalog, public, pg_temp
AS $$
	SELECT EXISTS (
		SELECT 1 FROM public.article_imports
		 WHERE tenant_id = p_tenant
		   AND files @> jsonb_build_array(jsonb_build_object('sha256', p_hash))
	) OR EXISTS (
		SELECT 1 FROM public.document_snapshots
		 WHERE tenant_id = p_tenant
		   AND content #>> '{issuer,logo,sha256}' = p_hash
	) OR EXISTS (
		SELECT 1 FROM public.document_snapshots
		 WHERE tenant_id = p_tenant
		   AND content #>> '{issuer,paper,sha256}' = p_hash
	);
$$;
