import type { JournalEntryDraft, JournalEntryId, TenantId } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import { eq, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  book,
  bookingOf,
  BookingRefused,
  closePeriod,
  ownAccountsForBooking,
  reverse,
} from './journal.js'
import { journalEntries, journalLines } from './schema/index.js'
import { applicationDatabaseUrl, connect, refusedBy, resetToMigrated } from './test-database.js'
import { heldOpen, untilWaiting } from './test-locks.js'

/**
 * The journal has to hold where the application is not asked (#321): a
 * booking that does not balance, a line added afterwards, a change or a
 * removal, a booking into a closed month, also by the owner of the tables and
 * in two transactions at the same moment.
 */

let admin: Pool
let database: Database

const changedNot = 'OG016'
const holdsNotTogether = 'OG017'
const monthClosed = 'OG018'
const monthNotOver = 'OG019'
const closedStays = 'OG020'

/** A business of its own for a test, with SKR03 chosen. */
async function business(): Promise<TenantId> {
  const tenant = newId<'tenant'>()

  await admin.query("insert into tenants (id, name) values ($1, 'Elektro Buch GmbH')", [tenant])
  await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [tenant])

  return tenant
}

/** The bank balance at the start of a month, against the carryforward. */
function opening(bookedOn: string, amountCents = 1_000): JournalEntryDraft {
  return {
    kind: 'opening',
    bookedOn,
    documentDate: bookedOn,
    text: 'Saldovortrag Bank',
    lines: [
      { account: '1200', side: 'debit', amountCents, taxKey: null },
      { account: '9000', side: 'credit', amountCents, taxKey: null },
    ],
  }
}

/** A booking of the tenant through the application, as `lena`. */
function booked(tenant: TenantId, draft: JournalEntryDraft) {
  return database.forTenant({ tenantId: tenant, userId: 'lena' }, (tx) =>
    book(tx, { tenantId: tenant, chart: 'skr03', draft }),
  )
}

/**
 * A booking written the way `book` writes it, but past `journalEntryProblem`:
 * for the tests that ask the database itself what it refuses.
 */
function writtenPastTheRule(tenant: TenantId, draft: JournalEntryDraft) {
  return database.forTenant({ tenantId: tenant, userId: 'lena' }, async (tx) => {
    const [entry] = await tx
      .insert(journalEntries)
      .values({
        tenantId: tenant,
        chart: 'skr03',
        kind: draft.kind,
        bookedOn: draft.bookedOn,
        documentDate: draft.documentDate,
        text: draft.text,
      })
      .returning({ id: journalEntries.id })

    if (!entry) {
      throw new Error('The insert returned no booking')
    }

    await tx.insert(journalLines).values(
      draft.lines.map((line, index) => ({
        tenantId: tenant,
        entryId: entry.id,
        position: index + 1,
        account: line.account,
        side: line.side,
        amountCents: line.amountCents,
        taxKey: line.taxKey,
      })),
    )
    await tx
      .update(journalEntries)
      .set({ postedAt: new Date() })
      .where(eq(journalEntries.id, entry.id))

    return entry
  })
}

/** A transaction as the owner of the tables, past every grant and policy. */
async function asOwner<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await admin.connect()

  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')

    return result
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/** A refusal with the sentence the trigger raised, for the refusals that say why. */
async function refusedWith(write: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await write
  } catch (error) {
    for (const candidate of [error, (error as { cause?: unknown }).cause]) {
      const found = candidate as { code?: unknown; message?: unknown } | undefined

      if (typeof found?.code === 'string') {
        return { code: found.code, message: String(found.message) }
      }
    }

    // Not a refusal of the database: whatever broke is what the test reports.
    throw error
  }

  throw new Error('The database accepted a write that it should have refused')
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())
})

afterAll(async () => {
  try {
    await database.close()
  } finally {
    await admin.end()
  }
})

