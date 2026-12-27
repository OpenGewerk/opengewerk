import type { Pool } from 'pg'

/**
 * The time of the database, for a test that asks whether something fell between
 * two moments. As text: a `Date` cuts the microseconds off, and what happened
 * just before would come out as later. What the server wrote went through a
 * `Date`, though, so the earlier of the two is cut to the millisecond as well.
 */
export async function databaseTime(pool: Pool): Promise<string> {
  const { rows } = await pool.query<{ now: string }>('select clock_timestamp()::text as now')
  const now = rows[0]?.now

  if (now === undefined) {
    throw new Error('The database gave no time.')
  }

  return now
}
