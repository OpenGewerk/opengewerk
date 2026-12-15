-- The cash book without a till, #336 (decided by Moritz on 15.12.2026): every
-- movement of cash on its own line with a running number, and a note from the
-- site that a customer paid in cash.
--
-- Everything down to the last policy comes from the schema. What follows it is
-- written by hand: FORCE and the grants, the triggers every table carries, who
-- wrote a line or a note, and what may happen to a note.
--
-- **Why the grant on `cash_entries` stops at INSERT.** A line of the cash book
-- is booked and locked the moment it is written (GoBD). A wrong line is
-- cancelled by a line of its own that names it, and both stay.
--
-- **Why a note may be removed and nothing else.** A note says that money was
-- taken at a job and is still with the technician. It books nothing; when the
-- office takes the money, the server writes `taken_at`. Until then the person
-- who wrote it may remove it, which is the only way to correct it; after that
-- it stays, and a reversal of the line that took it gives it back, empty again.
--
-- **Why `payments` takes two more accounts.** An invoice paid in cash is a
-- payment on the cash account, and money a technician took is a payment on
-- money in transit until the office counts it into the cash.

CREATE TABLE "cash_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"kind" text NOT NULL,
	"on" date NOT NULL,
	"amount_cents" integer NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"tax" text,
	"payment_id" uuid,
	"note_id" uuid,
	"reverses_id" uuid,
	"journal_entry_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_entries_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "cash_entries_number" UNIQUE("tenant_id","number"),
	CONSTRAINT "cash_entries_reversal" UNIQUE("tenant_id","reverses_id"),
	CONSTRAINT "cash_entries_kind_known" CHECK ("cash_entries"."kind" in ('invoice', 'receipt', 'contribution', 'withdrawal', 'from_bank', 'to_bank', 'handover', 'reversal')),
	CONSTRAINT "cash_entries_number_positive" CHECK ("cash_entries"."number" > 0),
	CONSTRAINT "cash_entries_amount_not_nothing" CHECK ("cash_entries"."amount_cents" <> 0),
	CONSTRAINT "cash_entries_direction" CHECK ("cash_entries"."kind" = 'reversal'
        or ("cash_entries"."kind" in ('withdrawal', 'to_bank') and "cash_entries"."amount_cents" < 0)
        or ("cash_entries"."kind" in ('invoice', 'receipt', 'contribution', 'from_bank', 'handover') and "cash_entries"."amount_cents" > 0)),
	CONSTRAINT "cash_entries_tax" CHECK (("cash_entries"."kind" = 'receipt') = ("cash_entries"."tax" is not null)
        and ("cash_entries"."tax" is null or "cash_entries"."tax" in ('standard', 'reduced', 'small_business', 'tax_free'))),
	CONSTRAINT "cash_entries_payment" CHECK (("cash_entries"."kind" in ('invoice', 'handover')) = ("cash_entries"."payment_id" is not null)),
	CONSTRAINT "cash_entries_note" CHECK (("cash_entries"."kind" = 'handover') = ("cash_entries"."note_id" is not null)),
	CONSTRAINT "cash_entries_reverses" CHECK (("cash_entries"."kind" = 'reversal') = ("cash_entries"."reverses_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "cash_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cash_notes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"created_by" text,
	"taken_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"device_id" text,
	"deleted_at" timestamp with time zone,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "cash_notes_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "cash_notes_amount_positive" CHECK ("cash_notes"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "cash_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_account_known";--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_payment_in_tenant" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."payments"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_note_in_tenant" FOREIGN KEY ("tenant_id","note_id") REFERENCES "public"."cash_notes"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_booking_in_tenant" FOREIGN KEY ("tenant_id","journal_entry_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_entries" ADD CONSTRAINT "cash_entries_reverses_in_tenant" FOREIGN KEY ("tenant_id","reverses_id") REFERENCES "public"."cash_entries"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_notes" ADD CONSTRAINT "cash_notes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_notes" ADD CONSTRAINT "cash_notes_job_in_tenant" FOREIGN KEY ("tenant_id","job_id") REFERENCES "public"."jobs"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cash_entries_on_idx" ON "cash_entries" USING btree ("tenant_id","on","number");--> statement-breakpoint
CREATE INDEX "cash_notes_job_idx" ON "cash_notes" USING btree ("tenant_id","job_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_account_known" CHECK ("payments"."account" in ('bank', 'cash', 'transit'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "cash_entries" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("cash_entries"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("cash_entries"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "cash_notes" AS PERMISSIVE FOR ALL TO "opengewerk_app" USING ("cash_notes"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("cash_notes"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "cash_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cash_notes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT ON "cash_entries" TO "opengewerk_app";--> statement-breakpoint
GRANT SELECT, INSERT ON "cash_notes" TO "opengewerk_app";--> statement-breakpoint
GRANT UPDATE ("deleted_at", "taken_at") ON "cash_notes" TO "opengewerk_app";--> statement-breakpoint

CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "cash_entries"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "audit_changes" AFTER INSERT OR UPDATE OR DELETE ON "cash_notes"
	FOR EACH ROW EXECUTE FUNCTION "record_change"();--> statement-breakpoint
CREATE TRIGGER "stamp_sync_columns" BEFORE INSERT OR UPDATE ON "cash_notes"
	FOR EACH ROW EXECUTE FUNCTION "stamp_sync_columns"();--> statement-breakpoint

-- Who wrote a line or a note, from the request and from nothing else, as for
-- a note at a job: nobody writes one under somebody else's name.
CREATE TRIGGER "cash_entries_record_author" BEFORE INSERT ON "cash_entries"
	FOR EACH ROW EXECUTE FUNCTION "record_note_author"();--> statement-breakpoint
CREATE TRIGGER "cash_notes_record_author" BEFORE INSERT ON "cash_notes"
	FOR EACH ROW EXECUTE FUNCTION "record_note_author"();--> statement-breakpoint

-- A new note has not been taken. And afterwards: what it says stays as it was
-- noted; only its author removes it, and only while the office has not taken
-- the money; a note that is removed is not taken.
CREATE FUNCTION "cash_note_as_noted"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	IF tg_op = 'INSERT' THEN
		new.taken_at := NULL;

		RETURN new;
	END IF;

	IF new.job_id IS DISTINCT FROM old.job_id
		OR new.amount_cents IS DISTINCT FROM old.amount_cents
		OR new.received_at IS DISTINCT FROM old.received_at
		OR new.created_by IS DISTINCT FROM old.created_by THEN
		RAISE EXCEPTION 'Ein Vermerk über Bargeld wird nicht geändert. Wer sich vertan hat, entfernt ihn und vermerkt neu.'
			USING ERRCODE = 'check_violation';
	END IF;

	IF new.deleted_at IS DISTINCT FROM old.deleted_at THEN
		IF old.deleted_at IS NOT NULL THEN
			RAISE EXCEPTION 'Ein entfernter Vermerk über Bargeld kommt nicht zurück.'
				USING ERRCODE = 'check_violation';
		END IF;

		IF old.taken_at IS NOT NULL OR new.taken_at IS NOT NULL THEN
			RAISE EXCEPTION 'Das Büro hat dieses Geld schon entgegengenommen; der Vermerk bleibt.'
				USING ERRCODE = 'check_violation';
		END IF;

		IF old.created_by IS DISTINCT FROM nullif(current_setting('app.user_id', true), '') THEN
			RAISE EXCEPTION 'Einen Vermerk über Bargeld entfernt nur, wer ihn geschrieben hat.'
				USING ERRCODE = 'check_violation';
		END IF;
	END IF;

	IF new.taken_at IS NOT NULL AND old.taken_at IS NULL AND old.deleted_at IS NOT NULL THEN
		RAISE EXCEPTION 'Dieser Vermerk über Bargeld ist entfernt.'
			USING ERRCODE = 'check_violation';
	END IF;

	RETURN new;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "cash_notes_as_noted" BEFORE INSERT OR UPDATE ON "cash_notes"
	FOR EACH ROW EXECUTE FUNCTION "cash_note_as_noted"();--> statement-breakpoint

-- Nothing of the cash book is ever deleted, also not by whoever owns the table.
CREATE FUNCTION "cash_entries_stay"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION 'Eine Zeile des Kassenbuchs wird weder geändert noch gelöscht. Eine falsche Zeile hebt ein Storno auf.'
		USING ERRCODE = 'check_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "cash_entries_stay" BEFORE UPDATE OR DELETE ON "cash_entries"
	FOR EACH ROW EXECUTE FUNCTION "cash_entries_stay"();