describe('a booking', () => {
  it('gets its number within its year from the database, from 1 and without holes, and who entered it', async () => {
    const tenant = await business()

    const first = await booked(tenant, opening('2026-01-01'))
    // A booking the database refuses takes its number back with it.
    await refusedBy(
      writtenPastTheRule(tenant, {
        ...opening('2026-01-02'),
        lines: opening('2026-01-02').lines.slice(0, 1),
      }),
    )
    const second = await booked(tenant, opening('2026-02-01'))
    const nextYear = await booked(tenant, opening('2027-01-01'))

    expect([first.number, second.number, nextYear.number]).toEqual([1, 2, 1])
    expect([first.year, nextYear.year]).toEqual([2026, 2027])

    const { rows } = await admin.query<{ created_by: string; sealed: boolean }>(
      'select created_by, posted_at is not null as sealed from journal_entries where id = $1',
      [first.id],
    )
    expect(rows[0]).toEqual({ created_by: 'lena', sealed: true })
  })

  it('is refused at its seal where debit and credit differ, by a single cent', async () => {
    const tenant = await business()
    const unequal = opening('2026-01-01')
    const refused = await refusedWith(
      writtenPastTheRule(tenant, {
        ...unequal,
        lines: [unequal.lines[0]!, { ...unequal.lines[1]!, amountCents: 999 }],
      }),
    )

    expect(refused).toMatchObject({ code: holdsNotTogether })
    expect(refused.message).toBe('Soll und Haben einer Buchung sind nicht gleich.')
  })

  it('goes through `book` only on accounts the business keeps, which the database cannot tell', async () => {
    const tenant = await business()
    // 1210 is a number of SKR03 that OpenGewerk does not ship, and this
    // business keeps no own account with it.
    const unkept: JournalEntryDraft = {
      ...opening('2026-01-01'),
      lines: [
        { account: '1210', side: 'debit', amountCents: 1_000, taxKey: null },
        { account: '9000', side: 'credit', amountCents: 1_000, taxKey: null },
      ],
    }

    const refused = await booked(tenant, unkept).then(
      () => null,
      (error: unknown) => error,
    )

    expect(refused).toBeInstanceOf(BookingRefused)
    expect((refused as Error).message).toBe('Ein Konto 1210 führt der Betrieb im SKR03 nicht.')

    // The database alone takes it, so that the check has to stand in `book`.
    await expect(writtenPastTheRule(tenant, unkept)).resolves.toBeDefined()
  })

  it('takes a line only with its booking, not into one another transaction is still writing', async () => {
    const tenant = await business()
    let id: string | undefined

    // A booking written and sealed in a transaction that stays open.
    const writing = heldOpen(database, tenant, async (tx) => {
      const entry = await book(tx, {
        tenantId: tenant,
        chart: 'skr03',
        draft: opening('2026-06-01'),
      })

      id = entry.id

      return entry
    })

    try {
      await writing.open

      const refused = await refusedWith(
        database.forTenant({ tenantId: tenant }, (tx) =>
          tx.insert(journalLines).values({
            tenantId: tenant,
            entryId: id as JournalEntryId,
            position: 3,
            account: '1200',
            side: 'debit',
            amountCents: 1,
            taxKey: null,
          }),
        ),
      )

      expect(refused.code).toBe(holdsNotTogether)
    } finally {
      writing.release()
      await writing.done
    }

    const { rows } = await admin.query<{ lines: number }>(
      'select count(*)::int as lines from journal_lines where entry_id = $1',
      [id],
    )
    expect(rows[0]?.lines).toBe(2)
  })

  it('takes no other taxation at its seal, not from the owner either (#1230)', async () => {
    const tenant = await business()
    const refused = await refusedBy(
      asOwner(async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text)
           values ($1, 'skr03', 'opening', '2026-01-01', '2026-01-01', 'Offen') returning id`,
          [tenant],
        )
        const id = rows[0]?.id

        await client.query(
          `insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
           values ($1, $2, 1, '1000', 'debit', 50), ($1, $2, 2, '9000', 'credit', 50)`,
          [tenant, id],
        )
        await client.query(
          'update journal_entries set posted_at = now(), cash_accounting = true where id = $1',
          [id],
        )
      }),
    )

    expect(refused).toMatchObject({ code: changedNot })
  })

  it('takes no other customer at its seal, not from the owner either (#1291)', async () => {
    const tenant = await business()
    const { rows: named } = await admin.query<{ id: string }>(
      `insert into customers (tenant_id, kind, name) values ($1, 'private', 'Berg'), ($1, 'private', 'Weber')
       returning id`,
      [tenant],
    )
    const sealed = (seal: string) =>
      asOwner(async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text, customer_id)
           values ($1, 'skr03', 'opening', '2026-01-01', '2026-01-01', 'Offen', $2) returning id`,
          [tenant, named[0]?.id],
        )
        const id = rows[0]?.id

        await client.query(
          `insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
           values ($1, $2, 1, '1000', 'debit', 50), ($1, $2, 2, '9000', 'credit', 50)`,
          [tenant, id],
        )
        await client.query(`update journal_entries set posted_at = now()${seal} where id = $1`, [
          id,
        ])

        return id
      })

    for (const other of [`, customer_id = '${String(named[1]?.id)}'`, ', customer_id = null']) {
      expect(await refusedBy(sealed(other)), other).toMatchObject({ code: changedNot })
    }

    // Sealed as it was entered, it keeps the one it names.
    const { rows: kept } = await admin.query(
      'select customer_id, posted_at is not null as posted from journal_entries where id = $1',
      [await sealed('')],
    )

    expect(kept).toEqual([{ customer_id: named[0]?.id, posted: true }])
  })

  it('does not commit unsealed, and takes no line after its seal', async () => {
    const tenant = await business()
    const unsealed = await refusedBy(
      database.forTenant({ tenantId: tenant }, (tx) =>
        tx.execute(sql`insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text)
                         values (${tenant}, 'skr03', 'opening', '2026-01-01', '2026-01-01', 'Offen')`),
      ),
    )
    expect(unsealed).toMatchObject({ code: holdsNotTogether })

    const entry = await booked(tenant, opening('2026-01-01'))
    // Two lines that balance each other would leave the sum alone: refused all the same.
    const added = await refusedBy(
      database.forTenant({ tenantId: tenant }, (tx) =>
        tx.execute(sql`insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
                         values (${tenant}, ${entry.id}, 3, '1000', 'debit', 50),
                                (${tenant}, ${entry.id}, 4, '9000', 'credit', 50)`),
      ),
    )
    expect(added).toMatchObject({ code: changedNot })
  })

  it('is changed and removed by no role, the owner of the tables included', async () => {
    const tenant = await business()
    const entry = await booked(tenant, opening('2026-01-01'))

    // The application has no grant for it at all.
    for (const statement of [
      sql`update journal_entries set text = 'Anders' where id = ${entry.id}`,
      sql`delete from journal_entries where id = ${entry.id}`,
      sql`update journal_lines set amount_cents = 1 where entry_id = ${entry.id}`,
      sql`delete from journal_lines where entry_id = ${entry.id}`,
    ]) {
      const refused = await refusedBy(
        database.forTenant({ tenantId: tenant }, (tx) => tx.execute(statement)),
      )

      expect(refused.code).toBe('42501')
    }

    // Sealing once more is a change as well.
    expect(
      await refusedBy(
        database.forTenant({ tenantId: tenant }, (tx) =>
          tx.execute(sql`update journal_entries set posted_at = now() where id = ${entry.id}`),
        ),
      ),
    ).toMatchObject({ code: changedNot })

    // The owner has every grant, and the triggers refuse.
    for (const statement of [
      ['update journal_entries set text = $2 where id = $1', [entry.id, 'Anders']],
      ['update journal_entries set posted_at = null where id = $1', [entry.id]],
      ['delete from journal_entries where id = $1', [entry.id]],
      ['update journal_lines set amount_cents = 1 where entry_id = $1', [entry.id]],
      ['delete from journal_lines where entry_id = $1', [entry.id]],
    ] as const) {
      const refused = await refusedBy(
        asOwner((client) => client.query(statement[0], [...statement[1]])),
      )

      expect(refused, statement[0]).toMatchObject({ code: changedNot })
    }

    for (const table of ['journal_entries', 'journal_lines', 'journal_periods']) {
      expect(
        await refusedBy(asOwner((client) => client.query(`truncate ${table} cascade`))),
        table,
      ).toMatchObject({
        code: changedNot,
      })
    }

    const { rows } = await admin.query<{ text: string; lines: number }>(
      `select text, (select count(*)::int from journal_lines where entry_id = $1) as lines
         from journal_entries where id = $1`,
      [entry.id],
    )
    expect(rows[0]).toEqual({ text: 'Saldovortrag Bank', lines: 2 })
  })

  it('keeps the chart of the business and every own account it is booked on', async () => {
    // A business without an own account: the key of the booking is the one that holds.
    const plain = await business()

    await booked(plain, opening('2026-01-01'))

    const choice = await refusedBy(
      database.forTenant({ tenantId: plain }, (tx) =>
        tx.execute(sql`update chart_choices set chart = 'skr04' where tenant_id = ${plain}`),
      ),
    )
    expect(choice).toMatchObject({
      code: '23503',
      constraint: 'journal_entries_in_chart_of_tenant',
    })

    const tenant = await business()

    await admin.query(
      "insert into own_accounts (tenant_id, chart, number, name) values ($1, 'skr03', '1210', 'Zweite Bank')",
      [tenant],
    )
    await booked(tenant, {
      ...opening('2026-01-01'),
      lines: [
        { account: '1210', side: 'debit', amountCents: 500, taxKey: null },
        { account: '9000', side: 'credit', amountCents: 500, taxKey: null },
      ],
    })

    const removed = await refusedBy(
      database.forTenant({ tenantId: tenant }, (tx) =>
        tx.execute(sql`delete from own_accounts where tenant_id = ${tenant} and number = '1210'`),
      ),
    )
    // restrict_violation: the key is `on delete restrict`.
    expect(removed).toMatchObject({
      code: '23001',
      constraint: 'journal_lines_own_account_in_tenant',
    })
  })
})

