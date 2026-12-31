import { wageParameterProblem } from '../model/wage-month.js'
import type { Id, IsoDate, TenantId } from '@opengewerk/platform-domain'
import type { RuleUnit } from '@opengewerk/platform-domain'

import { markupProblem } from '../model/markup.js'
import { emergencyParameterProblem } from '../model/on-call.js'
import { paymentTermProblem } from '../model/payment-term.js'
import { isVatReturnRhythm } from '../vat-return/period.js'

export type TenantParameterId = Id<'tenant-parameter'>

/**
 * What a business sets for itself, as opposed to what the law sets for
 * everybody.
 *
 * The two are kept strictly apart, and the keys are the seam: a tenant
 * parameter can never carry the name of a rule, so there is no way for a
 * business to quietly move a legal threshold by writing a row. That is what
 * section 1.7 means by "a tenant cannot override rules, only set parameters".
 *
 * They carry a period of validity for the same reason the rules do. A business
 * stops being a small business at the turn of a year, and an invoice from
 * before that turn has to keep being read the way it was written.
 */
export const tenantParameterKeys = [
  /**
   * Whether the business claims the small business rule. Being inside the
   * limits is a fact the figures decide; claiming it is a decision, and only
   * the two together mean no VAT is shown.
   */
  'small_business.claimed',
  /** The payment term the business puts on its invoices, in days. */
  'invoice.payment_term_days',
  /**
   * Whether an invoice and a reminder carry the QR code that fills in the
   * transfer (#1468). On unless the business switches it off: it needs
   * nothing but the account of the letterhead. Read on the document's date.
   */
  'invoice.transfer_code',
  /**
   * Whether the business claims the transition of section 27 (38) sentence 1
   * number 2 UStG: its total turnover of the year before was not above the
   * limit in the rule package, so for a supply of 2027 it may still send an
   * invoice to another business as a PDF. A claim and not a figure, like the
   * small business rule above. The turnover is not something this software
   * knows before the bookkeeping of phase 3, and a statement somebody makes is
   * what the law asks for anyway. Not claimed means required, which is the
   * reading that is never wrong.
   */
  'e_invoice.transition_claimed',
  /**
   * Whether the tax office permitted the business to calculate its VAT on the
   * amounts it received rather than on the amounts it agreed, section 20 UStG.
   * Granted on application, and for a trade business mostly because the total
   * turnover of the year before was not above the limit in the rule package
   * `cash-accounting`. A statement about a decision of the tax office, which
   * this software cannot know; not permitted means the tax is calculated on
   * the agreed amounts, the rule of section 16 (1) sentence 1 UStG.
   *
   * An invoice is not told until 2028, when section 14 (4) sentence 1 number
   * 6a UStG asks it to say so. The bookkeeping of phase 3 reads it for the day
   * the tax arises, which is the difference the setting is really about.
   */
  'cash_accounting.permitted',
  /**
   * For how many months the business returns its VAT in advance (#342): one,
   * three, or none where the tax office released it (section 18 (2) UStG). The
   * tax office says which.
   */
  'vat_return.months',
  /** Whether it has a month longer for that (section 46 UStDV). */
  'vat_return.extension',
  /**
   * What it paid for the extension at the beginning of the year, returning
   * every month (section 47 UStDV): set off in the last return of that year.
   */
  'vat_return.special_prepayment_cents',
  /**
   * Whether a report the customer signs on site goes to that customer by mail
   * right away, with its PDF. A decision of the business and nothing the law
   * asks for: some want the customer to have the paper at once, others send
   * it with the invoice. Read on the day of the signature, so that switching
   * it on sends nothing that was signed before.
   */
  'report.mail_on_signature',
  /**
   * The markup on material for the whole business, in basis points (#463):
   * what comes on an article's purchase price to make its selling price,
   * unless its supplier or the article has its own. Not set means no selling
   * price comes from a purchase price at all.
   */
  'material.markup_basis_points',
  /**
   * Whether the markup on material also comes on the metal surcharge of a
   * cable (#462), unless its supplier or the article says otherwise. Off by
   * default (decided on 28.09.2026): the surcharge goes into the price as the
   * wholesaler charges it.
   */
  'material.markup_on_metal',
  /**
   * Whether a delivery note its recipient signs on site goes to the customer
   * by mail right away, with its PDF (#299), like `report.mail_on_signature`
   * for a report and switched apart from it: a business may want the one
   * paper sent and not the other. Read on the day of the signature.
   */
  'delivery_note.mail_on_signature',
  /**
   * What an emergency call costs the customer extra (#293, decided on
   * 27.09.2026: a surcharge on the invoice to the customer), for each kind of
   * call a flat amount in cents or a percentage of the working time in basis
   * points; the screen keeps one of the two at zero. Read on the day of the
   * call (`emergencySurchargeLine`). Not set means no surcharge.
   */
  'emergency.night_flat_cents',
  'emergency.night_basis_points',
  'emergency.weekend_flat_cents',
  'emergency.weekend_basis_points',
  'emergency.holiday_flat_cents',
  'emergency.holiday_basis_points',
  /**
   * Whether a customer gets a mail when an appointment of their job is
   * arranged, moved or cancelled, with a calendar file (#315, decided on
   * 27.09.2026), and whether a customer whose service call the office took
   * gets a mail with its number, and a consumer the instructions with it.
   * Each switched on its own; read on the day of the appointment's change or
   * of the call, so that switching it on sends nothing about what was before.
   */
  'appointment.mail_to_customer',
  'service_call.mail_on_receipt',
  /**
   * Whether a customer is reminded of an inspection or maintenance that comes
   * within its lead (#316): by mail, or a call where they have no address.
   * Read on the day the lead comes, like the confirmations.
   */
  'customer_reminder.mail',
  /**
   * When the night begins and ends for the surcharge (#293), as the minute of
   * the day in German time; not set means 20:00 and 06:00
   * (`defaultNight`).
   */
  'emergency.night_from_minute',
  'emergency.night_until_minute',
  /**
   * What the business pays on top of the wage (#347): the supplements for
   * nights, Sundays, holidays and emergency calls, when its night is, whether
   * several add up, and what it pays for a day away. Agreed with its people or
   * by a collective agreement, and for the payroll alone.
   */
  'wage.night_basis_points',
  'wage.night_late_basis_points',
  'wage.sunday_basis_points',
  'wage.holiday_basis_points',
  'wage.high_holiday_basis_points',
  'wage.emergency_basis_points',
  'wage.night_from_minute',
  'wage.night_until_minute',
  'wage.only_highest',
  'wage.eves',
  'wage.away_day_cents',
  'wage.away_night_cents',
] as const

