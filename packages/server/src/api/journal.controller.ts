import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common'
import {
  accountFor,
  ChartError,
  type CashMovement,
  type Chart,
  type CustomerId,
  chartLabels,
  type IsoDate,
  isCalendarDay,
  type JournalEntry,
  journalEntryKindLabels,
  type JournalEntryId,
  type JournalLine,
  type JournalPeriod,
  journalSideLabels,
  journalSides,
  periodLabel,
  periodLockProblem,
  periodOf,
  shippedAccountOn,
} from '@opengewerk/domain'
import { Database, isUniqueViolation, type TenantTransaction } from '@opengewerk/platform-server'
import { eq } from 'drizzle-orm'

import { cashBalanceProblem } from '../cash-book/cash-book.js'
import {
  book,
  bookingOf,
  BookingRefused,
  bookingsOf,
  closedPeriodsOf,
  closePeriod,
  namedCustomersOf,
  reversalsOf,
  reverse,
} from '../database/journal.js'
import { chartChoices, ownAccounts } from '../database/schema/index.js'
import { namedCustomerProblem } from '../privacy/customer-erasure.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'
import { readsToo } from './reads-journal.js'

/** What a booking that is not there is answered with, also one of another business. */
const goneSentence = 'Diese Buchung gibt es nicht.'

const noChartSentence = 'Zuerst wird der Kontenrahmen gewählt, dann gebucht.'

async function chosenChart(tx: TenantTransaction): Promise<Chart | null> {
  const [row] = await tx.select({ chart: chartChoices.chart }).from(chartChoices)

  return (row?.chart as Chart | undefined) ?? null
}

/** The own accounts of the business in its chart, by number. */
async function ownAccountsOf(tx: TenantTransaction, chart: Chart): Promise<Map<string, string>> {
  const rows = await tx
    .select({ number: ownAccounts.number, name: ownAccounts.name })
    .from(ownAccounts)
    .where(eq(ownAccounts.chart, chart))

  return new Map(rows.map((row) => [row.number, row.name]))
}

/** The month a query names, or the month of today. */
function periodFrom(query: Record<string, unknown>, today: IsoDate): JournalPeriod {
  const year = query['year']
  const month = query['month']

  if (year === undefined && month === undefined) {
    return periodOf(today)
  }

  if (typeof year !== 'string' || typeof month !== 'string') {
    throw new BadRequestException('Ein Monat ist ein Jahr und eine Zahl von 1 bis 12.')
  }

  const period = { year: Number(year), month: Number(month) }

  if (
    !Number.isInteger(period.year) ||
    !Number.isInteger(period.month) ||
    period.month < 1 ||
    period.month > 12 ||
    period.year < 2000 ||
    period.year > 9999
  ) {
    throw new BadRequestException('Ein Monat ist ein Jahr und eine Zahl von 1 bis 12.')
  }

  return period
}

function textOf(body: unknown, key: string, label: string): string {
  const value = (body as Record<string, unknown> | null)?.[key]

  if (typeof value !== 'string') {
    throw new BadRequestException(`„${label}“ muss ein Text sein.`)
  }

  return value.trim()
}

/** The lines a request sends: account, side and amount in cents, nothing else. */
function linesOf(body: unknown): JournalLine[] {
  const value = (body as Record<string, unknown> | null)?.['lines']

  if (!Array.isArray(value)) {
    throw new BadRequestException('Eine Buchung hat Zeilen.')
  }

  return value.map((line: unknown) => {
    const { account, side, amountCents } = (line ?? {}) as Record<string, unknown>

    if (
      typeof account !== 'string' ||
      typeof side !== 'string' ||
      typeof amountCents !== 'number'
    ) {
      throw new BadRequestException('Eine Zeile hat ein Konto, eine Seite und einen Betrag.')
    }

    if (!(journalSides as readonly string[]).includes(side)) {
      throw new BadRequestException('Eine Zeile steht im Soll oder im Haben.')
    }

    return { account: account.trim(), side: side as JournalLine['side'], amountCents, taxKey: null }
  })
}

/**
 * The journal of the business (#321): the bookings of a month, an opening
 * booking, the reversal of one, and closing a month.
 *
 * Under rights of their own, which only the owner holds (`journal.read`,
 * `journal.write`). By hand the journal books what a business starts with, and
 * what no document books (#341); a document books itself when it is issued (#322), and its booking is
 * reversed only by its cancellation.
 */
/**
 * What a booking moves on the cash account on its day, for the balance of the
 * cash book (#336): with `way` 1 as it books, with -1 as its reversal does.
 * One movement for the booking, whatever its lines on the cash account, as
 * the book counts it. Nothing on a day the chart has no cash account for:
 * the check of the booking refuses that day with its own sentence.
 */
