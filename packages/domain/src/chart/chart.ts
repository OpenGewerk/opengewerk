import type { Id, IsoDate } from '@opengewerk/platform-domain'

import type { TaxTreatment } from '../model/document.js'
import type { VatRate } from '../rules/tax.js'
import skr03 from './data/skr03.json' with { type: 'json' }
import skr04 from './data/skr04.json' with { type: 'json' }

/**
 * The charts of accounts a business keeps its books in (#320): the standard
 * charts of DATEV, SKR03 ordered by the flow of the business, SKR04 by the
 * financial statements. A business chooses one when it starts its books and
 * may change it as long as nothing is booked and it keeps no own accounts.
 *
 * Neither is shipped whole. DATEV prints both with the note that they may not
 * be reprinted, not even in part, and a business books on a few dozen of the
 * more than a thousand accounts. What ships is what OpenGewerk books itself,
 * each account with the page of the chart it comes from, and the ranges of the
 * chart, so that any number has its kind and its place in the reports. Every
 * further account a business keeps is its own (`ownAccountProblem`).
 */
export const charts = ['skr03', 'skr04'] as const

export type Chart = (typeof charts)[number]

export const chartLabels: Readonly<Record<Chart, string>> = { skr03: 'SKR03', skr04: 'SKR04' }

/**
 * Ledger accounts have four digits in both charts, the length DATEV sets for
 * them by default, and a booking batch for DATEV names that length in its
 * header (#344). Fixed and not a setting (decided on 28.11.2026): a firm of
 * tax advisers that works with longer accounts maps them on import.
 */
export const accountNumberLength = 4

/**
 * Accounts of customers and suppliers have five digits, debtors below the
 * creditors, as in both charts.
 */
export const personAccountRanges = {
  debtors: { from: 10_000, to: 69_999 },
  creditors: { from: 70_000, to: 99_999 },
} as const

/** What an account is in the balance sheet or the profit and loss account. */
export const accountKinds = [
  'asset',
  'liability',
  'equity',
  /** Withdrawals and contributions of the owner, outside the profit. */
  'private',
  'revenue',
  'expense',
  /** Balances carried forward and statistical accounts, class 9 of both charts. */
  'carryforward',
] as const

export type AccountKind = (typeof accountKinds)[number]

export const accountKindLabels: Readonly<Record<AccountKind, string>> = {
  asset: 'Aktivkonto',
  liability: 'Passivkonto',
  equity: 'Eigenkapital',
  private: 'Privatkonto',
  revenue: 'Ertrag',
  expense: 'Aufwand',
  carryforward: 'Vortrag und Statistik',
}

/**
 * Where an account goes in the profit statement of a business that does not
 * keep a balance sheet, the Anlage EÜR. Positions and not the lines of the
 * form: the form renumbers its lines from year to year, and the lines of each
 * year come as a rule package with #341, which places these positions on
 * them. An account without a position has no place in the statement, a bank
 * account for one.
 */
export const euerPositions = [
  'small_business_revenue',
  'taxable_revenue',
  'tax_free_revenue',
  'vat_received',
  'vat_refunded',
  'asset_disposals',
  'private_vehicle_use',
  'other_withdrawals',
  'reserves_released',
  'goods',
  'external_services',
  'personnel',
  'depreciation_buildings',
  'depreciation_intangible',
  'depreciation_movable',
  'special_depreciation',
  'investment_deduction_offset',
  'low_value_assets',
  'pooled_assets',
  'disposed_book_value',
  'rent',
  'second_household',
  'premises_other',
  'telecom',
  'travel',
  'training',
  'advice',
  'leasing',
  'repairs',
  'fees_insurance',
  'it_costs',
  'work_supplies',
  'waste',
  'packaging_transport',
  'advertising',
  'interest_assets',
  'interest',
  'input_tax',
  'vat_paid',
  'reserves_added',
  'other_expenses',
  'gifts',
  'gifts_nondeductible',
  'entertainment',
  'entertainment_nondeductible',
  'meals',
  'home_office',
  'home_office_nondeductible',
  'home_day_allowance',
  'other_limited',
  'other_nondeductible',
  'trade_tax',
  'vehicle_leasing',
  'vehicle_tax_insurance',
  'vehicle_other',
  'private_vehicle_trips',
  'commute_total',
  'commute_deductible',
] as const

