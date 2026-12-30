import { addDays, type Id, type IsoDate, RuleError } from '@opengewerk/platform-domain'

import {
  accountFor,
  type AccountPurpose,
  automaticOf,
  type AutomaticTax,
  type Chart,
  ChartError,
  rangeOf,
  shippedNumbers,
} from '../chart/chart.js'
import { cashDiscountLastDay } from '../model/payment.js'
import { shippedRules } from '../rules/shipped.js'
import { isCreditNote, type ReceivedInvoice } from './received-invoice.js'
import { isCalendarDay } from '@opengewerk/platform-domain/calendar-day'

/**
 * An invoice a business got and has to pay (#338, Feature-Gliederung 4.7):
 * whose it is, what it asks for, where each part of it is booked and which job
 * it belongs to. It comes from an e-invoice that brought its values along
 * (#337) or from a paper somebody typed in, is approved by somebody who may,
 * and is booked with that.
 */

export type IncomingInvoiceId = Id<'incoming-invoice'>

/**
 * Where an invoice stands: entered and waiting, approved and booked, turned
 * down, or cancelled again after it was booked.
 */
export const incomingInvoiceStates = ['entered', 'approved', 'rejected', 'cancelled'] as const

export type IncomingInvoiceState = (typeof incomingInvoiceStates)[number]

export const incomingInvoiceStateLabels: Readonly<Record<IncomingInvoiceState, string>> = {
  entered: 'Wartet auf Freigabe',
  approved: 'Freigegeben',
  rejected: 'Abgelehnt',
  cancelled: 'Storniert',
}

/**
 * The tax on a part of the invoice, as the recipient sees it:
 *
 * - `standard`, `reduced`: shown on the invoice, and deducted (section 15 UStG),
 * - `reverse_charge`: none shown, the business owes it itself and deducts it
 *   as well (section 13b (2) UStG), for a construction work by a subcontractor,
 * - `eu_standard`, `eu_reduced`: goods from another country of the EU, free of
 *   tax there (#1325): the business owes the tax on the acquisition and
 *   deducts it (sections 1a and 15 (1) no. 3 UStG). No invoice says the rate,
 * - `eu_zero`: such goods at the zero rate of section 12 (3) UStG, which only
 *   a business that runs the system itself buys so (#1347): no tax, but the
 *   base goes into the return all the same (field 90),
 * - `eu_service`: a service from there, such as software, under section 13b (1),
 * - `import`: the tax on goods from outside the EU, which the customs office or
 *   the carrier who paid it asks for (section 15 (1) no. 2 UStG, #1473). The
 *   goods stand in the invoice of their supplier, so a part with it is the tax
 *   alone; the duty is a part of its own without a tax,
 * - `none`: nothing shown and nothing owed: a small business, a tax-free
 *   supply, the zero rate.
 */
export const incomingTaxes = [
  'standard',
  'reduced',
  'reverse_charge',
  'eu_standard',
  'eu_reduced',
  'eu_zero',
  'eu_service',
  'import',
  'none',
] as const

export type IncomingTax = (typeof incomingTaxes)[number]

/**
 * The tax of a part in words, with the figure of the rates it goes by
 * (`incomingRatesOn` of its day). Without them the rate is named and not
 * numbered: which figure it had depends on the day.
 */
export function incomingTaxLabel(tax: IncomingTax, rates: TaxRates | null): string {
  const rate = (of: keyof TaxRates) =>
    rates === null
      ? { standard: 'Regelsatz', reduced: 'Ermäßigt' }[of]
      : `${(rates[of] / 100).toLocaleString('de-DE')} %`

  switch (tax) {
    case 'standard':
    case 'reduced':
      return rate(tax)
    case 'reverse_charge':
      return '§ 13b UStG, wir schulden die Steuer'
    case 'eu_standard':
      return `EU-Einkauf ${rate('standard')}, wir schulden die Steuer`
    case 'eu_reduced':
      return `EU-Einkauf ${rate('reduced')}, wir schulden die Steuer`
    case 'eu_zero':
      return 'EU-Einkauf 0 % (§ 12 Abs. 3 UStG)'
    case 'eu_service':
      return 'EU-Leistung, wir schulden die Steuer'
    case 'import':
      return 'Einfuhrumsatzsteuer'
    case 'none':
      return 'Keine Umsatzsteuer'
  }
}

