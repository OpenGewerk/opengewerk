import type { Chart, IsoDate, VatReturnLine } from '@opengewerk/domain'
import { request } from '@opengewerk/platform-web/sync'

/**
 * The VAT returns of a business (#342), on the server only: they are read off
 * the journal, and no device carries one.
 */

/**
 * Where a return stands: its months still run, it is to be handed in, it was,
 * or they were over before the first booking here.
 */
export type VatReturnState = 'running' | 'open' | 'filed' | 'before'

interface PeriodView {
  readonly key: string
  readonly label: string
  readonly from: IsoDate
  readonly until: IsoDate
  /** The last day to hand it in and to pay. */
  readonly dueOn: IsoDate
  readonly state: VatReturnState
}

export interface VatReturnsOfYear {
  readonly year: number
  readonly chart: Chart | null
  /**
   * Whether a month with the extension is returned by itself, and every month is
   * by the rhythm of its last day: only then is a special prepayment paid.
   */
  readonly prepays: boolean
  readonly periods: readonly (PeriodView & {
    readonly filedOn: IsoDate | null
    /** What was to be paid, once it was handed in; below nothing what came back. */
    readonly payableCents: number | null
    /** Whether it was handed in with the special prepayment set off: no later one is. */
    readonly setOff: boolean
    /** Whether it is the one that sets the special prepayment off, by the settings as they are. */
    readonly setsOff: boolean
  })[]
}

export interface VatFigures {
  readonly form: string
  readonly lines: readonly VatReturnLine[]
  readonly outputTaxCents: number
  readonly inputTaxCents: number
  readonly dueCents: number
  readonly specialPrepaymentCents: number
  readonly payableCents: number
  /** Amounts no field was found for, by their group. */
  readonly unplaced: readonly { readonly label: string; readonly cents: number }[]
}

export interface VatReturnView extends PeriodView {
  /** The day of the first booking, where the journal begins within the period or after it. */
  readonly bookedSince: IsoDate | null
  readonly chart: Chart | null
  /** The form of the year, or null where it is not on board. */
  readonly form: { readonly name: string; readonly source: string; readonly url: string } | null
  readonly smallBusiness: boolean
  readonly cashAccounting: boolean
  /** Whether it owes tax as a recipient, which a small business returns as well. */
  readonly owesAsRecipient: boolean
  /** Whether it would set the special prepayment of the year off, and none is entered. */
  /** Whether the business returns this period at all, as the list has it: the server takes no other. */
  readonly due: boolean
  readonly prepaymentMissing: boolean
  /**
   * Whether it sets one off that is not entered and can no longer be, for one of
   * a later year is: it goes into ELSTER by hand, also once handed in so.
   */
  readonly prepaymentClosed: boolean
  /**
   * Handed in without a special prepayment it sets off by now: for a corrected
   * return in ELSTER. The cents are null where none is entered yet.
   */
  readonly prepaymentLeftOut: { readonly cents: number | null } | null
  /** Whether a payment from before the journal is still to be booked, and may be missing here. */
  readonly paymentPending: boolean
  readonly figures: VatFigures | null
  /** What the journal holds of tax beyond the form, from dropping the cents of the bases. */
  readonly roundingCents: number
  /** Whether that is more than rounding explains. */
  readonly differs: boolean
  readonly monthsToClose: readonly { readonly year: number; readonly month: number }[]
  readonly filed: { readonly on: IsoDate; readonly by: string | null; readonly at: string } | null
}

export const vatReturnsKey = ['vat-returns'] as const

const path = '/vat-returns'

export function vatReturnsOf(year: number): Promise<VatReturnsOfYear> {
  return request(`${path}?year=${String(year)}`)
}

export function vatReturn(period: string): Promise<VatReturnView> {
  return request(`${path}/${encodeURIComponent(period)}`)
}

/** What the special prepayment comes to by the returns of the year before, or null where they are not all here. */
export function proposedPrepayment(year: number): Promise<{
  readonly year: number
  readonly proposed: { readonly fromCents: number; readonly cents: number } | null
}> {
  return request(`${path}/special-prepayment?year=${String(year)}`)
}

/** Says that a return was handed in, with what the screen showed. Answers with it as it is kept. */
export function fileVatReturn(
  period: string,
  filing: { readonly filedOn: string; readonly figures: VatFigures },
): Promise<VatReturnView> {
  return request(`${path}/${encodeURIComponent(period)}/filing`, {
    method: 'POST',
    body: JSON.stringify(filing),
  })
}