export type EuerPosition = (typeof euerPositions)[number]

export const euerPositionLabels: Readonly<Record<EuerPosition, string>> = {
  small_business_revenue: 'Betriebseinnahmen als Kleinunternehmer',
  taxable_revenue: 'Umsatzsteuerpflichtige Betriebseinnahmen',
  tax_free_revenue: 'Umsatzsteuerfreie und nicht steuerbare Betriebseinnahmen, 0 % und § 13b UStG',
  vat_received: 'Vereinnahmte Umsatzsteuer',
  vat_refunded: 'Vom Finanzamt erstattete Umsatzsteuer',
  asset_disposals: 'Veräußerung oder Entnahme von Anlagevermögen',
  private_vehicle_use: 'Private Kfz-Nutzung',
  other_withdrawals: 'Sonstige Sach-, Nutzungs- und Leistungsentnahmen',
  reserves_released: 'Auflösung von Rücklagen und Ausgleichsposten',
  goods: 'Waren, Rohstoffe und Hilfsstoffe',
  external_services: 'Bezogene Fremdleistungen',
  personnel: 'Ausgaben für eigenes Personal',
  depreciation_buildings: 'AfA auf Grundstücke und Gebäude',
  depreciation_intangible: 'AfA auf immaterielle Wirtschaftsgüter',
  depreciation_movable: 'AfA auf bewegliche Wirtschaftsgüter',
  special_depreciation: 'Sonderabschreibungen nach § 7b und § 7g Abs. 5 EStG',
  investment_deduction_offset: 'Herabsetzungsbeträge nach § 7g Abs. 2 EStG',
  low_value_assets: 'Geringwertige Wirtschaftsgüter',
  pooled_assets: 'Auflösung Sammelposten',
  disposed_book_value: 'Restbuchwert ausgeschiedener Anlagegüter',
  rent: 'Miete und Pacht für Geschäftsräume',
  second_household: 'Doppelte Haushaltsführung',
  premises_other: 'Sonstige Aufwendungen für betrieblich genutzte Grundstücke',
  telecom: 'Telekommunikation',
  travel: 'Übernachtungs- und Reisenebenkosten',
  training: 'Fortbildung',
  advice: 'Rechts- und Steuerberatung, Buchführung',
  leasing: 'Miete und Leasing beweglicher Wirtschaftsgüter ohne Kfz',
  repairs: 'Erhaltungsaufwendungen ohne Gebäude und Kfz',
  fees_insurance: 'Beiträge, Gebühren, Abgaben und Versicherungen ohne Gebäude und Kfz',
  it_costs: 'Laufende EDV-Kosten',
  work_supplies: 'Arbeitsmittel',
  waste: 'Abfallbeseitigung und Entsorgung',
  packaging_transport: 'Verpackung und Transport',
  advertising: 'Werbekosten',
  interest_assets: 'Schuldzinsen für Anlagevermögen',
  interest: 'Übrige Schuldzinsen',
  input_tax: 'Gezahlte Vorsteuer',
  vat_paid: 'An das Finanzamt gezahlte Umsatzsteuer',
  reserves_added: 'Rücklagen, stille Reserven und Ausgleichsposten',
  other_expenses: 'Übrige Betriebsausgaben',
  gifts: 'Geschenke, abziehbar',
  gifts_nondeductible: 'Geschenke, nicht abziehbar',
  entertainment: 'Bewirtung, abziehbar',
  entertainment_nondeductible: 'Bewirtung, nicht abziehbar',
  meals: 'Verpflegungsmehraufwendungen',
  home_office: 'Häusliches Arbeitszimmer, abziehbar',
  home_office_nondeductible: 'Häusliches Arbeitszimmer, nicht abziehbar',
  home_day_allowance: 'Tagespauschale für die häusliche Wohnung',
  other_limited: 'Sonstige beschränkt abziehbare Betriebsausgaben, abziehbar',
  other_nondeductible: 'Sonstige Betriebsausgaben, nicht abziehbar',
  trade_tax: 'Gewerbesteuer, nicht abziehbar',
  vehicle_leasing: 'Leasingkosten für Kfz',
  vehicle_tax_insurance: 'Steuern, Versicherungen und Maut für Kfz',
  vehicle_other: 'Sonstige tatsächliche Fahrtkosten',
  private_vehicle_trips: 'Fahrtkosten für Fahrzeuge im Privatvermögen',
  commute_total: 'Fahrten zwischen Wohnung und Betriebsstätte, abzuziehen',
  commute_deductible: 'Fahrten zwischen Wohnung und Betriebsstätte, abziehbar',
}