/** The taxes no invoice shows, for the business owes them itself, with the rate of each. */
export const ownTaxRates = {
  reverse_charge: 'standard',
  eu_standard: 'standard',
  eu_reduced: 'reduced',
  eu_service: 'standard',
} as const satisfies Partial<Record<IncomingTax, 'standard' | 'reduced'>>

export type OwnTax = keyof typeof ownTaxRates

export const ownTaxes = Object.keys(ownTaxRates) as readonly OwnTax[]

export function isOwnTax(tax: IncomingTax): tax is OwnTax {
  return tax in ownTaxRates
}

/** The rates of a day, in basis points. */
export interface TaxRates {
  readonly standard: number
  readonly reduced: number
}

/** What the business owes itself for a part of an invoice. */
export function ownTaxCents(
  position: Pick<IncomingPosition, 'tax' | 'netCents'>,
  rates: TaxRates,
): number {
  return isOwnTax(position.tax)
    ? Math.round((position.netCents * rates[ownTaxRates[position.tax]]) / 10_000)
    : 0
}

/** A part of an invoice: one account, one tax, and the job it belongs to. */
export interface IncomingPosition {
  readonly account: string
  readonly tax: IncomingTax
  readonly netCents: number
  /**
   * As the invoice shows it; nothing for what the business owes itself, and for
   * `none`. With `import` it is all there is, and the account counts only where
   * the business deducts no tax.
   */
  readonly taxCents: number
  readonly jobId: string | null
}

/** A cash discount the supplier offers: until a day, in hundredths of a percent. */
export interface IncomingDiscount {
  readonly until: IsoDate
  readonly hundredths: number
  /** The amount it is reckoned on where that is not the whole invoice, or null. */
  readonly baseCents: number | null
}

export interface IncomingInvoiceValues {
  readonly supplierId: string
  readonly number: string
  /** A credit note takes back what an invoice asked for; its amounts stand without a sign. */
  readonly creditNote: boolean
  readonly issuedOn: IsoDate
  /** The last day of the supply, or nothing where the invoice names none. */
  readonly suppliedOn: IsoDate | null
  /** The day it came: no tax is deducted before (section 15 (1) no. 1 UStG). */
  readonly receivedOn: IsoDate
  readonly dueOn: IsoDate | null
  readonly discounts: readonly IncomingDiscount[]
  readonly positions: readonly IncomingPosition[]
}

export const incomingInvoiceLimits = {
  number: 60,
  positions: 50,
  discounts: 3,
  /** 100,000,000 euros, far above any invoice and far below what a sum may hold. */
  amountCents: 10_000_000_000,
  /** In hundredths of a percent: no supplier gives more than a tenth away. */
  discountHundredths: 1_000,
} as const

/** What the invoice asks for: the net of its parts and the tax it shows. */
export function incomingTotals(positions: readonly IncomingPosition[]): {
  readonly netCents: number
  readonly taxCents: number
  readonly grossCents: number
} {
  const netCents = positions.reduce((sum, each) => sum + each.netCents, 0)
  const taxCents = positions.reduce((sum, each) => sum + each.taxCents, 0)

  return { netCents, taxCents, grossCents: netCents + taxCents }
}

/**
 * How far the tax of a part may lie off its rate, in cents: a supplier rounds
 * line by line or on the sum, and a sum of many lines adds up its roundings.
 */
const roundingCents = 50

/** The rates of the tax on a day, in basis points. */
export function incomingRates(day: IsoDate): TaxRates {
  return {
    standard: shippedRules.valueAt('vat.standard', 'basis_points', day),
    reduced: shippedRules.valueAt('vat.reduced', 'basis_points', day),
  }
}

/** The rates on a day somebody typed or a file says, or null where no rule reaches back to it. */
export function incomingRatesOn(day: IsoDate): TaxRates | null {
  try {
    return incomingRates(day)
  } catch (error) {
    if (error instanceof RuleError) {
      return null
    }

    throw error
  }
}

/** The day the tax of an invoice goes by: that of the supply, else that of the invoice. */
export const incomingTaxDay = (
  values: Pick<IncomingInvoiceValues, 'issuedOn' | 'suppliedOn'>,
): IsoDate =>
  values.suppliedOn !== null && isCalendarDay(values.suppliedOn)
    ? values.suppliedOn
    : values.issuedOn