describe('an own account', () => {
  it('keeps its number and its chart, so that a reversal finds it again, and changes its name', async () => {
    const tenant = await business()

    await admin.query(
      "insert into own_accounts (tenant_id, chart, number, name) values ($1, 'skr03', '1210', 'Zweite Bank')",
      [tenant],
    )

    const asTheApplication = (statement: ReturnType<typeof sql>) =>
      database.forTenant({ tenantId: tenant }, (tx) => tx.execute(statement))

    // insufficient_privilege: the application may write the name only.
    for (const change of [
      sql`update own_accounts set number = '1211' where tenant_id = ${tenant}`,
      sql`update own_accounts set chart = 'skr04' where tenant_id = ${tenant}`,
    ]) {
      expect(await refusedBy(asTheApplication(change))).toMatchObject({ code: '42501' })
    }

    await asTheApplication(
      sql`update own_accounts set name = 'Bank Süd', updated_at = now() where tenant_id = ${tenant}`,
    )

    const { rows } = await admin.query<{ number: string; name: string }>(
      'select number, name from own_accounts where tenant_id = $1',
      [tenant],
    )
    expect(rows).toEqual([{ number: '1210', name: 'Bank Süd' }])
  })
})

describe('a reversal', () => {
  it('cancels a booking, names it, and turns its lines round', async () => {
    const tenant = await business()
    const entry = await booked(tenant, opening('2026-01-01'))
    const reversal = await database.forTenant({ tenantId: tenant }, (tx) =>
      reverse(tx, tenant, entry, 'skr03', '2026-01-15'),
    )

    expect(reversal).toMatchObject({ kind: 'reversal', reverses: entry.id, number: 2 })
    expect(reversal.lines.map((line) => [line.account, line.side])).toEqual([
      ['1200', 'credit'],
      ['9000', 'debit'],
    ])
    expect(
      await database.forTenant({ tenantId: tenant }, (tx) => bookingOf(tx, entry.id)),
    ).toMatchObject({ reversedBy: reversal.id })
  })

  it('is refused where its lines are not those of the booking turned round', async () => {
    const tenant = await business()
    const entry = await booked(tenant, opening('2026-01-01', 1_000))
    const refused = await refusedWith(
      database.forTenant({ tenantId: tenant }, (tx) =>
        reverse(
          tx,
          tenant,
          { ...entry, lines: opening('2026-01-01', 900).lines },
          'skr03',
          '2026-01-15',
        ),
      ),
    )

    expect(refused).toMatchObject({ code: holdsNotTogether })
    expect(refused.message).toBe(
      'Ein Storno kehrt genau die Zeilen der Buchung um, die es aufhebt.',
    )
  })

  it('goes only on a sealed booking, so that no line comes after it', async () => {
    const tenant = await business()
    const refused = await refusedWith(
      database.forTenant({ tenantId: tenant }, async (tx) => {
        const original = await tx.execute<{ id: string }>(
          sql`insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text)
                values (${tenant}, 'skr03', 'opening', '2026-01-01', '2026-01-01', 'Offen') returning id`,
        )

        return tx.execute(
          sql`insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text, reverses_id)
                values (${tenant}, 'skr03', 'reversal', '2026-01-02', '2026-01-02', 'Storno', ${original.rows[0]?.id})`,
        )
      }),
    )

    expect(refused).toEqual({
      code: holdsNotTogether,
      message: 'Storniert wird eine versiegelte Buchung.',
    })
  })

  it('goes on a booking written before it, and not before its day', async () => {
    const tenant = await business()
    const entry = await booked(tenant, opening('2026-01-10'))

    // A reversal first and its booking after it, in one statement.
    const later = newId<'journal-entry'>()
    const first = await refusedWith(
      database.forTenant({ tenantId: tenant }, (tx) =>
        tx.execute(
          sql`insert into journal_entries (id, tenant_id, chart, kind, booked_on, document_date, text, reverses_id)
                values (${newId<'journal-entry'>()}, ${tenant}, 'skr03', 'reversal', '2026-01-12', '2026-01-12', 'Storno', ${later}),
                       (${later}, ${tenant}, 'skr03', 'opening', '2026-01-11', '2026-01-11', 'Später', null)`,
        ),
      ),
    )
    expect(first).toEqual({
      code: holdsNotTogether,
      message: 'Die Buchung, die storniert wird, gibt es nicht.',
    })

    const before = await refusedWith(
      database.forTenant({ tenantId: tenant }, (tx) =>
        reverse(tx, tenant, entry, 'skr03', '2026-01-09'),
      ),
    )
    expect(before).toEqual({
      code: holdsNotTogether,
      message: 'Ein Storno steht nicht vor der Buchung, die es aufhebt.',
    })
  })

  it('cancels another booking and not itself', async () => {
    const tenant = await business()
    const id = newId<'journal-entry'>()
    const refused = await refusedWith(
      database.forTenant({ tenantId: tenant }, (tx) =>
        tx.execute(
          sql`insert into journal_entries (id, tenant_id, chart, kind, booked_on, document_date, text, reverses_id)
                values (${id}, ${tenant}, 'skr03', 'reversal', '2026-01-02', '2026-01-02', 'Storno', ${id})`,
        ),
      ),
    )

    expect(refused).toEqual({
      code: holdsNotTogether,
      message: 'Ein Storno hebt eine andere Buchung auf.',
    })
  })

  it('is one per booking, and itself not reversed', async () => {
    const tenant = await business()
    const entry = await booked(tenant, opening('2026-01-01'))
    const reversal = await database.forTenant({ tenantId: tenant }, (tx) =>
      reverse(tx, tenant, entry, 'skr03', '2026-01-15'),
    )

    expect(
      await refusedBy(
        database.forTenant({ tenantId: tenant }, (tx) =>
          reverse(tx, tenant, entry, 'skr03', '2026-01-16'),
        ),
      ),
    ).toMatchObject({ code: '23505', constraint: 'journal_entries_reversal' })

    const twice = await refusedWith(
      database.forTenant({ tenantId: tenant }, (tx) =>
        reverse(tx, tenant, reversal, 'skr03', '2026-01-16'),
      ),
    )
    expect(twice).toMatchObject({ code: holdsNotTogether })
    expect(twice.message).toBe('Ein Storno wird nicht storniert.')
  })
})