function cashMovementsOf(
  chart: Chart,
  bookedOn: string,
  lines: readonly JournalLine[],
  way: 1 | -1,
): CashMovement[] {
  let cash: string

  try {
    cash = accountFor(chart, 'cash', bookedOn as IsoDate).number
  } catch (error) {
    if (error instanceof ChartError) {
      return []
    }

    throw error
  }

  const amountCents = lines
    .filter((line) => line.account === cash)
    .reduce(
      (sum, line) => sum + way * (line.side === 'debit' ? line.amountCents : -line.amountCents),
      0,
    )

  return amountCents === 0 ? [] : [{ on: bookedOn as IsoDate, amountCents }]
}

@Controller('journal')
export class JournalController {
  constructor(private readonly database: Database) {}

  /**
   * A month of the journal: its bookings with their lines and the names of
   * their accounts, whether it is closed, and which months of its year are.
   */
  private async view(tx: TenantTransaction, period: JournalPeriod) {
    const chart = await chosenChart(tx)
    // The closed months first, the bookings after: a month closes only once
    // every booking into it has committed (the lock of its year), so a month
    // read as closed here has all of its bookings in the reading below.
    const closed = await closedPeriodsOf(tx, period.year)
    const closing = closed.find((row) => row.month === period.month) ?? null
    const months = Array.from({ length: 12 }, (_, index) => ({
      month: index + 1,
      label: periodLabel({ year: period.year, month: index + 1 }),
      closed: closed.some((row) => row.month === index + 1),
    }))

    if (chart === null) {
      return {
        chart: null,
        period: { ...period, label: periodLabel(period) },
        closed: closing !== null,
        closedAt: closing?.lockedAt ?? null,
        months,
        entries: [],
      }
    }

    const own = await ownAccountsOf(tx, chart)
    const entries = await bookingsOf(tx, period)
    const reversed = await reversalsOf(tx, period)
    const named = await namedCustomersOf(tx, period)
    const nameOf = (account: string, day: IsoDate) =>
      shippedAccountOn(chart, account, day)?.name ?? own.get(account) ?? null

    return {
      chart,
      period: { ...period, label: periodLabel(period) },
      closed: closing !== null,
      closedAt: closing?.lockedAt ?? null,
      months,
      entries: entries.map((entry) => ({
        id: entry.id,
        number: entry.number,
        year: entry.year,
        kind: entry.kind,
        kindLabel: journalEntryKindLabels[entry.kind],
        bookedOn: entry.bookedOn,
        documentDate: entry.documentDate,
        text: entry.text,
        reverses: entry.reverses,
        // The customer an opening is about (#1291).
        customerId: named.get(entry.id)?.id ?? null,
        // Said here: a device of the tax adviser holds no customers (#326).
        customerName: named.get(entry.id)?.name ?? null,
        // In any month: a booking of January shows that February cancelled it.
        reversedBy: reversed.get(entry.id) ?? null,
        lines: entry.lines.map((line) => ({
          ...line,
          sideLabel: journalSideLabels[line.side],
          name: nameOf(line.account, entry.bookedOn),
        })),
      })),
    }
  }

  @Get()
  @RequiresPermission('journal.read')
  read(@CurrentIdentity() identity: RequestIdentity, @Query() query: Record<string, unknown>) {
    const period = periodFrom(query, todayInGermany())

    // One state of the business for the whole month: the chart, the closed
    // months, the bookings and their reversals, read one after the other,
    // fit together only when no booking or closing lands between them.
    return this.database.readingTenant(identity, (tx) => this.view(tx, period))
  }

  /**
   * An opening booking: the balances a business starts its books with, bank
   * and cash against the carryforward. Checked by `journalEntryProblem`, then
   * by the database. Its text may be about a customer, whom it then names
   * (#1291): an answer under Art. 15 DSGVO finds it by that.
   */
  @Post('opening')
  @RequiresPermission('journal.write')
  open(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    return this.enter(identity, body, 'opening')
  }

  /**
   * A booking by hand (#341): what no document and no payment books, such as
   * depreciation, wages or the tax paid to the tax office. Its lines are
   * checked as those of an opening, and stay off what is kept elsewhere.
   */
  @Post('manual')
  @RequiresPermission('journal.write')
  byHand(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    return this.enter(identity, body, 'manual')
  }