/**
 * Why an invoice cannot be kept as it is, or null. German, because the office
 * reads it. Whether the accounts fit is `positionProblem`'s.
 */
export function incomingInvoiceProblem(
  values: IncomingInvoiceValues,
  today: IsoDate,
  rates: { readonly standard: number; readonly reduced: number },
): string | null {
  const number = values.number.trim()

  if (number === '') {
    return 'Die Rechnungsnummer fehlt.'
  }

  if ([...number].length > incomingInvoiceLimits.number || /\p{C}/u.test(number)) {
    return `Die Rechnungsnummer hat höchstens ${String(incomingInvoiceLimits.number)} Zeichen und keine Steuerzeichen.`
  }

  for (const [day, name] of [
    [values.issuedOn, 'Das Rechnungsdatum'],
    [values.receivedOn, 'Der Tag des Eingangs'],
  ] as const) {
    if (!isCalendarDay(day)) {
      return `${name} fehlt.`
    }

    if (day > today) {
      return `${name} liegt in der Zukunft.`
    }
  }

  for (const day of [values.suppliedOn, values.dueOn]) {
    if (day !== null && !isCalendarDay(day)) {
      return 'Ein Datum ist kein Tag des Kalenders.'
    }
  }

  if (values.receivedOn < values.issuedOn) {
    return 'Eine Rechnung kommt nicht vor dem Tag, an dem sie geschrieben wurde.'
  }

  if (values.dueOn !== null && values.dueOn < values.issuedOn) {
    return 'Fällig ist eine Rechnung frühestens an ihrem Datum.'
  }

  if (values.positions.length === 0) {
    return 'Die Rechnung braucht mindestens einen Betrag.'
  }

  if (values.positions.length > incomingInvoiceLimits.positions) {
    return `Eine Rechnung hat höchstens ${String(incomingInvoiceLimits.positions)} Beträge.`
  }

  for (const position of values.positions) {
    if (position.tax === 'import') {
      if (position.netCents !== 0) {
        return 'Zur Einfuhrumsatzsteuer gehört kein Nettobetrag. Die Ware steht in der Rechnung des Lieferanten, der Zoll ist ein eigener Betrag ohne Umsatzsteuer.'
      }

      if (position.taxCents === 0) {
        return 'Die Einfuhrumsatzsteuer ist größer als null.'
      }
    } else if (
      !Number.isInteger(position.netCents) ||
      position.netCents <= 0 ||
      position.netCents > incomingInvoiceLimits.amountCents
    ) {
      return 'Jeder Betrag ist netto größer als null.'
    }

    if (
      !Number.isInteger(position.taxCents) ||
      position.taxCents < 0 ||
      position.taxCents > incomingInvoiceLimits.amountCents
    ) {
      return 'Die Umsatzsteuer ist ein Betrag ab null.'
    }

    if (position.tax === 'reverse_charge' && position.taxCents !== 0) {
      return 'Nach § 13b UStG weist die Rechnung keine Umsatzsteuer aus. Weist sie eine aus, braucht ihr eine berichtigte.'
    }

    if (isOwnTax(position.tax) && position.taxCents !== 0) {
      return 'Schuldet der Betrieb die Steuer für einen Einkauf in der EU selbst, weist die Rechnung keine aus. Weist sie eine aus, gehört diese Auswahl nicht dazu.'
    }

    if (position.tax === 'eu_zero' && position.taxCents !== 0) {
      return 'Zum Nullsteuersatz weist auch eine Rechnung aus der EU keine Umsatzsteuer aus.'
    }

    if (position.tax === 'none' && position.taxCents !== 0) {
      return 'Ohne Umsatzsteuer steht auch keine in der Rechnung.'
    }

    if (position.tax === 'standard' || position.tax === 'reduced') {
      const expected = Math.round((position.netCents * rates[position.tax]) / 10_000)

      if (Math.abs(position.taxCents - expected) > roundingCents) {
        return `Die Umsatzsteuer passt nicht zum Satz: ${incomingTaxLabel(position.tax, rates)} auf den Nettobetrag ist etwas anderes.`
      }
    }
  }

  if (values.discounts.length > incomingInvoiceLimits.discounts) {
    return `Eine Rechnung nennt höchstens ${String(incomingInvoiceLimits.discounts)} Skontofristen.`
  }

  // The customs office gives none, and a carrier only passes the tax on.
  if (values.discounts.length > 0 && values.positions.some(({ tax }) => tax === 'import')) {
    return 'Auf Einfuhrumsatzsteuer gibt es kein Skonto. Nennt die Rechnung eines, bitte die Einfuhrumsatzsteuer getrennt erfassen.'
  }

  for (const discount of values.discounts) {
    if (!isCalendarDay(discount.until) || discount.until < values.issuedOn) {
      return 'Eine Skontofrist endet frühestens am Rechnungsdatum.'
    }

    if (
      !Number.isInteger(discount.hundredths) ||
      discount.hundredths <= 0 ||
      discount.hundredths > incomingInvoiceLimits.discountHundredths
    ) {
      return 'Skonto liegt über 0 und höchstens bei 10 Prozent.'
    }

    if (
      discount.baseCents !== null &&
      (!Number.isInteger(discount.baseCents) ||
        discount.baseCents <= 0 ||
        discount.baseCents > incomingTotals(values.positions).grossCents)
    ) {
      return 'Skonto rechnet sich auf einen Betrag der Rechnung, höchstens auf den ganzen.'
    }
  }

  return null
}