describe('a closed month', () => {
  it('takes no booking any more, and the months around it still do', async () => {
    const tenant = await business()

    await database.forTenant({ tenantId: tenant, userId: 'lena' }, (tx) =>
      closePeriod(tx, tenant, { year: 2026, month: 2 }),
    )

    const refused = await refusedWith(booked(tenant, opening('2026-02-28')))
    expect(refused).toMatchObject({ code: monthClosed })
    expect(refused.message).toBe(
      'Der Monat 02/2026 ist festgeschrieben und nimmt keine Buchung mehr an.',
    )

    await booked(tenant, opening('2026-01-31'))
    await booked(tenant, opening('2026-03-01'))

    const { rows } = await admin.query<{ locked_by: string }>(
      'select locked_by from journal_periods where tenant_id = $1',
      [tenant],
    )
    expect(rows).toEqual([{ locked_by: 'lena' }])
  })

  it('is closed only once it is over, in Germany', async () => {
    const tenant = await business()
    const { rows } = await admin.query<{ year: number; month: number }>(
      `select extract(year from now() at time zone 'Europe/Berlin')::int as year,
              extract(month from now() at time zone 'Europe/Berlin')::int as month`,
    )
    const current = rows[0]!

    expect(
      await refusedBy(
        database.forTenant({ tenantId: tenant }, (tx) => closePeriod(tx, tenant, current)),
      ),
    ).toMatchObject({ code: monthNotOver })
  })

  it('does not open again, for nobody', async () => {
    const tenant = await business()

    await database.forTenant({ tenantId: tenant }, (tx) =>
      closePeriod(tx, tenant, { year: 2026, month: 1 }),
    )

    expect(
      await refusedBy(
        database.forTenant({ tenantId: tenant }, (tx) =>
          tx.execute(sql`delete from journal_periods where tenant_id = ${tenant}`),
        ),
      ),
    ).toMatchObject({ code: '42501' })

    for (const statement of [
      'delete from journal_periods where tenant_id = $1',
      'update journal_periods set month = 3 where tenant_id = $1',
    ]) {
      expect(
        await refusedBy(asOwner((client) => client.query(statement, [tenant]))),
        statement,
      ).toMatchObject({ code: closedStays })
    }

    expect(
      await refusedBy(
        database.forTenant({ tenantId: tenant }, (tx) =>
          closePeriod(tx, tenant, { year: 2026, month: 1 }),
        ),
      ),
    ).toMatchObject({ code: '23505', constraint: 'journal_periods_month' })
  })

  it('lets no booking slip in that read the month as open while it was closed', async () => {
    const tenant = await business()

    // The closing holds the lock of the year and has not committed yet.
    const closing = heldOpen(database, tenant, (tx) =>
      closePeriod(tx, tenant, { year: 2026, month: 3 }),
    )
    await closing.open

    const booking = refusedBy(booked(tenant, opening('2026-03-15')))

    try {
      await untilWaiting(admin, booking)
    } finally {
      closing.release()
      // Both end before the test does, whatever happened to them.
      await Promise.allSettled([closing.done, booking])
    }

    await closing.done
    expect(await booking).toMatchObject({ code: monthClosed })
  })

  it('waits for a booking that is on its way, which then stands in the month', async () => {
    const tenant = await business()

    const booking = heldOpen(database, tenant, (tx) =>
      book(tx, { tenantId: tenant, chart: 'skr03', draft: opening('2026-04-10') }),
    )
    await booking.open

    const closing = database.forTenant({ tenantId: tenant }, (tx) =>
      closePeriod(tx, tenant, { year: 2026, month: 4 }),
    )
    try {
      await untilWaiting(admin, closing)
    } finally {
      booking.release()
      // Both end before the test does, whatever happened to them.
      await Promise.allSettled([booking.done, closing])
    }

    await booking.done
    await closing

    const { rows } = await admin.query<{ count: number }>(
      "select count(*)::int as count from journal_entries where tenant_id = $1 and booked_on = '2026-04-10'",
      [tenant],
    )
    expect(rows[0]?.count).toBe(1)
  })
})