/**
 * Where an account goes in the monthly business analysis (#343): the groups
 * both charts give their profit and loss accounts. How the analysis adds them
 * up into its lines is for #343 to decide; the groups hold for any layout.
 */
export const bwaPositions = [
  'revenue',
  'inventory_change',
  'own_work',
  'materials',
  'external_services',
  'other_revenue',
  'personnel',
  'premises',
  'operating_taxes',
  'insurance',
  'vehicles',
  'advertising_travel',
  'delivery_costs',
  'depreciation',
  'repairs',
  'other_costs',
  'interest_expense',
  'interest_income',
  'neutral_expense',
  'neutral_income',
  'imputed_costs',
  'income_taxes',
] as const

export type BwaPosition = (typeof bwaPositions)[number]

export const bwaPositionLabels: Readonly<Record<BwaPosition, string>> = {
  revenue: 'Umsatzerlöse',
  inventory_change: 'Bestandsveränderungen',
  own_work: 'Aktivierte Eigenleistungen',
  materials: 'Material- und Wareneinkauf',
  external_services: 'Fremdleistungen',
  other_revenue: 'Sonstige betriebliche Erlöse',
  personnel: 'Personalkosten',
  premises: 'Raumkosten',
  operating_taxes: 'Betriebliche Steuern',
  insurance: 'Versicherungen und Beiträge',
  vehicles: 'Fahrzeugkosten',
  advertising_travel: 'Werbe- und Reisekosten',
  delivery_costs: 'Kosten der Warenabgabe',
  depreciation: 'Abschreibungen',
  repairs: 'Reparatur und Instandhaltung',
  other_costs: 'Sonstige Kosten',
  interest_expense: 'Zinsaufwand',
  interest_income: 'Zinserträge',
  neutral_expense: 'Neutraler Aufwand',
  neutral_income: 'Neutraler Ertrag',
  imputed_costs: 'Verrechnete kalkulatorische Kosten',
  income_taxes: 'Steuern vom Einkommen und Ertrag',
}

/**
 * The tax an account books by itself, what DATEV calls its automatic
 * function: a revenue account at 19 percent books the net amount to itself
 * and the tax to the account for it. Where an account has one, it also names
 * its place in the VAT return (`vatPositionOf`).
 *
 * `unplaced` is an automatic the chart gives without a rate OpenGewerk could
 * read (collective accounts for cash discounts) or one the VAT return of #342
 * has no place for yet (a tax warehouse, section 13a UStG). No own account
 * takes such a number (`ownAccountProblem`).
 */
export const automaticTaxes = [
  'output_standard',
  'output_reduced',
  'output_zero',
  'output_other_rate',
  'output_reverse_charge',
  'output_tax_free',
  'output_not_taxable',
  'output_small_business',
  'input_standard',
  'input_reduced',
  'input_other_rate',
  'input_acquisition',
  'input_reverse_charge',
  'unplaced',
] as const

export type AutomaticTax = (typeof automaticTaxes)[number]

/**
 * The group of the VAT return the amounts of an account go to, as the
 * screen shows it. A group can hold several fields of the form: tax-free
 * turnover holds supplies within the Union, exports and turnover without
 * deduction, an acquisition within the Union holds every rate. The fields of
 * a year come with the VAT return (#342). Where a group holds several, #342
 * brings what tells them apart: the automatics here name the group, not the
 * field.
 */