/**
 * Whether an account is the one for the other tax. DATEV keeps five numbers
 * for goods at each rate, 3420 to 3424 and 3425 to 3429, and an own account
 * may have any of them.
 */
function isOneOf(account: string, other: string, tax: IncomingTax): boolean {
  const first = Number(other)
  const numbers = tax === 'eu_standard' || tax === 'eu_reduced' ? 5 : 1

  return Number(account) >= first && Number(account) < first + numbers
}

/** The automatic tax an account may have for a part with this tax. */
const automaticFor: Readonly<Record<IncomingTax, AutomaticTax | null>> = {
  standard: 'input_standard',
  reduced: 'input_reduced',
  reverse_charge: 'input_reverse_charge',
  eu_standard: 'input_acquisition',
  eu_reduced: 'input_acquisition',
  eu_zero: null,
  eu_service: 'input_reverse_charge',
  import: null,
  none: null,
}

/**
 * The assets an invoice of a supplier may go to: what the business goes on
 * using, its stocks with what was paid on them ahead, and what belongs to a
 * later period. Every other asset is money, a claim or the tax deducted,
 * which something else books, also on an account of the business's own.
 */
const boughtAssets: Readonly<Record<Chart, readonly (readonly [from: string, to: string])[]>> = {
  skr03: [
    ['0000', '0599'],
    ['0980', '0989'],
    ['1510', '1519'],
    ['3970', '3989'],
  ],
  skr04: [
    ['0100', '0999'],
    ['1000', '1199'],
    ['1900', '1949'],
  ],
}

/**
 * The account for the other of two taxes whose automatic is one: goods at the
 * other rate, and services from the EU beside construction work.
 */
const accountOfTheOther: Readonly<Partial<Record<IncomingTax, AccountPurpose>>> = {
  reverse_charge: 'services_eu',
  eu_standard: 'goods_acquisition_reduced',
  eu_reduced: 'goods_acquisition_standard',
  eu_service: 'construction_reverse_charge',
}

/**
 * Why a part cannot be booked on its account, or null: the account is kept by
 * the business, takes an expense or something it goes on using, and does not
 * reckon another tax by itself.
 */
export function positionProblem(
  chart: Chart,
  position: Pick<IncomingPosition, 'account' | 'tax'>,
  ownAccounts: ReadonlySet<string>,
  day: IsoDate,
): string | null {
  const { account, tax } = position

  try {
    if (!shippedNumbers(chart).has(account) && !ownAccounts.has(account)) {
      return `Das Konto ${account} führt dieser Betrieb nicht.`
    }

    const { kind } = rangeOf(chart, account)

    if (
      kind !== 'expense' &&
      !(
        kind === 'asset' &&
        boughtAssets[chart].some(([from, to]) => from <= account && account <= to)
      )
    ) {
      return `Auf das Konto ${account} gehört keine Eingangsrechnung, sondern auf ein Aufwandskonto oder eine Anlage.`
    }

    const automatic = automaticOf(chart, account, day)

    const other = accountOfTheOther[tax]

    if (
      (automatic !== null && automatic !== automaticFor[tax]) ||
      (other !== undefined && isOneOf(account, accountFor(chart, other, day).number, tax))
    ) {
      return `Das Konto ${account} rechnet seine Steuer selbst, und zwar eine andere als „${incomingTaxLabel(tax, incomingRatesOn(day))}“.`
    }
  } catch (error) {
    if (error instanceof ChartError) {
      return error.message
    }

    throw error
  }

  return null
}

