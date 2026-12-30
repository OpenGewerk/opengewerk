import { type IsoDate, retentionOf, shippedRules } from '@opengewerk/domain'
import { idArray, type TenantTransaction } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'

import type { Touched } from './customer-erasure.js'

/**
 * The bank statements under the deletion concept (#1331): a voucher for
 * eight years after the end of the year the bank made it in (section 147 (1)
 * No. 4, (3) and (4) AO), and then a file of names, accounts and purposes
 * nobody needs. So one made in January over December goes a year later.
 */
export interface DueStatement {
  readonly statementId: string
  readonly fileName: string
  readonly madeOn: IsoDate
  readonly dueOn: IsoDate
}

/** The statements whose years are over today, of those named or of all. */
export async function dueStatements(
  tx: TenantTransaction,
  today: IsoDate,
  only?: readonly string[],
): Promise<DueStatement[]> {
  const { rows } = await tx.execute<{ id: string; file_name: string; made_on: string }>(sql`
    select s.id, s.file_name, s.made_on::text as made_on
      from bank_statements s
     where ${only === undefined ? sql`true` : sql`s.id = any(${idArray(only)})`}
     order by s.made_on, s.id`)

  return rows
    .map((row) => ({
      statementId: row.id,
      fileName: row.file_name,
      madeOn: row.made_on as IsoDate,
      dueOn: retentionOf('booking_vouchers', row.made_on as IsoDate, today, shippedRules).mayGoOn,
    }))
    .filter((statement) => statement.dueOn <= today)
}

/**
 * Takes a statement with its transactions, what they were booked as and, by
 * a trigger, its file. The line of the protocol that opens the locks for it
 * is written before. The bookings stay: none of them names the bank. Says
 * whose values the change log is to lose.
 */
export async function takeStatement(
  tx: TenantTransaction,
  statementId: string,
): Promise<Touched[]> {
  const gone = async (table: string, statement: ReturnType<typeof sql>): Promise<Touched> => ({
    table,
    ids: (await tx.execute<{ id: string }>(statement)).rows.map((row) => row.id),
  })

  await tx.execute(
    sql`delete from bank_links l using bank_transactions t
         where t.id = l.transaction_id and t.statement_id = ${statementId}`,
  )

  return [
    await gone(
      'bank_transactions',
      sql`delete from bank_transactions where statement_id = ${statementId} returning id`,
    ),
    await gone(
      'bank_statements',
      sql`delete from bank_statements where id = ${statementId} returning id`,
    ),
  ]
}
