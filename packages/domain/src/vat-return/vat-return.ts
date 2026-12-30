import type { VatPosition } from '../chart/chart.js'
import form2026 from './data/2026.json' with { type: 'json' }

/**
 * The advance VAT return (Umsatzsteuer-Voranmeldung, #342) as a form to read
 * off into ELSTER, field by field: OpenGewerk sends nothing itself (decided in
 * the concept, section 12).
 *
 * This is the last step, the form alone: what fell due in the period goes in,
 * by group, and the lines of the form of the year come out. The bases stand
 * there in whole euros and the tax follows from them, as ELSTER works it out;
 * what the journal holds to the cent is compared with it, so that a difference
 * larger than the rounding shows.
 */

/** The sections of the form, in its order. */
export interface VatFormSection {
  readonly key: string
  readonly label: string
}

/** One line of the form, with the number of its fields. */
export interface VatFormField {
  readonly line: number
  readonly section: string
  /** The field of the base, in whole euros, or null where the line has none. */
  readonly base: string | null
  /** The field of the tax, or null where the form has none or prints no number. */
  readonly tax: string | null
  /** The rate of the line in hundredths of a percent, where it names one. */
  readonly basisPoints: number | null
  readonly label: string
  readonly page: number
}

/** The form of one year, read off the model the Ministry of Finance published. */
export interface VatForm {
  readonly year: number
  readonly form: string
  readonly source: string
  readonly url: string
  readonly readOn: string
  readonly note: string
  readonly sections: readonly VatFormSection[]
  readonly fields: readonly VatFormField[]
}

const forms: ReadonlyMap<number, VatForm> = new Map([[2026, form2026]])

/** The years a form is on board for. */
export const vatFormYears: readonly number[] = [...forms.keys()]

/**
 * The form of a year, or null where it is not on board yet: a return by the
 * form of another year would put amounts into fields nobody has read.
 */
export function vatFormOf(year: number): VatForm | null {
  return forms.get(year) ?? null
}

/** The groups of turnover OpenGewerk makes itself, each with one field of its own. */
export const returnedTurnovers = [
  'turnover_standard',
  'turnover_reduced',
  'turnover_zero',
  'reverse_charge_supplier',
  'small_business',
] as const

export type ReturnedTurnover = (typeof returnedTurnovers)[number]

/** The base of each group on the form, by its field. */
const turnoverField: Readonly<Record<ReturnedTurnover, string>> = {
  turnover_standard: '81',
  turnover_reduced: '86',
  turnover_zero: '87',
  reverse_charge_supplier: '60',
  // Turnover free of tax under section 19 belongs to line 23, says the
  // instruction to the form, where a business files a return at all.
  small_business: '48',
}

/** What fell due in a period, net and tax in cents; below nothing where more was taken back. */
export interface VatPeriodAmounts {
  readonly turnover: Readonly<Partial<Record<ReturnedTurnover, number>>>
  /** Output tax in the journal, to hold the form against. */
  readonly outputTaxCents: number
  /** How many taxes it is the sum of, each rounded to the cent: one per booking and rate. */
  readonly roundedTaxes: number
  /** Work the business owes the tax for itself (section 13b (2) and (5) UStG). */
  readonly recipient: { readonly netCents: number; readonly taxCents: number }
  /** Services from another country of the EU, as well (section 13b (1) UStG, #1325). */
  readonly service: { readonly netCents: number; readonly taxCents: number }
  /** Goods from another country of the EU, net by rate (section 1a UStG, #1325). */
  readonly acquired: { readonly standard: number; readonly reduced: number; readonly zero: number }
  /** Input tax of invoices, and that of the work under section 13b. */
  readonly inputTaxCents: number
  readonly recipientInputTaxCents: number
  readonly acquiredInputTaxCents: number
  /** The tax on goods from outside the EU (section 15 (1) no. 2 UStG, #1473). */
  readonly importInputTaxCents: number
  /** The special prepayment set off in the last period of the year (section 48 (4) UStDV). */
  readonly specialPrepaymentCents: number
  /** Amounts on accounts the return has no place for yet, by group. */
  readonly unplaced: Readonly<Partial<Record<VatPosition, number>>>
}