export const inputVatPurposes = [
  'input_vat_standard',
  'input_vat_reduced',
  'input_vat_reverse_charge',
  'input_vat_acquisition_reduced',
  'input_vat_acquisition_standard',
  'input_vat_import',
] as const satisfies readonly AccountPurpose[]

/** The account OpenGewerk proposes for a tax, where it ships one that fits. */
export function proposedAccount(chart: Chart, tax: IncomingTax, day: IsoDate): string {
  const purpose: Readonly<Record<IncomingTax, AccountPurpose>> = {
    standard: 'goods_standard',
    reduced: 'goods_reduced',
    reverse_charge: 'construction_reverse_charge',
    eu_standard: 'goods_acquisition_standard',
    eu_reduced: 'goods_acquisition_reduced',
    // No account of the charts is for it; one without a tax of its own, as for none.
    eu_zero: 'external_services',
    eu_service: 'services_eu',
    import: 'external_services',
    none: 'external_services',
  }

  return accountFor(chart, purpose[tax], day).number
}

/** A discount with the last day to pay for it and what it takes off the whole invoice. */
export interface IncomingDiscountStep extends IncomingDiscount {
  /** The day, or the next working day where it ends on none (section 193 BGB). */
  readonly lastDay: IsoDate
  /** Taken off where the whole invoice is paid. */
  readonly cents: number
}

/** The discounts of an invoice, the highest first. */
export function incomingDiscountSteps(
  invoice: { readonly discounts: readonly IncomingDiscount[]; readonly grossCents: number },
  holiday: (on: IsoDate) => boolean,
): readonly IncomingDiscountStep[] {
  return invoice.discounts
    .map((discount) => ({
      ...discount,
      lastDay: cashDiscountLastDay(discount.until, holiday),
      cents: Math.round(
        ((discount.baseCents ?? invoice.grossCents) * discount.hundredths) / 10_000,
      ),
    }))
    .sort((left, right) => right.cents - left.cents)
}

/** The discount a payment on a day may still take: the highest one left, or null. */
export function discountOnDay<Step extends Pick<IncomingDiscountStep, 'lastDay'>>(
  steps: readonly Step[],
  day: IsoDate,
): Step | null {
  return steps.find((step) => day <= step.lastDay) ?? null
}

/** A payment on an invoice, as far as its discount depends on it. */
export interface IncomingPaid {
  readonly paidOn: IsoDate
  readonly amountCents: number
  readonly discountCents: number
}

/** An invoice with its discounts and what was paid on it, as far as a discount goes by that. */
export interface Discounted {
  readonly grossCents: number
  readonly steps: readonly Pick<IncomingDiscountStep, 'cents' | 'lastDay'>[]
  /** The payments that count, each with its own day. */
  readonly payments: readonly IncomingPaid[]
}

/**
 * What the payments before earned and what came off already, both times the
 * gross of the invoice, so that nothing is rounded on the way. Each payment
 * earns by the discount of its own day, as much of it as it is of the invoice.
 */
function earnedBefore({ grossCents, steps, payments }: Discounted): number {
  return payments.reduce((sum, { paidOn, amountCents, discountCents }) => {
    const cents = discountOnDay(steps, paidOn)?.cents ?? 0

    return sum + cents * (amountCents + discountCents) - discountCents * grossCents
  }, 0)
}

/**
 * The most that comes off with a payment on a day which settles `settledCents`
 * together with it: what all payments earned by the discounts of their own
 * days, less what came off before. So the payments share one discount, and a
 * later one still brings what an earlier one left out, but never more than it
 * settles.
 */
export function discountWithin(invoice: Discounted, paidOn: IsoDate, settledCents: number): number {
  const { cents } = discountOnDay(invoice.steps, paidOn) ?? { cents: 0 }

  return cents === 0
    ? 0
    : Math.min(
        settledCents,
        Math.max(
          0,
          Math.round((earnedBefore(invoice) + cents * settledCents) / invoice.grossCents),
        ),
      )
}

