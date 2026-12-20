import {
  accountFor,
  type Chart,
  type IsoDate,
  type JournalLine,
  shippedAccountOn,
  type TaxTreatment,
} from '@opengewerk/domain'
import {
  bookedMovements,
  incomeFormOf,
  type IncomeMovement,
  incomeStatementOf,
  incomeYearOf,
  paidMovements,
  receivedMovements,
  vatDueInJanuary,
} from '@opengewerk/domain/income-statement'
import type { IncomingPosition } from '@opengewerk/domain/incoming-invoice'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { eq, sql } from 'drizzle-orm'

import { chosenChartOf } from '../database/document-bookings.js'
import { parameterAt } from '../database/parameters.js'
import { ownAccounts } from '../database/schema/index.js'

/**
 * The profit of a year as receipts less expenses (EÜR, #341): what customers
 * paid, what went to suppliers, and what the cash book and the bookings by
 * hand hold, each on the day the money moved. How it is put into the lines of
 * the form is for `incomeStatementOf` in `domain`.
 */

type Split = Parameters<typeof receivedMovements>[0]

/** Payments of customers by the part of the invoice each paid, and their reversals. */
async function receivedIn(
  tx: TenantTransaction,
  from: IsoDate,
  until: IsoDate,
): Promise<readonly IncomeMovement[]> {
  const { rows } = await tx.execute<{
    kind: string
    split: Split
    in_year: boolean
    back_in_year: boolean
    treatment: TaxTreatment
    reminder: boolean
  }>(sql`
    select a.kind, a.split, d.tax_treatment as treatment, d.kind = 'dunning_notice' as reminder,
           a.allocated_on between ${from} and ${until} as in_year,
           coalesce(p.reversed_on between ${from} and ${until}, false) as back_in_year
      from payment_allocations a
      join payments p on p.tenant_id = a.tenant_id and p.id = a.payment_id
      join documents d on d.tenant_id = a.tenant_id and d.id = a.document_id
     where a.split is not null
       and (a.allocated_on between ${from} and ${until} or p.reversed_on between ${from} and ${until})`)
  // Interest and fees of a reminder have no rate of their own: with a small
  // business they stand among its income as everything does (guide, line 18).
  const small = (await parameterAt(tx, 'small_business.claimed', until))?.value === 1

  return rows.flatMap((row) => {
    const treatment = row.reminder && small ? 'small_business' : row.treatment
    const sign = row.kind === 'release' ? -1 : 1

    return [
      ...(row.in_year ? receivedMovements(row.split, treatment, sign) : []),
      ...(row.back_in_year ? receivedMovements(row.split, treatment, sign === 1 ? -1 : 1) : []),
    ]
  })
}

/** Payments to suppliers, each with the part of its invoice it paid. */
async function paidIn(
  tx: TenantTransaction,
  chart: Chart,
  from: IsoDate,
  until: IsoDate,
): Promise<readonly IncomeMovement[]> {
  const { rows } = await tx.execute<{
    paid_on: IsoDate
    in_year: boolean
    amount_cents: string
    before_cents: string
    credit_note: boolean
    deducts: boolean
    positions: IncomingPosition[]
  }>(sql`
    select paid.paid_on::text, paid.in_year, paid.amount_cents, paid.before_cents, i.credit_note,
           exists (
             select 1 from journal_lines l
              where l.tenant_id = i.tenant_id and l.entry_id = i.journal_entry_id
                and l.side = (case when i.credit_note then 'credit' else 'debit' end)
                and l.account in (${accountFor(chart, 'input_vat_standard', until).number}, ${accountFor(chart, 'input_vat_reduced', until).number})
           ) as deducts,
           (select jsonb_agg(jsonb_build_object('account', q.account, 'tax', q.tax, 'netCents', q.net_cents,
                                                'taxCents', q.tax_cents, 'jobId', null) order by q.position)
              from incoming_invoice_positions q
             where q.tenant_id = i.tenant_id and q.invoice_id = i.id) as positions
      from (
        select y.*, y.paid_on between ${from} and ${until} as in_year,
               coalesce(sum(y.amount_cents) over (
                 partition by y.invoice_id order by y.paid_on, y.id
                 rows between unbounded preceding and 1 preceding), 0) as before_cents
          from incoming_payments y
         where y.cancelled_at is null
      ) paid
      join incoming_invoices i on i.tenant_id = paid.tenant_id and i.id = paid.invoice_id
     where paid.in_year`)

  return rows.flatMap((row) =>
    paidMovements(
      chart,
      { positions: row.positions, creditNote: row.credit_note, deducts: row.deducts },
      {
        beforeCents: Number(row.before_cents),
        amountCents: Number(row.amount_cents),
        paidOn: row.paid_on,
      },
    ),
  )
}