export const vatPositions = [
  'turnover_standard',
  'turnover_reduced',
  'turnover_zero',
  'turnover_other_rates',
  'reverse_charge_supplier',
  'tax_free',
  'not_taxable',
  'input_tax',
  'intra_community_acquisition',
  'reverse_charge_recipient',
] as const

export type VatPosition = (typeof vatPositions)[number]

export const vatPositionLabels: Readonly<Record<VatPosition, string>> = {
  turnover_standard: 'Umsätze zum allgemeinen Steuersatz',
  turnover_reduced: 'Umsätze zum ermäßigten Steuersatz',
  turnover_zero: 'Umsätze zum Nullsteuersatz, § 12 Abs. 3 UStG',
  turnover_other_rates: 'Umsätze zu anderen Steuersätzen',
  reverse_charge_supplier: 'Umsätze, für die der Leistungsempfänger die Steuer schuldet',
  tax_free: 'Steuerfreie Umsätze',
  not_taxable: 'Nicht steuerbare Umsätze',
  input_tax: 'Abziehbare Vorsteuer',
  intra_community_acquisition: 'Innergemeinschaftliche Erwerbe',
  reverse_charge_recipient: 'Bezogene Leistungen, für die der Betrieb die Steuer schuldet',
}

const vatPositionOfTax: Readonly<Record<AutomaticTax, VatPosition | null>> = {
  output_standard: 'turnover_standard',
  output_reduced: 'turnover_reduced',
  output_zero: 'turnover_zero',
  output_other_rate: 'turnover_other_rates',
  output_reverse_charge: 'reverse_charge_supplier',
  output_tax_free: 'tax_free',
  output_not_taxable: 'not_taxable',
  // The turnover a small business makes itself goes in no group of the VAT
  // return (section 19 (1) UStG). What it owes as a recipient under section
  // 13b books to another account, with its own automatic.
  output_small_business: null,
  input_standard: 'input_tax',
  input_reduced: 'input_tax',
  input_other_rate: 'input_tax',
  input_acquisition: 'intra_community_acquisition',
  input_reverse_charge: 'reverse_charge_recipient',
  unplaced: null,
}

export function vatPositionOf(tax: AutomaticTax | null): VatPosition | null {
  return tax === null ? null : vatPositionOfTax[tax]
}

/**
 * What OpenGewerk books an account for. Each purpose has one account in each
 * chart on any day; when DATEV moves a purpose to another account, the chart
 * holds both, each for its years.
 */
export const accountPurposes = [
  'cash',
  'bank',
  'transit',
  'receivables',
  'payables',
  'input_vat_reduced',
  'input_vat_standard',
  /** The tax of section 13b the business deducts from what it owes itself (#338). */
  'input_vat_reverse_charge',
  /** The tax on goods from another country of the EU, deducted from what the business owes (#1325). */
  'input_vat_acquisition_reduced',
  'input_vat_acquisition_standard',
  /** The tax the customs office asks for goods from outside the EU (#1473). */
  'input_vat_import',
  'output_vat_reduced',
  'output_vat_standard',
  /** The tax the business owes for a supply it got under section 13b (#338). */
  'output_vat_reverse_charge',
  /** The tax the business owes for goods from another country of the EU (#1325). */
  'output_vat_acquisition_reduced',
  'output_vat_acquisition_standard',
  'output_vat_not_due_reduced',
  'output_vat_not_due_standard',
  'vat_prepayments',
  'advance_payments_received',
  'private_withdrawals',
  'private_contributions',
  'external_services',
  /** Construction work of a subcontractor under section 13b (#338). */
  'construction_reverse_charge',
  /** A service from another country of the EU, such as software (#1325). */
  'services_eu',
  'goods_reduced',
  'goods_standard',
  'goods_acquisition_reduced',
  'goods_acquisition_standard',
  'bank_charges',
  /** Default interest, the flat sum of section 288 (5) BGB and dunning fees (#328). */
  'interest_income',
  'revenue_tax_free',
  'revenue_small_business',
  'revenue_zero',
  'revenue_reduced',
  'revenue_reverse_charge',
  'revenue_standard',
  'carryforward',
] as const

export type AccountPurpose = (typeof accountPurposes)[number]