/** Whether the payments still cover the discount already taken, rounding only the total. */
export function incomingDiscountCovered(invoice: Discounted): boolean {
  return Math.round(earnedBefore(invoice) / invoice.grossCents) >= 0
}

/** The discount that goes with a payment of so much money: `discountWithin` solved for it. */
export function discountBeside(invoice: Discounted, paidOn: IsoDate, amountCents: number): number {
  const { cents } = discountOnDay(invoice.steps, paidOn) ?? { cents: 0 }

  return cents === 0
    ? 0
    : Math.max(
        0,
        Math.round((earnedBefore(invoice) + cents * amountCents) / (invoice.grossCents - cents)),
      )
}

/** What an approved invoice still asks for, after what was paid and taken off. */
export function openOfIncoming(
  grossCents: number,
  payments: readonly { readonly amountCents: number; readonly discountCents: number }[],
): number {
  return payments.reduce(
    (left, payment) => left - payment.amountCents - payment.discountCents,
    grossCents,
  )
}

/**
 * The particulars section 14 (4) UStG asks of an invoice, without which no tax
 * is deducted, and which of them a small invoice up to 250 euros may leave out
 * (section 33 UStDV). What an e-invoice says is read from it; of a paper,
 * whoever types it in says what it shows.
 */
export const invoiceParticulars = [
  'seller',
  'buyer',
  'tax_number',
  'issued_on',
  'number',
  'supply',
  'supplied_on',
  'rates',
] as const

export type InvoiceParticular = (typeof invoiceParticulars)[number]

export const invoiceParticularLabels: Readonly<Record<InvoiceParticular, string>> = {
  seller: 'Name und Anschrift des Lieferanten',
  buyer: 'Name und Anschrift des eigenen Betriebs',
  tax_number: 'Steuernummer oder USt-IdNr. des Lieferanten',
  issued_on: 'Rechnungsdatum',
  number: 'Rechnungsnummer',
  supply: 'Menge und Art der Lieferung oder Leistung',
  supplied_on: 'Tag oder Monat der Lieferung oder Leistung',
  rates: 'Nettobetrag, Steuersatz und Steuer, oder der Hinweis, warum keine anfällt',
}

/** The most a small invoice comes to, gross (section 33 UStDV). */
export const smallInvoiceCents = 25_000

const neededOnSmall: ReadonlySet<InvoiceParticular> = new Set([
  'seller',
  'issued_on',
  'supply',
  'rates',
])

/**
 * The particulars an invoice lacks. Where the business owes the tax itself the
 * relief for a small invoice does not hold (section 33 sentence 3 UStDV). A
 * notice of the customs office is no invoice: its tax is deducted with it alone
 * (section 15 (1) no. 2 UStG). What stands beside it without tax, mostly the
 * duty, has none to lose.
 */
export function missingParticulars(
  shown: ReadonlySet<InvoiceParticular>,
  grossCents: number,
  positions: readonly Pick<IncomingPosition, 'tax'>[],
): readonly InvoiceParticular[] {
  if (
    positions.some(({ tax }) => tax === 'import') &&
    positions.every(({ tax }) => tax === 'import' || tax === 'none')
  ) {
    return []
  }

  // Goods from the EU are bought there, also at the zero rate (section 33 sentence 3 UStDV).
  const small =
    grossCents <= smallInvoiceCents &&
    positions.every((each) => !isOwnTax(each.tax) && each.tax !== 'eu_zero')

  return invoiceParticulars.filter(
    (each) => !shown.has(each) && (!small || neededOnSmall.has(each)),
  )
}

/** A name and a place alone do not say who it is: its postcode or its street goes with them. */
function addressed(party: ReceivedInvoice['seller']): boolean {
  return (
    party.name !== null &&
    party.city !== null &&
    (party.postalCode !== null || party.street !== null)
  )
}

