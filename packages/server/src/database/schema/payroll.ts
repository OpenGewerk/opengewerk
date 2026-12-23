import {
  type PayrollKind,
  payrollKinds,
  payrollPrograms,
  type PayrollSettings,
  type WageTypes,
} from '@opengewerk/domain'
import {
  primaryId,
  reference,
  syncColumns,
  tenantIsolation,
  timestamps,
} from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { people } from './people.js'

const known = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '))

/** A month is kept by its first day, so that the database can compare and count them. */
const firstOfMonth = (column: unknown) => sql`extract(day from ${column}) = 1`

/**
 * Which payroll program a month goes to (#348, Feature-Gliederung 4.4), the
 * numbers its tax firm goes by, and which number each kind of pay has there.
 * One row for a business.
 */
export const payrollSettings = pgTable(
  'payroll_settings',
  {
    id: primaryId<'payroll-setting'>(),
    ...tenantColumn,
    program: text('program').notNull(),
    adviserNumber: integer('adviser_number'),
    clientNumber: integer('client_number'),
    wageTypes: jsonb('wage_types').$type<WageTypes>().notNull(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('payroll_settings_tenant_id_key').on(table.tenantId, table.id),
    uniqueIndex('payroll_settings_one_a_business').on(table.tenantId),
    check('payroll_settings_program_known', sql`${table.program} in (${known(payrollPrograms)})`),
    check(
      'payroll_settings_numbers',
      sql`coalesce(${table.adviserNumber} between 1000 and 9999999, true) and coalesce(${table.clientNumber} between 1 and 99999, true)`,
    ),
  ],
)

/**
 * Somebody as the payroll program knows them (#348): the number there, and
 * whether a salary is paid instead of the hours. Apart from the file, which
 * belongs to the foundation and knows nothing of a payroll. Gone with the file.
 */
export const payrollPeople = pgTable(
  'payroll_people',
  {
    id: primaryId<'payroll-person'>(),
    ...tenantColumn,
    personId: reference<'person'>('person_id').notNull(),
    personnelNumber: integer('personnel_number'),
    salaried: boolean('salaried').notNull().default(false),
    /** Whether the business is the first place of work (section 9 (4) EStG): then the time there is none away. */
    businessIsFirstWorkplace: boolean('business_is_first_workplace').notNull().default(true),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('payroll_people_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.personId],
      foreignColumns: [people.tenantId, people.id],
      name: 'payroll_people_is_somebody_here',
    }),
    uniqueIndex('payroll_people_once').on(table.tenantId, table.personId),
    uniqueIndex('payroll_people_number_once').on(table.tenantId, table.personnelNumber),
    check('payroll_people_number', sql`${table.personnelNumber} between 1 and 99999`),
  ],
)

/**
 * Overtime of a month that is paid out (#348): it leaves the account of time
 * at the end of that month, and what is not paid out stays there. Taken back
 * it stays with nothing: gone, its next writing would count from the start,
 * and a request from before could pass for one made on it.
 */
export const overtimePayouts = pgTable(
  'overtime_payouts',
  {
    id: primaryId<'overtime-payout'>(),
    ...tenantColumn,
    personId: reference<'person'>('person_id').notNull(),
    month: date('month').notNull(),
    minutes: integer('minutes').notNull(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('overtime_payouts_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.personId],
      foreignColumns: [people.tenantId, people.id],
      name: 'overtime_payouts_to_somebody_here',
    }),
    uniqueIndex('overtime_payouts_once').on(table.tenantId, table.personId, table.month),
    check('overtime_payouts_month', firstOfMonth(table.month)),
    check('overtime_payouts_minutes', sql`${table.minutes} >= 0`),
  ],
)

/**
 * A month that went out to the payroll (#348). Its lines stay as they were
 * delivered, and what changes afterwards is told with a later month.
 */
export const payrollExports = pgTable(
  'payroll_exports',
  {
    id: primaryId<'payroll-export'>(),
    ...tenantColumn,
    month: date('month').notNull(),
    /** What the files were written with, so that they come out the same once it is set otherwise. */
    settings: jsonb('settings').$type<PayrollSettings>().notNull(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('payroll_exports_tenant_id_key').on(table.tenantId, table.id),
    uniqueIndex('payroll_exports_once').on(table.tenantId, table.month),
    check('payroll_exports_month', firstOfMonth(table.month)),
  ],
)

/**
 * One line of a month that went out, for a person: of the month itself, or
 * the difference told later for a month before (`for_month`). A day off has
 * its day. Written once with its export and never changed.
 *
 * The kind `person` is no line of pay: everybody who was here in the month has
 * one, with how they were paid, so that a change to it later is none to this
 * month, also for somebody who had nothing to tell in it. Whoever is in the
 * month only since it went out, by a file made later or a day of joining put
 * right, gets it with the next handover.
 */
export const payrollLines = pgTable(
  'payroll_lines',
  {
    id: primaryId<'payroll-line'>(),
    ...tenantColumn,
    exportId: reference<'payroll-export'>('export_id').notNull(),
    personId: reference<'person'>('person_id').notNull(),
    forMonth: date('for_month').notNull(),
    kind: text('kind').$type<PayrollKind | 'person'>().notNull(),
    onDay: date('on_day'),
    basisPoints: integer('basis_points'),
    /** What of it stays free of tax, beside what it pays. */
    taxFreeBasisPoints: integer('tax_free_basis_points'),
    minutes: integer('minutes').notNull().default(0),
    halfDays: integer('half_days').notNull().default(0),
    amountCents: integer('amount_cents').notNull().default(0),
    /** One for a line that came, below nothing for one that is gone, and nothing for one that changed. */
    count: integer('count').notNull(),
    /** How the person was paid when it went out, so that a change to it is none to this month. */
    salaried: boolean('salaried').notNull(),
    /** Whether the business was the first place of work then, kept as the salary is. */
    businessIsFirstWorkplace: boolean('business_is_first_workplace').notNull().default(true),
    /** The number the person had in the program then, for the same reason. */
    personnelNumber: integer('personnel_number'),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('payroll_lines_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.exportId],
      foreignColumns: [payrollExports.tenantId, payrollExports.id],
      name: 'payroll_lines_of_an_export_here',
    }),
    foreignKey({
      columns: [table.tenantId, table.personId],
      foreignColumns: [people.tenantId, people.id],
      name: 'payroll_lines_of_somebody_here',
    }),
    index('payroll_lines_by_export').on(table.tenantId, table.exportId),
    index('payroll_lines_by_person').on(table.tenantId, table.personId, table.forMonth),
    check('payroll_lines_month', firstOfMonth(table.forMonth)),
    check(
      'payroll_lines_kind_known',
      sql`${table.kind} in (${known(['person', ...payrollKinds])})`,
    ),
  ],
)