export const accountPurposeLabels: Readonly<Record<AccountPurpose, string>> = {
  cash: 'Kasse',
  bank: 'Bank',
  transit: 'Geldtransit',
  receivables: 'Forderungen',
  payables: 'Verbindlichkeiten',
  input_vat_reduced: 'Vorsteuer 7 %',
  input_vat_standard: 'Vorsteuer 19 %',
  input_vat_reverse_charge: 'Vorsteuer nach § 13b UStG',
  input_vat_acquisition_reduced: 'Vorsteuer aus Einkauf in der EU 7 %',
  input_vat_acquisition_standard: 'Vorsteuer aus Einkauf in der EU 19 %',
  input_vat_import: 'Einfuhrumsatzsteuer',
  output_vat_reduced: 'Umsatzsteuer 7 %',
  output_vat_standard: 'Umsatzsteuer 19 %',
  output_vat_reverse_charge: 'Umsatzsteuer nach § 13b UStG',
  output_vat_acquisition_reduced: 'Umsatzsteuer aus Einkauf in der EU 7 %',
  output_vat_acquisition_standard: 'Umsatzsteuer aus Einkauf in der EU 19 %',
  output_vat_not_due_reduced: 'Umsatzsteuer 7 %, noch nicht fällig',
  output_vat_not_due_standard: 'Umsatzsteuer 19 %, noch nicht fällig',
  vat_prepayments: 'Umsatzsteuer-Vorauszahlungen',
  advance_payments_received: 'Erhaltene Anzahlungen',
  private_withdrawals: 'Privatentnahmen',
  private_contributions: 'Privateinlagen',
  external_services: 'Fremdleistungen',
  construction_reverse_charge: 'Bauleistungen nach § 13b UStG',
  services_eu: 'Leistungen aus der EU',
  goods_reduced: 'Wareneingang 7 %',
  goods_standard: 'Wareneingang 19 %',
  goods_acquisition_reduced: 'Einkauf in der EU 7 %',
  goods_acquisition_standard: 'Einkauf in der EU 19 %',
  bank_charges: 'Nebenkosten des Geldverkehrs',
  interest_income: 'Sonstige Zinsen und ähnliche Erträge',
  revenue_tax_free: 'Erlöse steuerfrei',
  revenue_small_business: 'Erlöse als Kleinunternehmer',
  revenue_zero: 'Erlöse 0 %',
  revenue_reduced: 'Erlöse 7 %',
  revenue_reverse_charge: 'Erlöse nach § 13b UStG',
  revenue_standard: 'Erlöse 19 %',
  carryforward: 'Saldenvorträge',
}

/** A range of numbers of one chart and what every account in it is. */
export interface AccountRange {
  readonly from: string
  readonly to: string
  readonly kind: AccountKind
  readonly euer: EuerPosition | null
  readonly bwa: BwaPosition | null
  /** Page and group of the chart the range is read from. */
  readonly source: string
}

/** An account OpenGewerk books, for the time it holds the purpose. */
export interface ChartAccount {
  readonly purpose: AccountPurpose
  readonly number: string
  /** As the chart names it, so that a firm of tax advisers recognises it. */
  readonly name: string
  readonly automatic: AutomaticTax | null
  readonly validFrom: IsoDate
  readonly validUntil: IsoDate | null
  readonly source: string
}

/**
 * A range of accounts that book their tax by themselves, as the chart marks
 * them ("AM 8400-09"). An own account in such a range books like the account
 * it belongs to, so it takes the same place in the VAT return.
 */
export interface AutomaticRange {
  readonly from: string
  readonly to: string
  readonly tax: AutomaticTax
  /**
   * The first day the automatic holds: the year of the edition it is read
   * from. What a number booked before that year is not in the data, so
   * before it the chart gives no answer for a number OpenGewerk ships no
   * account under, rather than the automatic of a later year.
   */
  readonly validFrom: IsoDate
  readonly source: string
}