/** The particulars an e-invoice shows. */
export function particularsOf(invoice: ReceivedInvoice): ReadonlySet<InvoiceParticular> {
  const shown: readonly [InvoiceParticular, boolean][] = [
    ['seller', addressed(invoice.seller)],
    ['buyer', addressed(invoice.buyer)],
    ['tax_number', invoice.seller.vatId !== null || invoice.seller.taxNumber !== null],
    ['issued_on', invoice.issuedOn !== null],
    ['number', invoice.number !== null],
    [
      'supply',
      invoice.lines.length > 0 &&
        invoice.lines.every((line) => line.name !== null && line.quantity !== null),
    ],
    // A month is enough (section 31 (4) UStDV).
    ['supplied_on', invoice.deliveredOn !== null || invoice.periodUntil !== null],
    [
      'rates',
      invoice.taxes.length > 0 &&
        invoice.taxes.every(
          (tax) =>
            tax.taxableCents !== null &&
            (tax.exemption !== null || (tax.rate !== null && tax.taxCents !== null)),
        ),
    ],
  ]

  return new Set(shown.filter(([, there]) => there).map(([each]) => each))
}

/** A part as proposed: of an invoice in another currency its tax, and no amount. */
export interface SuggestedPosition extends Pick<IncomingPosition, 'tax'> {
  readonly netCents: number | null
  readonly taxCents: number | null
}

/** What an e-invoice brings for the form, which somebody looks over before it is kept. */
export interface IncomingSuggestion {
  readonly number: string | null
  readonly creditNote: boolean
  readonly issuedOn: IsoDate | null
  readonly suppliedOn: IsoDate | null
  readonly dueOn: IsoDate | null
  readonly discounts: readonly IncomingDiscount[]
  readonly positions: readonly SuggestedPosition[]
  readonly shown: ReadonlySet<InvoiceParticular>
  /** What somebody has to look at before the values of the file are taken. */
  readonly notes: readonly string[]
}

/** The countries of the EU beside Germany, as an invoice writes them (ISO 3166-1). */
const otherMemberStates: ReadonlySet<string> = new Set(
  'AT BE BG CY CZ DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK'.split(' '),
)

/**
 * The tax of one group of EN 16931: S by its rate, AE under section 13b, from
 * a seller in another country of the EU as a service from there, K as goods
 * from there, the others without. Null for a rate that is none here. K says no
 * rate: the usual one is proposed, with a note.
 */
function taxOfGroup(
  tax: ReceivedInvoice['taxes'][number],
  rates: { readonly standard: number; readonly reduced: number },
  sellerCountry: string | null,
): IncomingTax | null {
  if (tax.category === 'AE') {
    return sellerCountry !== null && otherMemberStates.has(sellerCountry)
      ? 'eu_service'
      : 'reverse_charge'
  }

  if (tax.category === 'K') {
    return 'eu_standard'
  }

  if (tax.category !== 'S') {
    return 'none'
  }

  const basisPoints = tax.rate === null ? null : Math.round(Number(tax.rate) * 100)

  return basisPoints === rates.standard
    ? 'standard'
    : basisPoints === rates.reduced
      ? 'reduced'
      : null
}

/**
 * The discounts in the payment terms, as XRechnung writes them (BR-DE-18); in
 * another currency without those on an amount, which would pass for euros.
 */
export function discountsOfTerms(
  terms: string | null,
  issuedOn: IsoDate | null,
  foreign = false,
): readonly IncomingDiscount[] {
  if (terms === null || issuedOn === null) {
    return []
  }

  return [
    ...terms.matchAll(
      /#SKONTO#TAGE=(\d{1,3})#PROZENT=(\d{1,2})\.(\d{2})#(?:BASISBETRAG=(-?\d{1,10})\.(\d{2})#)?/g,
    ),
  ]
    .map(([, days, whole, places, base, cents]) => ({
      until: addDays(issuedOn, Number(days)),
      hundredths: Number(whole) * 100 + Number(places),
      baseCents: base === undefined ? null : Number(`${base}${cents ?? '00'}`),
    }))
    .filter(
      (each) =>
        each.hundredths > 0 &&
        each.hundredths <= incomingInvoiceLimits.discountHundredths &&
        (each.baseCents === null || (!foreign && each.baseCents > 0)),
    )
    .slice(0, incomingInvoiceLimits.discounts)
}