export type TenantParameterKey = (typeof tenantParameterKeys)[number]

/**
 * What each setting is called in a sentence, after "für": "Für die
 * Kleinunternehmerregelung gilt bereits ein Wert ab ...". A refusal a person
 * reads names the setting as the screen does, never by its key (#221).
 */
export const tenantParameterNames: Readonly<Record<TenantParameterKey, string>> = {
  'small_business.claimed': 'die Kleinunternehmerregelung',
  'invoice.payment_term_days': 'das Zahlungsziel',
  'invoice.transfer_code': 'den QR-Code zum Überweisen',
  'e_invoice.transition_claimed': 'den Übergang zur E-Rechnung',
  'cash_accounting.permitted': 'die Ist-Versteuerung',
  'vat_return.months': 'den Voranmeldungszeitraum',
  'vat_return.extension': 'die Dauerfristverlängerung',
  'vat_return.special_prepayment_cents': 'die Sondervorauszahlung',
  'report.mail_on_signature': 'den Regiebericht nach der Unterschrift',
  'material.markup_basis_points': 'den Aufschlag auf Material',
  'material.markup_on_metal': 'den Aufschlag auf den Metallzuschlag',
  'delivery_note.mail_on_signature': 'den Lieferschein nach der Unterschrift',
  'emergency.night_flat_cents': 'den Notdienstzuschlag in der Nacht',
  'emergency.night_basis_points': 'den Notdienstzuschlag in der Nacht',
  'emergency.weekend_flat_cents': 'den Notdienstzuschlag am Wochenende',
  'emergency.weekend_basis_points': 'den Notdienstzuschlag am Wochenende',
  'emergency.holiday_flat_cents': 'den Notdienstzuschlag an Feiertagen',
  'appointment.mail_to_customer': 'die Bestätigung zum Termin',
  'service_call.mail_on_receipt': 'die Bestätigung zum Auftragseingang',
  'customer_reminder.mail': 'die Erinnerung an Prüfungen und Wartungen',
  'emergency.holiday_basis_points': 'den Notdienstzuschlag an Feiertagen',
  'emergency.night_from_minute': 'den Beginn der Nacht',
  'emergency.night_until_minute': 'das Ende der Nacht',
  'wage.night_basis_points': 'den Nachtzuschlag',
  'wage.night_late_basis_points': 'den Nachtzuschlag von 0 bis 4 Uhr',
  'wage.sunday_basis_points': 'den Sonntagszuschlag',
  'wage.holiday_basis_points': 'den Feiertagszuschlag',
  'wage.high_holiday_basis_points': 'den Zuschlag an Weihnachten und am 1. Mai',
  'wage.emergency_basis_points': 'den Zuschlag für einen Notdiensteinsatz',
  'wage.night_from_minute': 'den Beginn der Nacht bei den Zuschlägen',
  'wage.night_until_minute': 'das Ende der Nacht bei den Zuschlägen',
  'wage.only_highest': 'mehrere Zuschläge zugleich',
  'wage.eves': 'die Nachmittage am 24. und am 31. Dezember',
  'wage.away_day_cents': 'die Auslöse ohne Übernachtung',
  'wage.away_night_cents': 'die Auslöse mit Übernachtung',
}