/** One chart as it sits in the repository. */
export interface ChartData {
  readonly chart: Chart
  /** The edition of the DATEV chart the numbers and pages are read from. */
  readonly edition: string
  /** German, because whoever reads it is checking it against the chart. */
  readonly note: string
  readonly ranges: readonly AccountRange[]
  readonly automatic: readonly AutomaticRange[]
  /**
   * The ranges the edition marks KU (no tax) or V (input tax alone) over a
   * class: DATEV computes no output tax on them.
   */
  readonly withoutOutputTax: readonly {
    readonly from: string
    readonly to: string
    readonly source: string
  }[]
  /** The numbers the edition keeps free (R), which no own account takes. */
  readonly reserved: readonly {
    readonly from: string
    readonly to: string
    readonly source: string
  }[]
  readonly accounts: readonly ChartAccount[]
}

const shipped: Readonly<Record<Chart, ChartData>> = {
  skr03: skr03 as ChartData,
  skr04: skr04 as ChartData,
}

export function chartData(chart: Chart): ChartData {
  return shipped[chart]
}

export class ChartError extends Error {}

/**
 * The first day the data of a chart answers for. Before it, a question gets
 * no answer instead of a guess, the ranges and the automatic ones included.
 */
export function chartStart(chart: Chart): IsoDate {
  return shipped[chart].accounts.reduce<IsoDate>(
    (earliest, account) => (account.validFrom < earliest ? account.validFrom : earliest),
    shipped[chart].accounts[0]?.validFrom ?? ('9999-12-31' as IsoDate),
  )
}

function refuseBeforeStart(chart: Chart, day: IsoDate): void {
  if (day < chartStart(chart)) {
    throw new ChartError(
      `Der ${chartLabels[chart]} in OpenGewerk beginnt am ${chartStart(chart)}, für den ${day} gibt er keine Antwort.`,
    )
  }
}

/**
 * The account OpenGewerk ships under a number on a day, or undefined: before
 * or after the years it holds the number, and for a number it ships nothing
 * under. A booking goes on such an account or on an own account of the
 * business (#321).
 */
export function shippedAccountOn(
  chart: Chart,
  number: string,
  day: IsoDate,
): ChartAccount | undefined {
  return shipped[chart].accounts.find(
    (account) => account.number === number && within(day, account.validFrom, account.validUntil),
  )
}

/** Whether a day lies within a period that may be open at its end. */
function within(day: IsoDate, from: IsoDate, until: IsoDate | null): boolean {
  return from <= day && (until === null || day <= until)
}

/**
 * The account of a purpose on a day: the one DATEV keeps for it in the year
 * of the booking (#320). A booking stays on the account it was made on, also
 * after the purpose has moved; this answers where a new booking goes.
 */
export function accountFor(chart: Chart, purpose: AccountPurpose, day: IsoDate): ChartAccount {
  const found = shipped[chart].accounts.find(
    (account) => account.purpose === purpose && within(day, account.validFrom, account.validUntil),
  )

  if (found === undefined) {
    throw new ChartError(
      `${chartLabels[chart]} hat am ${day} kein Konto für ${accountPurposeLabels[purpose]}.`,
    )
  }

  return found
}

/** The range a number falls in. Every four digit number falls in exactly one. */
export function rangeOf(chart: Chart, number: string): AccountRange {
  const found = shipped[chart].ranges.find((range) => range.from <= number && number <= range.to)

  if (found === undefined || !accountNumberIsValid(number)) {
    throw new ChartError(`${number} ist keine Kontonummer im ${chartLabels[chart]}.`)
  }

  return found
}

export function accountNumberIsValid(number: string): boolean {
  return /^[0-9]{4}$/.test(number)
}

/**
 * The tax groups a document line can be in, by its rate and the treatment of
 * its document (`taxTreatments`). Each has its revenue account in both charts
 * (`revenuePurposes`) and, where DATEV asks for one, a tax key.
 *
 * `tax_free` is in the list although no document of OpenGewerk is tax free
 * yet: the revenue account is in the chart, and a tax free supply comes with
 * the customers abroad of #331.
 */
export const taxGroups = [
  'standard_rate',
  'reduced_rate',
  'zero_rate',
  'reverse_charge',
  'tax_free',
  'small_business',
] as const

export type TaxGroup = (typeof taxGroups)[number]