describe('an own account a booking is checked against', () => {
  it('is removed only after the booking, and then refused by the key of its line', async () => {
    const tenant = await business()

    await admin.query(
      "insert into own_accounts (tenant_id, chart, number, name) values ($1, 'skr03', '1210', 'Zweite Bank')",
      [tenant],
    )

    let proceed = (): void => undefined
    const gate = new Promise<void>((resolve) => {
      proceed = resolve
    })
    let checked = (): void => undefined
    const read = new Promise<void>((resolve) => {
      checked = resolve
    })
    // The booking reads the own accounts it is checked against, as the route
    // does, and is held between that and writing its lines.
    const booking = database.forTenant({ tenantId: tenant }, async (tx) => {
      expect(await ownAccountsForBooking(tx, 'skr03')).toEqual(new Set(['1210']))
      checked()
      await gate

      return book(tx, {
        tenantId: tenant,
        chart: 'skr03',
        draft: {
          ...opening('2026-01-01'),
          lines: [
            { account: '1210', side: 'debit', amountCents: 500, taxKey: null },
            { account: '9000', side: 'credit', amountCents: 500, taxKey: null },
          ],
        },
      })
    })

    // A booking that fails before it read would otherwise leave this waiting.
    await Promise.race([read, booking])

    const removal = refusedBy(
      database.forTenant({ tenantId: tenant }, (tx) =>
        tx.execute(sql`delete from own_accounts where tenant_id = ${tenant} and number = '1210'`),
      ),
    )

    try {
      await untilWaiting(admin, removal)
    } finally {
      proceed()
      // Both end before the test does, whatever happened to them.
      await Promise.allSettled([booking, removal])
    }

    await booking

    expect(await removal).toMatchObject({
      code: '23001',
      constraint: 'journal_lines_own_account_in_tenant',
    })
  })
})

describe('two bookings at the same moment', () => {
  it('get one number each, in the order they were written', async () => {
    const tenant = await business()

    const first = heldOpen(database, tenant, (tx) =>
      book(tx, { tenantId: tenant, chart: 'skr03', draft: opening('2026-05-01') }),
    )
    await first.open

    const second = booked(tenant, opening('2026-05-02'))

    try {
      await untilWaiting(admin, second)
    } catch (error) {
      first.release()
      // Both end before the test does, whatever happened to them.
      await Promise.allSettled([first.done, second])

      throw error
    }

    first.release()

    // Both end before the test does, also when one of them fails.
    const [one, two] = await Promise.allSettled([first.done, second])

    if (one.status === 'rejected') {
      throw one.reason
    }

    if (two.status === 'rejected') {
      throw two.reason
    }

    expect([one.value.number, two.value.number]).toEqual([1, 2])
  })
})
