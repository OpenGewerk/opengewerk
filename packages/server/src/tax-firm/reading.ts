import {
  type AccountKind,
  type AccountPurpose,
  bookingPairs,
  type Chart,
  chartData,
  chartLabels,
  type IsoDate,
  isCalendarDay,
  journalEntryKindLabels,
  type JournalEntryKind,
  type JournalLine,
  payableKinds,
  rangeOf,
  shippedAccountOn,
  type VatReturnLine,
} from '@opengewerk/domain'
import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { type SQL, sql } from 'drizzle-orm'

import { chosenChartOf } from '../database/document-bookings.js'
import { closedPeriodsOf } from '../database/journal.js'
import { parameterAt } from '../database/parameters.js'
import { notRestricted } from '../privacy/customer-erasure.js'
import { vatReturnOn, vatReturnsOf } from '../vat-return/vat-returns.js'
import { badCursor, ContractRefusal, type Page } from './door.js'

/**
 * What a connected tax firm reads (#352), in the words of the contract
 * `opengewerk-api-spec`: the journal as pairs of accounts, the accounts and
 * their balances, what is open on a day, and the months with the VAT return.
 * Every amount is in cents and every value that has nothing is left out.
 */

const currency = 'EUR'
/** The last day there is, for what has none: it sorts behind every other. */
const noDay = '9999-12-31'