export const taxGroupLabels: Readonly<Record<TaxGroup, string>> = {
  standard_rate: 'Regelsatz',
  reduced_rate: 'Ermäßigter Satz',
  zero_rate: 'Nullsteuersatz, § 12 Abs. 3 UStG',
  reverse_charge: 'Steuerschuld des Leistungsempfängers, § 13b UStG',
  tax_free: 'Steuerfrei',
  small_business: 'Kleinunternehmer, § 19 UStG',
}

/** The group of a line: the treatment of its document first, then its rate. */
export function taxGroupOf(rate: VatRate, treatment: TaxTreatment): TaxGroup {
  if (treatment === 'small_business') {
    return 'small_business'
  }

  if (treatment === 'reverse_charge') {
    return 'reverse_charge'
  }

  return rate === 'standard' ? 'standard_rate' : rate === 'reduced' ? 'reduced_rate' : 'zero_rate'
}

export const revenuePurposes: Readonly<Record<TaxGroup, AccountPurpose>> = {
  standard_rate: 'revenue_standard',
  reduced_rate: 'revenue_reduced',
  zero_rate: 'revenue_zero',
  reverse_charge: 'revenue_reverse_charge',
  tax_free: 'revenue_tax_free',
  small_business: 'revenue_small_business',
}

/**
 * The tax key of a group in the convention of DATEV, the same in both charts,
 * for a booking to an account without an automatic (`taxKeyOf`). 3 and 2 are
 * the keys for output tax at 19 and 7 percent. The other groups have none:
 * they book to their revenue accounts, which carry the treatment as their
 * automatic function.
 */
export const taxKeys: Readonly<Record<TaxGroup, string | null>> = {
  standard_rate: '3',
  reduced_rate: '2',
  zero_rate: null,
  reverse_charge: null,
  tax_free: null,
  small_business: null,
}

/** Everything the reports need to know about one number of a chart. */
export interface AccountPlacement {
  readonly kind: AccountKind
  readonly euer: EuerPosition | null
  readonly bwa: BwaPosition | null
  readonly vat: VatPosition | null
}

/**
 * Where an account goes, the shipped and a business's own alike: kind and
 * the positions of the profit statement and the analysis from its range, the
 * place in the VAT return from its automatic function (`automaticOf`).
 */
export function placementOf(chart: Chart, number: string, day: IsoDate): AccountPlacement {
  const range = rangeOf(chart, number)

  return {
    kind: range.kind,
    euer: range.euer,
    bwa: range.bwa,
    vat: vatPositionOf(automaticOf(chart, number, day)),
  }
}

/**
 * The tax an account books by itself on a day: its own, where OpenGewerk
 * ships it, or that of the automatic range it lies in, for an own account
 * among the accounts DATEV gives one function together.
 *
 * A number OpenGewerk ships an account under only for some years gets no
 * answer outside them, its place in the reports included: 8192 took the
 * small business only from 2025 on, and what it booked before is not in the
 * data. As before the data begins, that is a refusal rather than a guess.
 */
export function automaticOf(chart: Chart, number: string, day: IsoDate): AutomaticTax | null {
  refuseBeforeStart(chart, day)

  if (!accountNumberIsValid(number)) {
    throw new ChartError(`${number} ist keine Kontonummer im ${chartLabels[chart]}.`)
  }

  const accounts = shipped[chart].accounts.filter((candidate) => candidate.number === number)
  const account = accounts.find((candidate) =>
    within(day, candidate.validFrom, candidate.validUntil),
  )

  if (account !== undefined) {
    return account.automatic
  }

  if (accounts.length > 0) {
    throw new ChartError(
      `Das Konto ${number} führt der ${chartLabels[chart]} in OpenGewerk nicht am ${day}, für diesen Tag gibt er keine Antwort.`,
    )
  }

  const range = automaticRangeOf(chart, number)
  // A number in no range has no automatic, but only in the years the data
  // knows: before its edition it may have had one (8196 until 2025).
  const from = range?.validFrom ?? automaticStart(chart)

  if (day < from) {
    throw new ChartError(
      `Wie das Konto ${number} im ${chartLabels[chart]} seine Steuer rechnet, weiß OpenGewerk erst ab dem ${from}, für den ${day} gibt der Kontenrahmen keine Antwort.`,
    )
  }

  return range?.tax ?? null
}

