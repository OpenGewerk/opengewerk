import {
  addDays,
  chartLabels,
  type IsoDate,
  type JournalPeriod,
  periodLabel,
  shippedAccountOn,
} from '@opengewerk/domain'
import {
  analysisShare,
  type AnalysisSpan,
  monthlyAnalysisOf,
} from '@opengewerk/domain/income-statement'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { eq, sql } from 'drizzle-orm'

import { chosenChartOf } from '../database/document-bookings.js'
import { ownAccounts } from '../database/schema/index.js'
import { paymentsPending } from '../payments/pending.js'

/** The monthly business analysis (BWA, #343) out of the journal of a business. */

const firstOf = (year: number, month: number): IsoDate =>
  new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10) as IsoDate
const lastOf = (year: number, month: number): IsoDate => addDays(firstOf(year, month + 1), -1)

export async function monthlyAnalysisIn(tx: TenantTransaction, { year, month }: JournalPeriod) {
  const chart = await chosenChartOf(tx)
  const period = { year, month, label: periodLabel({ year, month }) }

  if (chart === null) {
    return {
      period,
      chart,
      chartLabel: null,
      shown: [] as AnalysisSpan[],
      rows: [],
      outside: [],
      pending: false,
    }
  }

  const spans: Readonly<Record<AnalysisSpan, readonly [IsoDate, IsoDate]>> = {
    month: [firstOf(year, month), lastOf(year, month)],
    before: [firstOf(year, month - 1), lastOf(year, month - 1)],
    yearBefore: [firstOf(year - 1, month), lastOf(year - 1, month)],
    total: [firstOf(year, 1), lastOf(year, month)],
    totalBefore: [firstOf(year - 1, 1), lastOf(year - 1, month)],
  }
  const within = ([from, until]: readonly [IsoDate, IsoDate]) =>
    sql`coalesce(sum(case l.side when 'debit' then l.amount_cents else -l.amount_cents end)
          filter (where e.booked_on between ${from} and ${until}), 0)`
  const { rows } = await tx.execute<{ account: string } & Record<string, string>>(sql`
    select l.account,
           ${within(spans.month)} as month, ${within(spans.before)} as before,
           ${within(spans.yearBefore)} as year_before, ${within(spans.total)} as total,
           ${within(spans.totalBefore)} as total_before
      from journal_lines l
      join journal_entries e on e.tenant_id = l.tenant_id and e.id = l.entry_id
     where e.chart = ${chart} and e.booked_on between ${spans.totalBefore[0]} and ${spans.month[1]}
     group by l.account
     order by l.account`)
  const { rows: began } = await tx.execute<{ first: IsoDate | null }>(
    sql`select min(booked_on)::text as first from journal_entries where chart = ${chart}`,
  )
  const first = began[0]?.first ?? null
  const analysis = monthlyAnalysisOf(
    chart,
    rows.map((row) => ({
      account: row.account,
      debitCents: {
        month: Number(row['month']),
        before: Number(row['before']),
        yearBefore: Number(row['year_before']),
        total: Number(row['total']),
        totalBefore: Number(row['total_before']),
      },
    })),
  )
  const own = new Map(
    (
      await tx
        .select({ number: ownAccounts.number, name: ownAccounts.name })
        .from(ownAccounts)
        .where(eq(ownAccounts.chart, chart))
    ).map((row) => [row.number, row.name]),
  )

  return {
    period,
    chart,
    chartLabel: chartLabels[chart],
    /** The spans there are books for: a business that began in May has no year before. */
    shown: (Object.keys(spans) as AnalysisSpan[]).filter(
      (span) => span === 'month' || span === 'total' || (first !== null && first <= spans[span][1]),
    ),
    rows: analysis.rows.map((row) => ({ ...row, share: analysisShare(analysis, row) })),
    /** Whether a payment from before the journal is still to be booked, and may be missing. */
    pending: await paymentsPending(tx, spans.month[1]),
    outside: analysis.outside.map(({ account, cents }) => ({
      account,
      cents,
      name: shippedAccountOn(chart, account, spans.month[1])?.name ?? own.get(account) ?? null,
    })),
  }
}

export type MonthlyAnalysisView = Awaited<ReturnType<typeof monthlyAnalysisIn>>
