import type { Address } from './address.js'
import type { IsoDate, Synced } from '@opengewerk/platform-domain'
import type { CustomerId } from './identifier.js'
import type { ReminderGround } from './customer-reminder.js'
import type { ProspectSource } from './prospect.js'

/**
 * The four kinds the concept distinguishes. They differ in how a job reaches
 * them: a property management company orders for buildings it does not own,
 * and a general contractor passes the work on.
 */
export const customerKinds = [
  'private',
  'business',
  'property_management',
  'general_contractor',
] as const

export type CustomerKind = (typeof customerKinds)[number]

export interface Customer extends Synced, Address {
  readonly id: CustomerId
  readonly kind: CustomerKind
  /** Company name, or the family name of a private customer. */
  readonly name: string
  readonly email: string | null
  readonly phone: string | null

  // Tax attributes. They decide how a document has to be written, which is why
  // they sit on the customer and not in some settings screen. The rules that
  // read them live in the rule engine, never here.

  /** VAT identification number, `DE123456789`. */
  readonly vatId: string | null
  /**
   * The reference the customer wants to find an invoice by: for a public
   * authority its Leitweg-ID, for a business whatever it asked for. An
   * XRechnung cannot go out without one, see `eInvoiceGaps`.
   */
  readonly buyerReference: string | null
  /**
   * The customer is a business for VAT purposes. Drives the electronic
   * invoicing obligation, which is not the same question as `kind`: a sole
   * trader can be a private customer for one job and a business for the next.
   */
  readonly isBusiness: boolean
  /** Receives construction work under section 13b UStG, so VAT reverses. */
  readonly isConstructionServiceRecipient: boolean
  /** Exemption certificate under section 48b EStG, with its expiry date. */
  readonly taxExemptionCertificateNumber: string | null
  readonly taxExemptionValidUntil: IsoDate | null

  /**
   * The customer's own payment terms (#329), between the business's setting
   * and a document's own: the term in days, and a cash discount in
   * hundredths of a percent and days. Null where it has none of its own.
   */
  readonly paymentTermDays: number | null
  readonly cashDiscountHundredths: number | null
  readonly cashDiscountDays: number | null

  /**
   * What reminders of a due inspection or maintenance rest on when no
   * contract brings them (#316): a consent, a customer of the business under
   * § 7 Abs. 3 UWG, or that they stopped them; null for only a contract's.
   * With the day it was given.
   */
  readonly reminderGround: ReminderGround | null
  readonly reminderGroundOn: IsoDate | null
  /**
   * The address for which the office confirmed the notice on the objection
   * given when it was collected (#1026), which a customer of § 7 Abs. 3 UWG
   * needs before a reminder goes out: confirmed only while it is the address
   * the customer has (`objectionNoticeConfirmedFor`); null for every other
   * ground.
   */
  readonly objectionNoticeAddress: string | null

  /**
   * How the customer found the business (#312): the source of the lead it
   * came from, or what the office chose; null where nobody said.
   */
  readonly source: ProspectSource | null

  readonly notes: string | null
}
