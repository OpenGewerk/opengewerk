import { sql } from 'drizzle-orm'

/**
 * Whose a transaction of the bank is (#333). It names nobody by a key: what it
 * was put to does. The page of the bank, the report on a customer and their
 * erasure go by the same rule here, or one of them tells what another hides.
 */

/** Whether what a link points at still counts, as SQL over `bank_links l`. */
export const counts = sql`(
  (l.payment_id is not null and exists (select 1 from payments p where p.id = l.payment_id and p.reversed_at is null))
  or (l.allocation_id is not null and exists (select 1 from payment_allocations a join payments p on p.id = a.payment_id
        where a.id = l.allocation_id and (p.reversed_at is null or p.refunds_kept)))
  or (l.incoming_payment_id is not null and exists (select 1 from incoming_payments i where i.id = l.incoming_payment_id and i.cancelled_at is null))
  or (l.journal_entry_id is not null and not exists (select 1 from journal_entries r where r.reverses_id = l.journal_entry_id))
)`

/** The customer a link is of, who paid, was paid back or is named by a booking by hand, as SQL over `bank_links l`. */
export const customerOfLink = sql`coalesce(
  (select p.customer_id from payments p where p.id = l.payment_id),
  (select p.customer_id from payment_allocations a join payments p on p.id = a.payment_id where a.id = l.allocation_id),
  (select e.customer_id from journal_entries e where e.id = l.journal_entry_id))`

/**
 * The cents of a transaction that are booked for somebody, a customer or a
 * supplier, as SQL over `bank_transactions`. What is less than the whole of it
 * is open, on an account or without a booking: that is nobody's, and may still
 * be of whom it was put to before.
 */
export const centsOfSomebody = sql<string>`coalesce((select sum(l.amount_cents) from bank_links l
  where l.transaction_id = bank_transactions.id and ${counts}
    and (l.incoming_payment_id is not null or ${customerOfLink} is not null)), 0)`
