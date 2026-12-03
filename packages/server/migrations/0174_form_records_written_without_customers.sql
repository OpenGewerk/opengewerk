-- Whether whoever wrote a protocol last did so without the right to see
-- customers (GHSA-cf5m-c47g-5jrv). A protocol that names the customer goes to
-- a person without that right only while it holds what they wrote themselves
-- without it, and the stamp `updated_by` alone does not say that: whoever
-- changed the day of the test while they still had the right left the
-- operator the office entered, and a signed protocol is never changed again.
--
-- The database sets the mark at every write, whatever the statement sent:
-- true only where the sync says for the transmission of the person that they
-- write without the right (`app.sees_customers`), false for every other
-- write, a route, a deletion, a migration. So a mark from before never
-- outlives the write that follows it, and a device cannot send one.
--
-- **Fits the version before it**: the older version narrows no protocol by
-- the right and says nothing of it, so every protocol it writes is marked
-- false. Every protocol written before this migration is marked false as well.
ALTER TABLE "form_records" ADD COLUMN "written_without_customers" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE FUNCTION "form_record_written_without_customers"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
	new.written_without_customers := coalesce(current_setting('app.sees_customers', true) = 'off', false);

	RETURN new;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "form_records_written_without_customers" BEFORE INSERT OR UPDATE ON "form_records"
	FOR EACH ROW EXECUTE FUNCTION "form_record_written_without_customers"();
