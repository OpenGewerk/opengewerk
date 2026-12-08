import {
  customerKinds,
  largestCashDiscountHundredths,
  longestPaymentTermDays,
  prospectSources,
  reminderGrounds,
} from '@opengewerk/domain'
import { primaryId, syncColumns, tenantIsolation, timestamps } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import { boolean, check, date, integer, pgEnum, pgTable, text, unique } from 'drizzle-orm/pg-core'

export const customerKind = pgEnum('customer_kind', customerKinds)

export const reminderGround = pgEnum('reminder_ground', reminderGrounds)

/** Where a lead came from (#312), and the customer it became keeps it. */
export const prospectSource = pgEnum('prospect_source', prospectSources)

/**
 * The customer. Tax attributes sit here because they decide how a document has
 * to be written; the rules that read them live in the rule engine, not in the
 * schema.
 */
export const customers = pgTable(
  'customers',
  {
    id: primaryId<'customer'>(),
    ...tenantColumn,
    kind: customerKind('kind').notNull(),
    name: text('name').notNull(),
    email: text('email'),
    phone: text('phone'),

    street: text('street'),
    houseNumber: text('house_number'),
    postalCode: text('postal_code'),
    city: text('city'),
    country: text('country').notNull().default('DE'),

    vatId: text('vat_id'),
    // The Käuferreferenz, for a public authority its Leitweg-ID. Only an
    // XRechnung asks for it, and it cannot go out without it.
    buyerReference: text('buyer_reference'),
    isBusiness: boolean('is_business').notNull().default(false),
    isConstructionServiceRecipient: boolean('is_construction_service_recipient')
      .notNull()
      .default(false),
    taxExemptionCertificateNumber: text('tax_exemption_certificate_number'),
    taxExemptionValidUntil: date('tax_exemption_valid_until'),

    // The payment terms of this customer (#329), between the business's and
    // a document's own: the term in days and a cash discount in hundredths
    // of a percent and days. Null where the customer has none of its own.
    paymentTermDays: integer('payment_term_days'),
    cashDiscountHundredths: integer('cash_discount_hundredths'),
    cashDiscountDays: integer('cash_discount_days'),

    // What reminders of a due inspection or maintenance rest on without a
    // contract (#316), and since when; null for only a contract's.
    reminderGround: reminderGround('reminder_ground'),
    reminderGroundOn: date('reminder_ground_on'),
    // The address for which the office confirmed the notice on the objection
    // given when it was collected, on the day above (#1026): a customer of
    // § 7 (3) UWG counts as one only while this is the address it has
    // (`objectionNoticeConfirmedFor`), so that a new address, written by any
    // client and on any device, needs the notice confirmed again. Null for
    // every customer stored as one before the question was asked. No check
    // ties it to that ground or that address: the version before sets both
    // without knowing the column, and it counts only with both.
    objectionNoticeAddress: text('objection_notice_address'),

    // How the customer found the business (#312), from its lead or chosen in
    // the office; null where nobody said.
    source: prospectSource('source'),

    notes: text('notes'),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('customers_tenant_id_key').on(table.tenantId, table.id),
    // A code of ISO 3166-1 (#144), what `countryProblem` asks before anything
    // reaches this table, held here for every other way in.
    check('customers_country_code', sql`${table.country} ~ '^[A-Z]{2}$'`),
    // A ground has the day it was given, and none has none (`reminderGroundProblem`).
    // What `paymentTermProblem` and `cashDiscountProblem` allow, held here for
    // every other way in.
    check(
      'customers_payment_term_days',
      sql`${table.paymentTermDays} is null
        or ${table.paymentTermDays} between 0 and ${sql.raw(String(longestPaymentTermDays))}`,
    ),
    check(
      'customers_cash_discount',
      // Both or neither: one of the two alone would make the rest null, and a
      // check that comes out null lets the row in.
      sql`(${table.cashDiscountHundredths} is null) = (${table.cashDiscountDays} is null)
        and (${table.cashDiscountHundredths} is null
          or (${table.cashDiscountHundredths} between 1 and ${sql.raw(String(largestCashDiscountHundredths))}
            and ${table.cashDiscountDays} between 1 and ${sql.raw(String(longestPaymentTermDays))}))`,
    ),
    check(
      'customers_reminder_ground_on',
      sql`(${table.reminderGround} is null) = (${table.reminderGroundOn} is null)`,
    ),
  ],
)