/**
 * Bookings without an invoice: the lines of the cash book and what was entered
 * by hand. One taken back counts where the one it cancels does, if that was
 * entered by hand: it was a mistake, and no money came back. A line of the cash
 * book counts on its own day: entered after its month was closed, it is booked
 * into a later one.
 */
async function bookedIn(
  tx: TenantTransaction,
  chart: Chart,
  year: number,
): Promise<readonly IncomeMovement[]> {
  const { rows } = await tx.execute<{
    day: IsoDate
    lines: Pick<JournalLine, 'account' | 'side' | 'amountCents'>[]
  }>(sql`
    select e.day::text, (
             select jsonb_agg(jsonb_build_object('account', l.account, 'side', l.side, 'amountCents', l.amount_cents))
               from journal_lines l where l.tenant_id = e.tenant_id and l.entry_id = e.id
           ) as lines
      from (
        select j.tenant_id, j.id, coalesce(o.id, j.id) as origin, coalesce(o.kind, j.kind) as origin_kind,
               case when o.kind = 'manual' then o.booked_on else coalesce(c."on", j.booked_on) end as day
          from journal_entries j
          left join journal_entries o on o.tenant_id = j.tenant_id and o.id = j.reverses_id
          left join cash_entries c on c.tenant_id = j.tenant_id and c.journal_entry_id = j.id
         where j.chart = ${chart} and j.document_id is null and j.payment_id is null
      ) e
     where e.origin_kind <> 'opening'
       and e.day between ${`${String(year)}-01-01`} and ${`${String(year + 1)}-01-10`}
       and not exists (
         select 1 from incoming_invoices i
          where i.tenant_id = e.tenant_id and e.origin in (i.journal_entry_id, i.own_tax_entry_id))
       and not exists (
         select 1 from incoming_payments y where y.tenant_id = e.tenant_id and e.origin = y.journal_entry_id)`)

  // A payment of January belongs to the year before where a return of that year was due in it.
  const before = await dueInJanuary(tx, year - 1)
  const own = await dueInJanuary(tx, year)

  return rows.flatMap(({ day, lines }) =>
    bookedMovements(chart, lines, day).filter(
      ({ place }) =>
        incomeYearOf(place, day, Number(day.slice(0, 4)) === year ? before : own) === year,
    ),
  )
}

/** Whether a VAT return of a year fell due on the 10 January after it, as the business was set. */
async function dueInJanuary(tx: TenantTransaction, year: number): Promise<boolean> {
  const on = `${String(year)}-12-31` as IsoDate

  return vatDueInJanuary(
    (await parameterAt(tx, 'vat_return.months', on))?.value ?? null,
    (await parameterAt(tx, 'vat_return.extension', on))?.value === 1,
  )
}

/** The statement of a year, or without figures where its form is not on board. */
export async function incomeStatementIn(tx: TenantTransaction, year: number) {
  const chart = await chosenChartOf(tx)
  const form = incomeFormOf(year)
  const from = `${String(year)}-01-01` as IsoDate
  const until = `${String(year)}-12-31` as IsoDate

  if (chart === null || form === null) {
    return { year, chart, form: null, statement: null }
  }

  const statement = incomeStatementOf(form, [
    ...(await receivedIn(tx, from, until)),
    ...(await paidIn(tx, chart, from, until)),
    ...(await bookedIn(tx, chart, year)),
  ])
  const own = new Map(
    (
      await tx
        .select({ number: ownAccounts.number, name: ownAccounts.name })
        .from(ownAccounts)
        .where(eq(ownAccounts.chart, chart))
    ).map((row) => [row.number, row.name]),
  )

  return {
    year,
    chart,
    form: {
      name: form.form,
      source: form.source,
      url: form.url,
      incomeLine: form.incomeLine,
      expenseLine: form.expenseLine,
      withdrawals: form.withdrawals,
      contributions: form.contributions,
    },
    statement: {
      ...statement,
      outside: statement.outside.map(({ account, cents }) => ({
        account,
        cents,
        name: shippedAccountOn(chart, account, until)?.name ?? own.get(account) ?? null,
      })),
    },
  }
}
