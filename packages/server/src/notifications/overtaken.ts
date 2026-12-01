/**
 * Rolls back a mail whose task, deadline or customer changed while it was
 * written (GHSA-vjv2-xvpr-pp34, GHSA-rwx6-q8x4-7q47).
 *
 * A mail is read and then written. Writing it waits for a deletion or a
 * restriction under way: for the row of the customer the deletion holds, or
 * for the write locks of the business it holds from its first logged change.
 * What is read after the write sees what that deletion did, and if it took
 * away what the mail names, the mail goes with the transaction. A deletion
 * that begins after the mail is written waits for it instead; an erasure
 * under the deletion concept empties it with the rest, and after a plain
 * deletion the outbox gives it up when it would go.
 *
 * Read again rather than lock first: a transaction that locks a row for update
 * before its first logged change, the deletion of a customer among them, would
 * wait for the locks of the business while the mail, holding them, waited for
 * that row.
 */
export class Overtaken extends Error {}

/** Runs the writing of a mail, and answers that nothing was written when it was overtaken. */
export async function unlessOvertaken<T>(
  write: () => Promise<readonly T[]>,
): Promise<readonly T[]> {
  try {
    return await write()
  } catch (error) {
    if (error instanceof Overtaken) {
      return []
    }

    throw error
  }
}