/** The first day the automatic of the data holds for every number: the year of its edition. */
function automaticStart(chart: Chart): IsoDate {
  return shipped[chart].automatic.reduce<IsoDate>(
    (earliest, range) => (range.validFrom < earliest ? range.validFrom : earliest),
    shipped[chart].automatic[0]?.validFrom ?? chartStart(chart),
  )
}

/**
 * The tax key a booking to an account carries for a group, or null. An
 * account with an automatic takes none: it books the tax by itself, and
 * DATEV refuses a second statement of it on the booking. So a key is only
 * for an account without one, such as 8200 "Erlöse" kept as an own account.
 * The keys are those of output tax, so only a revenue account takes one,
 * and none that the chart marks KU or V, where DATEV computes no output tax
 * (8614 "Verrechnete sonstige Sachbezüge ohne Umsatzsteuer", the carryforwards
 * in class 9, 4932 "Erträge aus der Herabsetzung von Verbindlichkeiten").
 */
export function taxKeyOf(
  chart: Chart,
  number: string,
  group: TaxGroup,
  day: IsoDate,
): string | null {
  if (
    automaticOf(chart, number, day) !== null ||
    rangeOf(chart, number).kind !== 'revenue' ||
    shipped[chart].withoutOutputTax.some((range) => range.from <= number && number <= range.to)
  ) {
    return null
  }

  return taxKeys[group]
}

/** The automatic range a number lies in, from the edition the data is read from. */
function automaticRangeOf(chart: Chart, number: string): AutomaticRange | undefined {
  return shipped[chart].automatic.find((range) => range.from <= number && number <= range.to)
}

/** Every number a chart ships an account under, in any year. */
export function shippedNumbers(chart: Chart): ReadonlySet<string> {
  return new Set(shipped[chart].accounts.map((account) => account.number))
}

export type OwnAccountId = Id<'own-account'>

/** The longest name of an own account, so that a list of accounts stays readable. */
export const ownAccountNameLength = 60

/**
 * Why a business cannot keep an account under this number and name, or null.
 * German, because the office reads it.
 */
export function ownAccountProblem(chart: Chart, number: string, name: string): string | null {
  if (!accountNumberIsValid(number)) {
    return 'Eine Kontonummer hat vier Ziffern.'
  }

  // DATEV reads 0000 as no account at all and refuses a booking on it.
  if (number === '0000') {
    return 'Die Nummer 0000 liest DATEV als fehlendes Konto.'
  }

  if (shippedNumbers(chart).has(number)) {
    return `Unter ${number} führt der ${chartLabels[chart]} schon ein Konto, das OpenGewerk bebucht.`
  }

  if (automaticRangeOf(chart, number)?.tax === 'unplaced') {
    return `Das Konto ${number} rechnet im ${chartLabels[chart]} seine Steuer selbst, und diese Automatik kann OpenGewerk noch nicht in die Voranmeldung einordnen.`
  }

  // DATEV keeps these free (R) until it gives them a function; an own account
  // there could meet one of DATEV's later.
  if (shipped[chart].reserved.some((range) => range.from <= number && number <= range.to)) {
    return `Die Nummer ${number} hält DATEV im ${chartLabels[chart]} frei, bis sie eine Funktion bekommt.`
  }

  const trimmed = name.trim()

  if (trimmed === '') {
    return 'Ein Konto braucht eine Bezeichnung.'
  }

  // A control character has no place in a name a list shows, and the
  // database cannot keep a NUL in text at all.
  if (/\p{Cc}/u.test(trimmed)) {
    return 'Eine Bezeichnung enthält keine Steuerzeichen.'
  }

  // Counted in characters, as the database counts them, not in the units of
  // UTF-16 that `length` counts.
  if ([...trimmed].length > ownAccountNameLength) {
    return `Eine Bezeichnung hat höchstens ${String(ownAccountNameLength)} Zeichen.`
  }

  return null
}
