import {
  accountFor,
  type BilledAmount,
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
import { parameterAt, parameterHistory } from '../database/parameters.js'
import { ownAccounts } from '../database/schema/index.js'
import { paymentsPending, splitsPending } from '../payments/pending.js'
import { givenBackOf } from '../vat-return/due.js'

/**
 * The profit of a year as receipts less expenses (EÜR, #341): what customers
 * paid, what went to suppliers, and what the cash book and the bookings by
 * hand hold, each on the day the money moved. How it is put into the lines of
 * the form is for `incomeStatementOf` in `domain`.
 */

/**
 * Payments of customers by the part of the invoice each paid. One that was
 * reversed counts in no year, as with suppliers: it was recorded by mistake
 * (`reversePayment`). What a Rechnungskorrektur takes off a paid invoice stays
 * with the business as the customer's credit, so it goes off the income only
 * when the money goes back (#330).
 */
async function receivedIn(
  tx: TenantTransaction,
  from: IsoDate,
  until: IsoDate,
): Promise<readonly IncomeMovement[]> {
  // The money counts on the day it came (section 11 (1) EStG), also where it
  // was credit first and paid an invoice in the year after; so does what a
  // setting off moves from one invoice to another. Paid back, or set against a
  // claim, it goes on that day.
  const { rows } = await tx.execute<{
    id: string
    payment_id: string
    split: BilledAmount | null
    gave_back: boolean
    treatment: TaxTreatment | null
    reminder: boolean | null
    day: IsoDate
    /** Of the invoices this payment was released from, by their id. */
    released: Readonly<Record<string, TaxTreatment>> | null
  }>(sql`
    select a.id, a.payment_id, a.split, a.returned_split is not null as gave_back,
           d.tax_treatment as treatment, d.kind = 'dunning_notice' as reminder,
           (case when a.document_id is null then a.allocated_on else p.received_on end)::text as day,
           case when a.returned_split is not null then (
             select jsonb_object_agg(c.id, c.tax_treatment)
               from payment_allocations r
               join documents c on c.tenant_id = r.tenant_id and c.id = r.document_id
              where r.tenant_id = a.tenant_id and r.payment_id = a.payment_id and r.kind = 'release'
           ) end as released
      from payment_allocations a
      join payments p on p.tenant_id = a.tenant_id and p.id = a.payment_id
      left join documents d on d.tenant_id = a.tenant_id and d.id = a.document_id
     where a.kind <> 'release' and (a.split is not null or a.returned_split is not null)
       and p.reversed_at is null
       and case when a.document_id is null then a.allocated_on else p.received_on end
           between ${from} and ${until}`)
  const givenBack = await givenBackOf(
    tx,
    new Set(rows.filter((row) => row.gave_back).map((row) => row.payment_id)),
  )
  // Interest and fees of a reminder have no rate of their own: with a small
  // business they stand among its income as everything does (guide, line 18).
  const small = await smallBusinessOn(tx)

  return rows.flatMap((row) => {
    const { split, treatment } = row

    return [
      ...(split === null || treatment === null
        ? []
        : receivedMovements(
            split,
            row.reminder && small(row.day) ? 'small_business' : treatment,
            1,
          )),
      ...(givenBack.get(row.id) ?? []).flatMap((part) =>
        receivedMovements(part.split, row.released?.[part.documentId] ?? 'standard', -1),
      ),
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
    deducts_import: boolean
    positions: IncomingPosition[]
  }>(sql`
    select paid.paid_on::text, paid.in_year, paid.amount_cents, paid.before_cents, i.credit_note,
           exists (
             select 1 from journal_lines l
              where l.tenant_id = i.tenant_id and l.entry_id = i.journal_entry_id
                and l.side = (case when i.credit_note then 'credit' else 'debit' end)
                and l.account in (${accountFor(chart, 'input_vat_standard', until).number}, ${accountFor(chart, 'input_vat_reduced', until).number})
           ) as deducts,
           exists (
             select 1 from journal_lines l
              where l.tenant_id = i.tenant_id and l.entry_id = i.journal_entry_id
                and l.side = (case when i.credit_note then 'credit' else 'debit' end)
                and l.account = ${accountFor(chart, 'input_vat_import', until).number}
           ) as deducts_import,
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
      {
        positions: row.positions,
        creditNote: row.credit_note,
        deducts: row.deducts,
        deductsImport: row.deducts_import,
      },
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
 * by hand, on its day, whatever account it stands against. One taken back
 * counts not at all, nor does its reversal: it was a mistake, and no money
 * moved either way. The day is that of the money, not of the booking: a line of
 * the cash book or a transaction of the bank that comes after its month was
 * closed is booked into a later one.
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
               coalesce(c."on", j.document_date) as day
          from journal_entries j
          left join journal_entries o on o.tenant_id = j.tenant_id and o.id = j.reverses_id
          left join cash_entries c on c.tenant_id = j.tenant_id and c.journal_entry_id = j.id
         where j.chart = ${chart} and j.document_id is null and j.payment_id is null
      ) e
     where e.origin_kind <> 'opening'
       and not exists (
         select 1 from journal_entries b where b.tenant_id = e.tenant_id and b.reverses_id = e.origin)
       and e.day between ${`${String(year)}-01-01`} and ${`${String(year + 1)}-01-10`}
       and not exists (
         select 1 from incoming_invoices i
          where i.tenant_id = e.tenant_id and e.origin in (i.journal_entry_id, i.own_tax_entry_id, i.service_tax_entry_id))
       and not exists (
         select 1 from incoming_payments y where y.tenant_id = e.tenant_id and e.origin = y.journal_entry_id)`)

  // A payment of January belongs to the year before where a return of that year was due in it.
  const before = await dueInJanuary(tx, year - 1)
  const own = await dueInJanuary(tx, year)
  const small = await smallBusinessOn(tx)

  return rows.flatMap(({ day, lines }) =>
    bookedMovements(chart, lines, day, small(day)).filter(
      ({ place }) =>
        incomeYearOf(place, day, Number(day.slice(0, 4)) === year ? before : own) === year,
    ),
  )
}

/**
 * Whether the business is a small one on a day. It can stop being one within a
 * year, and what it took in until then stays where it was (guide to the form,
 * line 12).
 */
async function smallBusinessOn(tx: TenantTransaction): Promise<(day: IsoDate) => boolean> {
  // The latest first, as the store hands them out.
  const claims = (await parameterHistory(tx)).filter(({ key }) => key === 'small_business.claimed')

  return (day) => claims.find(({ validFrom }) => validFrom <= day)?.value === 1
}

/** Whether a VAT return of a year fell due on the 10 January after it, as the business was set. */
async function dueInJanuary(tx: TenantTransaction, year: number): Promise<boolean> {
  const on = `${String(year)}-12-31` as IsoDate

  return vatDueInJanuary(
    (await parameterAt(tx, 'vat_return.months', on))?.value ?? null,
    (await parameterAt(tx, 'vat_return.extension', on))?.value === 1,
  )
}

/** The statement of a year as it goes to the screen and into the PDF. */
export type IncomeStatementYear = Awaited<ReturnType<typeof incomeStatementIn>>

/** The statement of a year, or without figures where its form is not on board. */
export async function incomeStatementIn(tx: TenantTransaction, year: number) {
  const chart = await chosenChartOf(tx)
  const form = incomeFormOf(year)
  const from = `${String(year)}-01-01` as IsoDate
  const until = `${String(year)}-12-31` as IsoDate

  if (chart === null || form === null) {
    return { year, chart, form: null, statement: null, pending: false }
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
    /**
     * Whether payments from before are still to be booked or worked out, and may be missing.
     * Only those of the year: the money of another counts in its own (section 11 EStG).
     */
    pending: (await paymentsPending(tx, until, from)) || (await splitsPending(tx, until, from)),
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