const day = (column: SQL) => sql`to_char(${column}, 'YYYY-MM-DD')`
const moment = (column: SQL) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`

async function read<Row extends Record<string, unknown>>(
  tx: TenantTransaction,
  query: SQL,
): Promise<readonly Row[]> {
  return (await tx.execute(query)).rows as unknown as readonly Row[]
}

/** A day the contract asks for, from the query of the request. */
export function dayAsked(query: Readonly<Record<string, unknown>>, name: string): IsoDate {
  const value = query[name]

  if (value === undefined || value === '') {
    throw new ContractRefusal(400, 'parameter_missing', `${name} fehlt.`, name)
  }

  if (!isCalendarDay(value)) {
    throw new ContractRefusal(
      400,
      'parameter_invalid',
      `${name} ist kein Tag wie 2027-03-31.`,
      name,
    )
  }

  return value
}

/** Where a list goes on: the place of its last item, as text nobody has to read. */
const cursorAt = (place: string) => Buffer.from(place).toString('base64url')
const placeAt = (cursor: string) => Buffer.from(cursor, 'base64url').toString('utf8')

/** One page of a list that is read whole, sorted by `placeOf`. */
function pageOf<Item>(
  items: readonly Item[],
  placeOf: (item: Item) => string,
  { limit, cursor }: Page,
): { readonly items: readonly Item[]; readonly next_cursor: string | null } {
  const placed = items
    .map((item) => ({ item, place: placeOf(item) }))
    .sort((one, other) => (one.place < other.place ? -1 : one.place > other.place ? 1 : 0))
  const after = cursor === null ? null : placeAt(cursor)

  // Only what is written the way a page writes it: the rest would be read as some place in the list.
  if (after !== null && (after === '' || cursorAt(after) !== cursor)) {
    throw badCursor()
  }

  const rest = after === null ? placed : placed.filter(({ place }) => place > after)
  const last = rest[limit - 1]

  return {
    items: rest.slice(0, limit).map(({ item }) => item),
    next_cursor: rest.length > limit && last !== undefined ? cursorAt(last.place) : null,
  }
}

// --- The journal -------------------------------------------------------------------------------

interface EntryRow extends Record<string, unknown> {
  readonly id: string
  readonly year: number
  readonly number: number
  readonly bookedOn: string
  readonly documentDate: string
  readonly kind: string
  readonly text: string
  readonly reverses: string | null
  readonly reversedBy: string | null
  readonly documentId: string | null
  readonly documentNumber: string | null
  readonly lockedAt: string | null
  readonly createdAt: string
  readonly lines: readonly JournalLine[]
}

/** The name of a pair of a booking: the booking, and the pair's place in it. */
const pairId = (entryId: string, index: number) =>
  `${entryId}:${String(index + 1).padStart(3, '0')}`

/** The pairs of a booking by their names, as `GET /documents/{id}` lists them too. */
export async function pairIdsOf(
  tx: TenantTransaction,
  entryIds: readonly string[],
): Promise<readonly string[]> {
  const rows = await entriesWhere(tx, sql`e.id = any(${sql.param(entryIds)}::uuid[])`, 1000)

  return rows.flatMap((row) => bookingPairs(row.lines).map((_, index) => pairId(row.id, index)))
}

function entriesWhere(
  tx: TenantTransaction,
  which: SQL,
  limit: number,
): Promise<readonly EntryRow[]> {
  return read<EntryRow>(
    tx,
    sql`select e.id, e.year, e.number, ${day(sql`e.booked_on`)} as "bookedOn",
               ${day(sql`e.document_date`)} as "documentDate", e.kind, e.text,
               e.reverses_id as reverses, r.id as "reversedBy",
               coalesce(d.id, i.id) as "documentId", coalesce(d.number, i.number) as "documentNumber",
               ${moment(sql`p.locked_at`)} as "lockedAt", ${moment(sql`e.created_at`)} as "createdAt",
               (select json_agg(json_build_object('account', l.account, 'side', l.side,
                                                  'amountCents', l.amount_cents, 'taxKey', l.tax_key)
                                order by l.position)
                  from journal_lines l where l.tenant_id = e.tenant_id and l.entry_id = e.id) as lines
          from journal_entries e
          left join journal_entries r on r.tenant_id = e.tenant_id and r.reverses_id = e.id
          left join documents d on d.tenant_id = e.tenant_id and d.id = e.document_id
          left join lateral (
            select i.id, i.number from incoming_invoices i
             where i.tenant_id = e.tenant_id
               and coalesce(e.reverses_id, e.id) in (i.journal_entry_id, i.own_tax_entry_id, i.service_tax_entry_id)
             limit 1) i on true
          left join journal_periods p
            on p.tenant_id = e.tenant_id and p.year = extract(year from e.booked_on)
               and p.month = extract(month from e.booked_on)
         where ${which}
         order by e.booked_on, e.id
         limit ${limit}`,
  )
}

/** The bookings of a time, a pair of accounts each, by their day and then by name. */
export async function journalPage(
  tx: TenantTransaction,
  from: IsoDate,
  to: IsoDate,
  { limit, cursor }: Page,
) {
  const [, afterDay = '', after = '', afterEntry = ''] =
    (cursor === null ? null : /^(\S+) (([0-9a-f-]+):\d{3})$/.exec(placeAt(cursor))) ?? []

  if (cursor !== null && !(isCalendarDay(afterDay) && isUuid(afterEntry))) {
    throw badCursor()
  }

  // Every booking has a pair. One more than asked for says whether the list goes on, and
  // another is for the booking of the cursor, of which nothing may be left.
  const rows = await entriesWhere(
    tx,
    sql`e.booked_on between ${from} and ${to} and ${
      cursor === null
        ? sql`true`
        : sql`(e.booked_on, e.id) >= (${afterDay}::date, ${afterEntry}::uuid)`
    }`,
    limit + 2,
  )
  const items = rows
    .flatMap((row) =>
      bookingPairs(row.lines).map((pair, index) => ({
        id: pairId(row.id, index),
        // The contract names it once the month is closed and nothing can come between any more.
        entry_number: row.lockedAt === null ? null : `${String(row.year)}-${String(row.number)}`,
        booking_date: row.bookedOn,
        document_date: row.documentDate,
        period: row.bookedOn.slice(0, 7),
        debit_account: pair.debit,
        credit_account: pair.credit,
        amount_cents: pair.amountCents,
        currency,
        tax_key: pair.taxKey,
        text: row.text,
        document_id: row.documentId,
        document_number: row.documentNumber,
        is_locked: row.lockedAt !== null,
        locked_at: row.lockedAt,
        // A reversal has the lines of its booking turned round, pair by pair.
        reverses_entry_id: row.reverses === null ? null : pairId(row.reverses, index),
        reversed_by_entry_id: row.reversedBy === null ? null : pairId(row.reversedBy, index),
        created_at: row.createdAt,
        source: journalEntryKindLabels[row.kind as JournalEntryKind],
      })),
    )
    .filter((item) => cursor === null || `${item.booking_date} ${item.id}` > `${afterDay} ${after}`)
  const last = items[limit - 1]

  return {
    items: items.slice(0, limit),
    next_cursor:
      items.length > limit && last !== undefined
        ? cursorAt(`${last.booking_date} ${last.id}`)
        : null,
  }
}

// --- Accounts and balances -------------------------------------------------------------------

const purposeTypes: Readonly<Partial<Record<AccountPurpose, string>>> = {
  receivables: 'receivable',
  payables: 'payable',
}

const kindTypes: Readonly<Record<AccountKind, string>> = {
  asset: 'asset',
  liability: 'liability',
  equity: 'equity',
  private: 'equity',
  revenue: 'revenue',
  expense: 'expense',
  carryforward: 'other',
}

const typeOf = (chart: Chart, number: string, purpose: AccountPurpose | undefined): string =>
  purpose === undefined
    ? kindTypes[rangeOf(chart, number).kind]
    : (purposeTypes[purpose] ??
      (/_vat_|^vat_/.test(purpose) ? 'tax' : kindTypes[rangeOf(chart, number).kind]))

async function ownNames(tx: TenantTransaction, chart: Chart): Promise<ReadonlyMap<string, string>> {
  const rows = await read<{ number: string; name: string }>(
    tx,
    sql`select number, name from own_accounts where chart = ${chart}`,
  )

  return new Map(rows.map((row) => [row.number, row.name]))
}

/** The accounts the business books on, the shipped ones and its own. */
export async function accountsPage(tx: TenantTransaction, today: IsoDate, page: Page) {
  const chart = await chosenChartOf(tx)

  if (chart === null) {
    return { items: [], next_cursor: null }
  }

  const shipped = chartData(chart).accounts.filter(
    ({ number }) => shippedAccountOn(chart, number, today) !== undefined,
  )
  const items = [
    ...shipped.map(({ number }) => {
      const account = shippedAccountOn(chart, number, today)

      return {
        number,
        name: account?.name ?? number,
        chart_of_accounts: chartLabels[chart],
        account_type: typeOf(chart, number, account?.purpose),
        is_automatic_account: (account?.automatic ?? null) !== null,
        is_active: true,
      }
    }),
    ...[...(await ownNames(tx, chart))].map(([number, name]) => ({
      number,
      name,
      chart_of_accounts: chartLabels[chart],
      account_type: typeOf(chart, number, undefined),
      is_active: true,
    })),
  ]

  return pageOf(items, (item) => item.number, page)
}

/**
 * The balance of every account that was booked on up to a day. What a
 * balance sheet carries over opens with what it held before the year; a
 * revenue, an expense and a withdrawal begin every year at nothing.
 */
export async function balancesPage(tx: TenantTransaction, on: IsoDate, page: Page) {
  const first = `${on.slice(0, 4)}-01-01`
  const rows = await read<{
    account: string
    chart: Chart
    before: string
    debit: string
    credit: string
  }>(
    tx,
    sql`select l.account, e.chart,
               coalesce(sum(case l.side when 'debit' then l.amount_cents else -l.amount_cents end)
                          filter (where e.booked_on < ${first}), 0) as before,
               coalesce(sum(l.amount_cents)
                          filter (where l.side = 'debit' and e.booked_on >= ${first}), 0) as debit,
               coalesce(sum(l.amount_cents)
                          filter (where l.side = 'credit' and e.booked_on >= ${first}), 0) as credit
          from journal_entries e
          join journal_lines l on l.tenant_id = e.tenant_id and l.entry_id = e.id
         where e.booked_on <= ${on}
         group by l.account, e.chart`,
  )
  const names = new Map<Chart, ReadonlyMap<string, string>>()

  for (const { chart } of rows) {
    names.set(chart, names.get(chart) ?? (await ownNames(tx, chart)))
  }

  return pageOf(
    rows.map((row) => {
      const { kind } = rangeOf(row.chart, row.account)
      const carried = !['revenue', 'expense', 'private'].includes(kind)
      const [opening, debit, credit] = [
        carried ? Number(row.before) : 0,
        Number(row.debit),
        Number(row.credit),
      ]

      return {
        account_number: row.account,
        account_name:
          shippedAccountOn(row.chart, row.account, on)?.name ??
          names.get(row.chart)?.get(row.account) ??
          row.account,
        as_of_date: on,
        opening_balance_cents: opening,
        debit_total_cents: debit,
        credit_total_cents: credit,
        balance_cents: opening + debit - credit,
        currency,
      }
    }),
    (item) => item.account_number,
    page,
  )
}

// --- Open items -----------------------------------------------------------------------------

/** Whether an invoice or a reminder was cancelled by the end of a day, and not whether it is today. */
const cancelledBy = (invoice: 'd' | 'f', on: IsoDate) =>
  sql`exists (select 1 from documents x
               where x.tenant_id = ${sql.raw(invoice)}.tenant_id
                 and x.predecessor_document_id = ${sql.raw(invoice)}.id
                 and x.kind in ('cancellation_invoice', 'dunning_cancellation')
                 and x.number is not null and x.deleted_at is null and x.document_date <= ${on})`

const kindsOf = (kinds: readonly string[]) => sql.raw(kinds.map((kind) => `'${kind}'`).join(', '))

/**
 * What was open at the end of a day: every invoice written by then, less its
 * corrections and what came in by then. What was cancelled, reversed or
 * taken off by a final invoice only later is still open on that day. The
 * invoices of a customer restricted on a request for deletion are left out,
 * as everywhere (Art. 18 DSGVO).
 */
export async function openItemsPage(tx: TenantTransaction, on: IsoDate, page: Page) {
  const ours = await read<Open>(
    tx,
    // What the final invoices of the day take off, worked out once and looked up: gone through
    // anew for every invoice, twenty thousand of them took seconds.
    sql`with taken as materialized (
          select f.tenant_id, deducted ->> 'number' as number
            from documents f
            join document_snapshots fs on fs.tenant_id = f.tenant_id and fs.document_id = f.id
            cross join lateral jsonb_array_elements(
              case jsonb_typeof(fs.content -> 'deductions')
                when 'array' then fs.content -> 'deductions' else '[]'::jsonb end) deducted
           where f.kind = 'final_invoice' and f.number is not null and f.deleted_at is null
             and f.document_date <= ${on} and not ${cancelledBy('f', on)})
        select d.id, 'receivable' as type, c.name, d.number,
               ${day(sql`d.document_date`)} as "documentDate",
               s.content -> 'paymentTerm' ->> 'dueOn' as "dueOn",
               (s.content -> 'billed' ->> 'grossCents')::bigint as billed,
               coalesce((select sum((cs.content -> 'billed' ->> 'grossCents')::bigint)
                           from documents cd
                           join document_snapshots cs on cs.tenant_id = cd.tenant_id and cs.document_id = cd.id
                          where cd.tenant_id = d.tenant_id and cd.predecessor_document_id = d.id
                            and cd.kind = 'credit_note' and cd.number is not null
                            and cd.deleted_at is null and cd.document_date <= ${on}), 0) as corrected,
               coalesce((select sum(case a.kind when 'release' then -a.amount_cents
                                                else a.amount_cents + a.discount_cents end)
                           from payment_allocations a
                           join payments p on p.tenant_id = a.tenant_id and p.id = a.payment_id
                          where a.tenant_id = d.tenant_id and a.document_id = d.id
                            and a.kind in ('invoice', 'release') and a.allocated_on <= ${on}
                            and (p.reversed_on is null or p.reversed_on > ${on})), 0) as settled
          from documents d
          join document_snapshots s on s.tenant_id = d.tenant_id and s.document_id = d.id
          join customers c on c.tenant_id = d.tenant_id and c.id = d.customer_id
         where d.deleted_at is null and d.number is not null and d.kind in (${kindsOf(payableKinds)})
           and d.document_date <= ${on} and ${notRestricted(sql`d.customer_id`)}
           and not ${cancelledBy('d', on)}
           and not exists (select 1 from taken t
                            where t.tenant_id = d.tenant_id and t.number = d.number)`,
  )
  const theirs = await read<Open>(
    tx,
    sql`select i.id, 'payable' as type, s.name, i.number,
               ${day(sql`i.issued_on`)} as "documentDate", ${day(sql`i.due_on`)} as "dueOn",
               case when i.credit_note then -i.gross_cents else i.gross_cents end as billed,
               0 as corrected,
               coalesce((select sum(case when i.credit_note then -(p.amount_cents + p.discount_cents)
                                         else p.amount_cents + p.discount_cents end)
                           from incoming_payments p
                          where p.tenant_id = i.tenant_id and p.invoice_id = i.id and p.paid_on <= ${on}
                            and (p.cancelled_at is null
                                 or (p.cancelled_at at time zone 'Europe/Berlin')::date > ${on})), 0) as settled
          from incoming_invoices i
          join suppliers s on s.tenant_id = i.tenant_id and s.id = i.supplier_id
         where i.issued_on <= ${on}
           and (i.state = 'approved'
                -- The day it was cancelled is the one its booking was reversed at.
                or (i.state = 'cancelled'
                    and exists (select 1 from journal_entries r
                                 where r.tenant_id = i.tenant_id and r.reverses_id = i.journal_entry_id
                                   and (r.created_at at time zone 'Europe/Berlin')::date > ${on})))`,
  )

  return pageOf(
    [...ours, ...theirs].flatMap((row) => {
      const amount = Number(row.billed) + Number(row.corrected)
      const left = amount - Number(row.settled)
      // An invoice of the business is never owed less than nothing, as the office shows it
      // (`openItemOf`); what a customer paid too much is his credit. A supplier's credit note is.
      const open = row.type === 'receivable' ? Math.max(left, 0) : left

      return open === 0
        ? []
        : [
            {
              id: row.id,
              type: row.type,
              partner_name: row.name,
              document_number: row.number,
              document_id: row.id,
              document_date: row.documentDate,
              due_date: row.dueOn,
              amount_cents: amount,
              open_amount_cents: open,
              currency,
            },
          ]
    }),
    (item) => `${item.due_date ?? noDay} ${item.id}`,
    page,
  )
}

interface Open extends Record<string, unknown> {
  readonly id: string
  readonly type: 'receivable' | 'payable'
  readonly name: string
  readonly number: string
  readonly documentDate: string
  readonly dueOn: string | null
  readonly billed: string
  readonly corrected: string
  readonly settled: string
}

// --- The months -----------------------------------------------------------------------------

const lastDay = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
const two = (value: number) => String(value).padStart(2, '0')

/**
 * Whether a line of the return holds turnover that is taxable: at whatever
 * rate, nothing (section 12 (3) UStG) among them, and what the customer owes
 * the tax for (section 13b, field 60).
 */
const holdsTurnover = (line: VatReturnLine) => line.section === 'taxable' || line.baseField === '60'

/**
 * The months since the first booking with whether they are closed, and the
 * VAT return at the month or the quarter it is made for. Only a page of them
 * is worked out: each return goes through the bookings of its time.
 */
export async function periodsPage(
  tx: TenantTransaction,
  today: IsoDate,
  year: number | null,
  page: Page,
) {
  const [begun] = await read<{ first: string | null }>(
    tx,
    sql`select ${day(sql`min(booked_on)`)} as first from journal_entries`,
  )
  const first = begun?.first ?? today
  const years = Array.from(
    { length: Number(today.slice(0, 4)) - Number(first.slice(0, 4)) + 1 },
    (_, index) => Number(first.slice(0, 4)) + index,
  ).filter((each) => year === null || each === year)
  const found = []

  for (const each of years) {
    const closed = new Map(
      (await closedPeriodsOf(tx, each)).map((row) => [row.month, row.lockedAt]),
    )
    const returns = (await vatReturnsOf(tx, each, today)).periods.filter(
      ({ state }) => state !== 'before',
    )

    for (let month = 1; month <= 12; month += 1) {
      const [from, to] = [`${String(each)}-${two(month)}-01`, lastDay(each, month)]

      if (from <= today && to >= first) {
        found.push({
          identifier: `${String(each)}-${two(month)}`,
          kind: 'month',
          from,
          to,
          locked: closed.get(month) ?? null,
          due: returns.find((vat) => vat.from === from && vat.until === to),
        })
      }
    }

    for (const quarter of returns.filter(
      (vat) => vat.from <= today && vat.until.slice(5, 7) !== vat.from.slice(5, 7),
    )) {
      const month = Number(quarter.from.slice(5, 7))
      const locks = [0, 1, 2].map((step) => closed.get(month + step) ?? null)

      found.push({
        identifier: `${String(each)}-Q${String((month + 2) / 3)}`,
        kind: 'quarter',
        from: quarter.from as string,
        to: quarter.until as string,
        locked: locks.includes(null)
          ? null
          : (locks.toSorted((one, other) => Number(one) - Number(other))[2] ?? null),
        due: quarter,
      })
    }
  }

  const shown = pageOf(found, (item) => `${item.from} ${item.identifier}`, page)
  const items = []

  for (const { identifier, kind, from, to, locked, due } of shown.items) {
    items.push({
      identifier,
      kind,
      from_date: from,
      to_date: to,
      is_locked: locked !== null,
      locked_at: locked === null ? null : momentOf(locked),
      vat_return:
        due === undefined
          ? null
          : await vatOf(tx, { from, to, quarterly: kind === 'quarter' }, due.filedOn, today),
    })
  }

  return { items, next_cursor: shown.next_cursor }
}

const momentOf = (at: Date) => `${at.toISOString().slice(0, 19)}Z`

async function vatOf(
  tx: TenantTransaction,
  period: { readonly from: string; readonly to: string; readonly quarterly: boolean },
  filedOn: string | null,
  today: IsoDate,
) {
  const { figures } = await vatReturnOn(
    tx,
    {
      year: Number(period.from.slice(0, 4)),
      month: Number(period.from.slice(5, 7)),
      months: period.quarterly ? 3 : 1,
    },
    today,
  )
  const extended =
    (await parameterAt(tx, 'vat_return.extension', period.to as IsoDate))?.value === 1

  return {
    status: filedOn === null ? 'draft' : 'submitted',
    is_preview: filedOn === null,
    ...(figures === null
      ? {}
      : {
          // As the return says it, in whole euros, and not as the journal does: the tax beside it
          // is worked out of these.
          net_sales_cents: figures.lines.reduce(
            (sum, line) => sum + (holdsTurnover(line) ? (line.baseEuros ?? 0) * 100 : 0),
            0,
          ),
          output_tax_cents: figures.outputTaxCents,
          input_tax_cents: figures.inputTaxCents,
          payable_cents: figures.payableCents,
          currency,
        }),
    submitted_at: filedOn === null ? null : `${filedOn}T00:00:00Z`,
    permanent_extension: extended,
  }
}
