import { addDays, type IsoDate } from '@opengewerk/platform-domain'

import { cashDiscountLastDay } from '../model/payment.js'

/**
 * For which months a business returns its VAT in advance, and until when (#342;
 * section 18 (1) and (2) UStG, sections 46 to 48 UStDV).
 */

/**
 * How many months one return is for: a quarter, unless the tax of the year
 * before was above 9,000 euros, and none where the tax office released the
 * business from it. The office says which; the business sets it.
 */
export const vatReturnRhythms = [0, 1, 3] as const

export type VatReturnRhythm = (typeof vatReturnRhythms)[number]

export const vatReturnRhythmLabels: Readonly<Record<VatReturnRhythm, string>> = {
  0: 'Keine, das Finanzamt hat den Betrieb befreit',
  1: 'Jeden Monat',
  3: 'Jedes Quartal',
}

export function isVatReturnRhythm(value: number | null | undefined): value is VatReturnRhythm {
  return vatReturnRhythms.some((each) => each === value)
}

/** The months of one return: the first of them and how many. */
export interface VatReturnPeriod {
  readonly year: number
  readonly month: number
  readonly months: 1 | 3
}

const twoDigits = (value: number): string => String(value).padStart(2, '0')

/** The returns of a year, in their order. */
export function vatPeriodsOf(year: number, months: 1 | 3): readonly VatReturnPeriod[] {
  return Array.from({ length: 12 / months }, (_, index) => ({
    year,
    month: index * months + 1,
    months,
  }))
}

/** The period a key names, as `vatPeriodKey` writes it, or null. */
export function vatPeriodFrom(key: string): VatReturnPeriod | null {
  const [, year, month, quarter] = /^(\d{4})-(?:(0[1-9]|1[0-2])|Q([1-4]))$/.exec(key) ?? []

  if (year === undefined) {
    return null
  }

  return quarter === undefined
    ? { year: Number(year), month: Number(month), months: 1 }
    : { year: Number(year), month: Number(quarter) * 3 - 2, months: 3 }
}

export function vatPeriodKey({ year, month, months }: VatReturnPeriod): string {
  return months === 1
    ? `${String(year)}-${twoDigits(month)}`
    : `${String(year)}-Q${String((month + 2) / 3)}`
}

/** As the form of the tax office names it. */
export function vatPeriodLabel({ year, month, months }: VatReturnPeriod): string {
  const name =
    months === 3
      ? `${['I', 'II', 'III', 'IV'][(month - 1) / 3] ?? ''}. Kalendervierteljahr`
      : new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('de-DE', {
          month: 'long',
          timeZone: 'UTC',
        })

  return `${name} ${String(year)}`
}

/** The first and the last day of a period. */
export function vatPeriodDays({ year, month, months }: VatReturnPeriod): {
  readonly from: IsoDate
  readonly until: IsoDate
} {
  // Day 0 of a month is the last one of the month before.
  const last = new Date(Date.UTC(year, month - 1 + months, 0)).getUTCDate()

  return {
    from: `${String(year)}-${twoDigits(month)}-01` as IsoDate,
    until: `${String(year)}-${twoDigits(month + months - 1)}-${twoDigits(last)}` as IsoDate,
  }
}

/** The months a period has, which closing it closes. */
export function vatPeriodMonths({ year, month, months }: VatReturnPeriod) {
  return Array.from({ length: months }, (_, index) => ({ year, month: month + index }))
}

/**
 * The last day to return it and to pay: the tenth after the period (section 18
 * (1) UStG), a month later with the extension (section 46 UStDV), and the next
 * working day where that is none (section 108 (3) AO).
 */
export function vatReturnDueOn(
  period: VatReturnPeriod,
  extended: boolean,
  holiday: (on: IsoDate) => boolean,
): IsoDate {
  const { until } = vatPeriodDays(period)
  const after = new Date(`${addDays(until, 1)}T00:00:00Z`)
  const due = new Date(
    Date.UTC(after.getUTCFullYear(), after.getUTCMonth() + (extended ? 1 : 0), 10),
  )

  return cashDiscountLastDay(due.toISOString().slice(0, 10) as IsoDate, holiday)
}

/**
 * The special prepayment for the extension of a business that returns every
 * month: an eleventh of what it paid in advance for the year before, the
 * special prepayment of that year counted in (section 47 (1) UStDV). Whole
 * euros, as the form asks (USt 1 H, line 9), and none where the year brought
 * money back.
 */
export function specialPrepaymentOf(prepaidCents: number): number {
  return prepaidCents <= 0 ? 0 : Math.floor(prepaidCents / 1_100) * 100
}