  private async enter(identity: RequestIdentity, body: unknown, kind: 'opening' | 'manual') {
    readsToo(identity)

    const bookedOn = textOf(body, 'bookedOn', 'Buchungsdatum')
    const text = textOf(body, 'text', 'Text')
    const lines = linesOf(body)
    const customerId = (body as Record<string, unknown>)['customerId'] ?? null
    // The chart the screen showed: the numbers of a draft mean other accounts
    // in the other chart, and before the first booking it can still change.
    const shown = textOf(body, 'chart', 'Kontenrahmen')

    if (!isCalendarDay(bookedOn)) {
      throw new BadRequestException('Das Buchungsdatum ist kein Tag des Kalenders.')
    }

    return this.database.forTenant(identity, async (tx) => {
      const chart = await chosenChart(tx)

      if (chart === null) {
        throw new ConflictException(noChartSentence)
      }

      if (shown !== chart) {
        throw new ConflictException(
          `Der Kontenrahmen ist inzwischen der ${chartLabels[chart]}. Die Buchung bitte darin noch einmal ansehen.`,
        )
      }

      const draft = { kind, bookedOn, documentDate: bookedOn, text, lines }
      // A cash balance taken over is where the cash book starts (#336), and
      // it falls below nothing on no day there either.
      const onCash = cashMovementsOf(chart, bookedOn, lines, 1)

      if (onCash.length > 0) {
        const problem = await cashBalanceProblem(tx, identity.tenantId, chart, onCash)

        if (problem !== null) {
          throw new ConflictException(problem)
        }
      }

      if (customerId !== null) {
        const problem = await namedCustomerProblem(tx, customerId)

        if (problem !== null) {
          throw new ConflictException(problem)
        }
      }

      try {
        await book(tx, {
          tenantId: identity.tenantId,
          chart,
          draft,
          customerId: customerId as CustomerId | null,
        })
      } catch (error) {
        if (error instanceof BookingRefused) {
          throw new BadRequestException(error.message)
        }

        throw error
      }

      return this.view(tx, periodOf(bookedOn))
    })
  }

  /**
   * The reversal of an opening booking or of one by hand, on a day. A booking of a document is
   * reversed with its document (#322), so that the two do not part.
   */
  @Post(':id/reversal')
  @RequiresPermission('journal.write')
  async reverseOpening(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    readsToo(identity)

    const bookedOn = textOf(body, 'bookedOn', 'Buchungsdatum')

    if (!isCalendarDay(bookedOn)) {
      throw new BadRequestException('Das Buchungsdatum ist kein Tag des Kalenders.')
    }

    return this.database.forTenant(identity, async (tx) => {
      const chart = await chosenChart(tx)
      const original = await bookingOf(tx, id as JournalEntryId)

      if (chart === null || original === null) {
        throw new NotFoundException(goneSentence)
      }

      if (original.kind !== 'opening' && original.kind !== 'manual') {
        throw new ConflictException(
          'Storniert wird hier eine Eröffnungsbuchung oder eine Buchung von Hand. Eine Buchung aus einem Beleg wird mit ihrem Beleg storniert.',
        )
      }

      if (original.reversedBy !== null) {
        throw new ConflictException('Diese Buchung ist schon storniert.')
      }

      if (bookedOn < original.bookedOn) {
        throw new BadRequestException('Ein Storno steht nicht vor der Buchung, die es aufhebt.')
      }

      // Taking back a cash balance takes it out of the cash book (#336).
      const onCash = cashMovementsOf(chart, bookedOn, original.lines, -1)

      if (onCash.length > 0) {
        const problem = await cashBalanceProblem(tx, identity.tenantId, chart, onCash)

        if (problem !== null) {
          throw new ConflictException(problem)
        }
      }

      try {
        await reverse(tx, identity.tenantId, original as JournalEntry, chart, bookedOn)
      } catch (error) {
        if (isUniqueViolation(error, 'journal_entries_reversal')) {
          throw new ConflictException('Diese Buchung ist schon storniert.')
        }

        throw error
      }

      return this.view(tx, periodOf(bookedOn))
    })
  }

  /** Closes a month that is over. It does not open again. */
  @Post('periods')
  @RequiresPermission('journal.write')
  async close(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    readsToo(identity)

    const { year, month } = (body ?? {}) as Record<string, unknown>

    // Numbers as JSON sends them; anything else would be turned into one first.
    if (typeof year !== 'number' || typeof month !== 'number') {
      throw new BadRequestException('Ein Monat ist ein Jahr und eine Zahl von 1 bis 12.')
    }

    const period = { year, month }
    const problem = periodLockProblem(period, todayInGermany())

    if (problem !== null) {
      throw new BadRequestException(problem)
    }

    return this.database.forTenant(identity, async (tx) => {
      try {
        await closePeriod(tx, identity.tenantId, period)
      } catch (error) {
        if (isUniqueViolation(error, 'journal_periods_month')) {
          throw new ConflictException(`${periodLabel(period)} ist schon festgeschrieben.`)
        }

        throw error
      }

      return this.view(tx, period)
    })
  }
}