/** A line of the form with something in it. */
export interface VatReturnLine {
  readonly line: number
  /** The section of the form it stands in (`VatFormSection`). */
  readonly section: string
  readonly label: string
  readonly baseField: string | null
  /** In whole euros, as the form asks. */
  readonly baseEuros: number | null
  readonly taxField: string | null
  readonly taxCents: number | null
}

export interface VatReturn {
  readonly form: VatForm
  readonly lines: readonly VatReturnLine[]
  /** Line 37: the output tax. */
  readonly outputTaxCents: number
  /** Lines 38 to 44. */
  readonly inputTaxCents: number
  /** Line 48, before the special prepayment. */
  readonly dueCents: number
  /** Line 50, field 83: what is to be paid, or below nothing what comes back. */
  readonly payableCents: number
  /** What the journal holds of output tax beyond the form, from rounding the bases. */
  readonly roundingCents: number
  /** Whether that is more than dropping cents off the bases explains. */
  readonly differs: boolean
  readonly unplaced: VatPeriodAmounts['unplaced']
}

/** An amount in whole euros, its cents dropped: below nothing as above. */
const wholeEuros = (cents: number): number => Math.trunc(cents / 100) || 0

/** The tax on a base in whole euros at a rate in hundredths of a percent. */
const taxOn = (euros: number, basisPoints: number): number =>
  Math.round((euros * basisPoints) / 100)

/** The form of a period out of what fell due in it. */
export function vatReturnOf(form: VatForm, amounts: VatPeriodAmounts): VatReturn {
  const bases = new Map<string, number>()
  const taxes = new Map<string, number>()

  for (const group of returnedTurnovers) {
    bases.set(turnoverField[group], amounts.turnover[group] ?? 0)
  }

  bases.set('84', amounts.recipient.netCents)
  taxes.set('85', amounts.recipient.taxCents)
  bases.set('46', amounts.service.netCents)
  taxes.set('47', amounts.service.taxCents)
  bases.set('89', amounts.acquired.standard)
  bases.set('93', amounts.acquired.reduced)
  bases.set('90', amounts.acquired.zero)
  taxes.set('66', amounts.inputTaxCents)
  taxes.set('61', amounts.acquiredInputTaxCents)
  taxes.set('62', amounts.importInputTaxCents)
  taxes.set('67', amounts.recipientInputTaxCents)
  taxes.set('39', amounts.specialPrepaymentCents)

  const lines: VatReturnLine[] = []
  const inSection = { output: 0, input: 0 }
  let rated = 0

  for (const field of form.fields) {
    const baseEuros = field.base === null ? null : wholeEuros(bases.get(field.base) ?? 0)
    // A line with a rate has no field for its tax: ELSTER works it out.
    const taxCents =
      field.tax !== null
        ? (taxes.get(field.tax) ?? 0)
        : field.basisPoints !== null && baseEuros !== null
          ? taxOn(baseEuros, field.basisPoints)
          : null

    if (field.section === 'input') {
      inSection.input += taxCents ?? 0
    } else if (field.section !== 'payment') {
      inSection.output += taxCents ?? 0
    }

    if (field.basisPoints !== null && field.section === 'taxable') {
      rated += taxCents ?? 0
    }

    if (field.tax !== '83' && ((baseEuros ?? 0) !== 0 || (taxCents ?? 0) !== 0)) {
      lines.push({
        line: field.line,
        section: field.section,
        label: field.label,
        baseField: field.base,
        baseEuros,
        taxField: field.tax,
        taxCents,
      })
    }
  }

  const dueCents = inSection.output - inSection.input
  const roundingCents = amounts.outputTaxCents - rated
  // Less than a euro is dropped off each base there is, so at most its tax is
  // missing. And each tax in the journal was rounded by itself, by up to a cent
  // where a payment is split into net and tax.
  const explained = form.fields
    .filter(
      (field) =>
        field.section === 'taxable' &&
        field.basisPoints !== null &&
        field.base !== null &&
        (bases.get(field.base) ?? 0) !== 0,
    )
    .reduce((sum, field) => sum + (field.basisPoints ?? 0) / 100, amounts.roundedTaxes)

  return {
    form,
    lines,
    outputTaxCents: inSection.output,
    inputTaxCents: inSection.input,
    dueCents,
    payableCents: dueCents - amounts.specialPrepaymentCents,
    roundingCents,
    differs: Math.abs(roundingCents) > explained,
    unplaced: amounts.unplaced,
  }
}