export const tenantParameterUnits: Readonly<Record<TenantParameterKey, RuleUnit>> = {
  'small_business.claimed': 'flag',
  'invoice.payment_term_days': 'days',
  'invoice.transfer_code': 'flag',
  'e_invoice.transition_claimed': 'flag',
  'cash_accounting.permitted': 'flag',
  'vat_return.months': 'months',
  'vat_return.extension': 'flag',
  'vat_return.special_prepayment_cents': 'cents',
  'report.mail_on_signature': 'flag',
  'material.markup_basis_points': 'basis_points',
  'material.markup_on_metal': 'flag',
  'delivery_note.mail_on_signature': 'flag',
  'emergency.night_flat_cents': 'cents',
  'emergency.night_basis_points': 'basis_points',
  'emergency.weekend_flat_cents': 'cents',
  'emergency.weekend_basis_points': 'basis_points',
  'emergency.holiday_flat_cents': 'cents',
  'appointment.mail_to_customer': 'flag',
  'service_call.mail_on_receipt': 'flag',
  'customer_reminder.mail': 'flag',
  'emergency.holiday_basis_points': 'basis_points',
  'emergency.night_from_minute': 'minutes',
  'emergency.night_until_minute': 'minutes',
  'wage.night_basis_points': 'basis_points',
  'wage.night_late_basis_points': 'basis_points',
  'wage.sunday_basis_points': 'basis_points',
  'wage.holiday_basis_points': 'basis_points',
  'wage.high_holiday_basis_points': 'basis_points',
  'wage.emergency_basis_points': 'basis_points',
  'wage.night_from_minute': 'minutes',
  'wage.night_until_minute': 'minutes',
  'wage.only_highest': 'flag',
  'wage.eves': 'flag',
  'wage.away_day_cents': 'cents',
  'wage.away_night_cents': 'cents',
}

/**
 * What is wrong with a value for a setting, as a sentence for the screen, or
 * null when nothing is.
 *
 * Asked where a setting is stored (`tenantParameterStore`, ADR 0010), so that
 * no way in writes a value the others would refuse. The payment term has the
 * range a document may state, with the sentence the forms show, and the
 * markup on material the range of `markupProblem`. Everything else a
 * business sets is a yes or a no, and a flag is a zero or a one: the
 * code that reads one asks whether it is 1, so any other number would stand
 * in the history as a yes that never applied.
 */
export function tenantParameterProblem(key: TenantParameterKey, value: number): string | null {
  if (key === 'invoice.payment_term_days') {
    return paymentTermProblem(value)
  }

  if (key === 'material.markup_basis_points') {
    return markupProblem(value)
  }

  if (key.startsWith('wage.') && tenantParameterUnits[key] !== 'flag') {
    return wageParameterProblem(key, value)
  }

  if (key.startsWith('emergency.')) {
    return emergencyParameterProblem(tenantParameterUnits[key], value)
  }

  if (key === 'vat_return.months' && !isVatReturnRhythm(value)) {
    return 'Eine Voranmeldung gibt es für einen Monat, für ein Quartal oder gar nicht: Der Wert ist 1, 3 oder 0.'
  }

  if (key === 'vat_return.special_prepayment_cents' && (value < 0 || value > 10_000_000_000)) {
    return 'Die Sondervorauszahlung ist ein Betrag ab null.'
  }

  if (tenantParameterUnits[key] === 'flag' && value !== 0 && value !== 1) {
    return 'Diese Einstellung ist an oder aus: der Wert ist 1 oder 0.'
  }

  return null
}

/**
 * One setting, for the time it applied.
 *
 * Whole numbers here as well, and a flag is a zero or a one. A column that
 * takes any shape of value is a column nobody can add up, compare or check,
 * and these end up in a tax calculation.
 */
export interface TenantParameter {
  readonly id: TenantParameterId
  readonly tenantId: TenantId
  readonly key: TenantParameterKey
  readonly validFrom: IsoDate
  readonly validUntil: IsoDate | null
  readonly unit: RuleUnit
  readonly value: number
  readonly note: string | null
  readonly createdAt: Date
  readonly updatedAt: Date
}