/** An amount in the currency of the file, which need not be one there is. */
function amountIn(currency: string | null, cents: number): string {
  const amount = (cents / 100).toLocaleString('de-DE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

  return `${amount}\u00a0${currency === null || currency === 'EUR' ? '€' : currency}`
}

/**
 * Reads the values for the form out of an e-invoice. The parts come from its
 * tax breakdown, one for each rate, and not from its lines: they carry the
 * allowances on the whole invoice, and an account is chosen per part.
 */
export function suggestionOf(
  invoice: ReceivedInvoice,
  rates: { readonly standard: number; readonly reduced: number },
): IncomingSuggestion {
  const groups = invoice.taxes.map((tax) => ({
    tax,
    kind: taxOfGroup(tax, rates, invoice.seller.country),
  }))
  const positions = groups.flatMap(({ tax, kind }) =>
    kind === null || tax.taxableCents === null || tax.taxableCents <= 0
      ? []
      : [
          {
            tax: kind,
            netCents: tax.taxableCents,
            // Not said by the file, it is for somebody to enter and not nothing.
            taxCents: kind === 'standard' || kind === 'reduced' ? tax.taxCents : 0,
          },
        ],
  )
  const unsaid = positions.some((each) => each.taxCents === null)
  const gross = incomingTotals(
    positions.map((each) => ({
      ...each,
      taxCents: each.taxCents ?? 0,
      account: '',
      jobId: null,
    })),
  ).grossCents
  const { grossCents, payableCents } = invoice.totals
  // Taken as they are, the amounts of another currency would pass for euros.
  const foreign = invoice.currency !== null && invoice.currency !== 'EUR'
  const notes = [
    foreign
      ? `Die Rechnung lautet auf ${invoice.currency}. OpenGewerk bucht nur in Euro, die Beträge bitte umgerechnet eintragen.`
      : null,
    invoice.taxes.some((tax) => tax.category === 'K')
      ? 'Die Ware kommt aus einem anderen Land der EU und ist dort steuerfrei. Die Erwerbsteuer (§ 1a UStG) schuldet ihr selbst. Vorgeschlagen ist der allgemeine Steuersatz; gilt für die Ware der ermäßigte oder, für die eigene Photovoltaikanlage, der Nullsteuersatz, bitte ändern.'
      : null,
    // The file says the country and not the kind of work: what is done at a
    // property here falls under section 13b (2), not (1), whoever does it.
    groups.some(({ kind }) => kind === 'eu_service')
      ? 'Die Rechnung kommt aus einem anderen Land der EU, vorgeschlagen ist „EU-Leistung“. Geht es um Arbeiten an einem Gebäude oder Grundstück in Deutschland, bitte „§ 13b UStG“ wählen.'
      : null,
    groups.some(({ kind }) => kind === null)
      ? 'Ein Steuersatz der Rechnung ist weder der allgemeine noch der ermäßigte. Die Beträge bitte selbst eintragen.'
      : null,
    groups.some(({ tax, kind }) => kind !== null && (tax.taxableCents ?? 0) <= 0)
      ? 'Ein Betrag der Rechnung liegt nicht über null. Die Beträge bitte selbst eintragen.'
      : null,
    unsaid && !foreign
      ? 'Zu einem Steuersatz nennt die Rechnung keine Umsatzsteuer. Den Betrag bitte selbst eintragen.'
      : null,
    // Where parts are left out, the sum differs for a reason named already.
    !unsaid && positions.length === groups.length && grossCents !== null && gross !== grossCents
      ? 'Die Summe der Steuersätze ergibt nicht den Betrag der Rechnung. Die Beträge bitte prüfen.'
      : null,
    grossCents !== null && payableCents !== null && payableCents !== grossCents
      ? `Die Rechnung lautet über ${amountIn(invoice.currency, grossCents)}, zu zahlen sind laut Rechnung noch ${amountIn(invoice.currency, payableCents)}. Was davor schon bezahlt ist, bitte nach der Freigabe als Zahlung eintragen. Sind die Abschlagsrechnungen hier schon erfasst, bitte nur eintragen, was danach noch offen war.`
      : null,
  ].filter((note) => note !== null)

  return {
    number: invoice.number,
    creditNote: isCreditNote(invoice),
    issuedOn: invoice.issuedOn,
    suppliedOn: invoice.deliveredOn ?? invoice.periodUntil,
    dueOn: invoice.dueOn,
    discounts: discountsOfTerms(invoice.paymentTerms, invoice.issuedOn, foreign),
    positions: foreign
      ? positions.map(({ tax }) => ({ tax, netCents: null, taxCents: null }))
      : positions,
    shown: particularsOf(invoice),
    notes,
  }
}
