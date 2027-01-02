import type { IsoDate } from '@opengewerk/domain'
import {
  primaryId,
  reference,
  syncColumns,
  tenantIsolation,
  timestamps,
} from '@opengewerk/platform-server'
import { files, tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { cashEntries } from './cash-book.js'
import { journalEntries } from './journal.js'
import { incomingPayments } from './incoming-invoices.js'
import { paymentAllocations, payments } from './payments.js'

/**
 * An account of the business at a bank (#333, Feature-Gliederung 4.8), known
 * by its IBAN from the first statement that was read. In the journal all of
 * them are the one account "Bank" of the chart.
 */
export const bankAccounts = pgTable(
  'bank_accounts',
  {
    id: primaryId<'bank-account'>(),
    ...tenantColumn,
    name: text('name').notNull(),
    iban: text('iban').notNull(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('bank_accounts_tenant_id_key').on(table.tenantId, table.id),
    uniqueIndex('bank_accounts_iban_once').on(table.tenantId, table.iban),
    check('bank_accounts_named', sql`char_length(${table.name}) between 1 and 100`),
  ],
)

/** A file with statements as the bank made it, kept unchanged, each file once. */
export const bankStatements = pgTable(
  'bank_statements',
  {
    id: primaryId<'bank-statement'>(),
    ...tenantColumn,
    fileSha256: text('file_sha256').notNull(),
    fileName: text('file_name').notNull(),
    /** The day the bank made it, which the years it is kept count from (#1331); without one the day it is read. */
    madeOn: date('made_on')
      .default(sql`(now() at time zone 'Europe/Berlin')::date`)
      .notNull(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('bank_statements_tenant_id_key').on(table.tenantId, table.id),
    unique('bank_statements_one_file').on(table.tenantId, table.fileSha256),
    foreignKey({
      columns: [table.tenantId, table.fileSha256],
      foreignColumns: [files.tenantId, files.sha256],
      name: 'bank_statements_file_in_tenant',
    }).onDelete('restrict'),
    check('bank_statements_file_named', sql`char_length(${table.fileName}) between 1 and 255`),
  ],
)

/**
 * A transaction as the bank told it, never changed. Whether it is booked
 * follows from its links. `key` is made of what the bank says about it, with
 * a number where a day has two alike, so that a statement that overlaps an
 * earlier one brings nothing twice. `entryKey` is made of the number, the day
 * and the full amount of the booking it is, or is a part of: one statement
 * names a batch as a whole and another each of its parts. `ignored` marks what books nothing, such
 * as a transfer between two accounts of the business.
 */
export const bankTransactions = pgTable(
  'bank_transactions',
  {
    id: primaryId<'bank-transaction'>(),
    ...tenantColumn,
    accountId: reference<'bank-account'>('account_id').notNull(),
    statementId: reference<'bank-statement'>('statement_id').notNull(),
    key: text('key').notNull(),
    entryKey: text('entry_key'),
    bookedOn: date('booked_on').notNull(),
    valueOn: date('value_on'),
    amountCents: integer('amount_cents').notNull(),
    partnerName: text('partner_name'),
    partnerIban: text('partner_iban'),
    purpose: text('purpose').notNull(),
    ignored: boolean('ignored').notNull().default(false),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('bank_transactions_tenant_id_key').on(table.tenantId, table.id),
    unique('bank_transactions_once').on(table.tenantId, table.accountId, table.key),
    foreignKey({
      columns: [table.tenantId, table.accountId],
      foreignColumns: [bankAccounts.tenantId, bankAccounts.id],
      name: 'bank_transactions_on_an_account_here',
    }),
    foreignKey({
      columns: [table.tenantId, table.statementId],
      foreignColumns: [bankStatements.tenantId, bankStatements.id],
      name: 'bank_transactions_of_a_statement_here',
    }),
    index('bank_transactions_by_day').on(table.tenantId, table.bookedOn),
    index('bank_transactions_by_entry').on(table.tenantId, table.accountId, table.entryKey),
    check('bank_transactions_moves_money', sql`${table.amountCents} <> 0`),
  ],
)

/**
 * What a transaction is booked as: a payment of a customer, a refund to one,
 * a payment to a supplier or a booking by hand. One of them each, and each of
 * them belongs to one transaction. A payment that is reversed counts no more,
 * and its transaction is open again. A booking of money in transit names the
 * line of the cash book it settles; that is no key, because the line is free
 * again for another booking once this one is reversed.
 */
export const bankLinks = pgTable(
  'bank_links',
  {
    id: primaryId<'bank-link'>(),
    ...tenantColumn,
    transactionId: reference<'bank-transaction'>('transaction_id').notNull(),
    amountCents: integer('amount_cents').notNull(),
    paymentId: reference<'payment'>('payment_id'),
    allocationId: reference<'payment-allocation'>('allocation_id'),
    incomingPaymentId: reference<'incoming-payment'>('incoming_payment_id'),
    journalEntryId: reference<'journal-entry'>('journal_entry_id'),
    cashEntryId: reference<'cash-entry'>('cash_entry_id'),
    /** Whether the transaction made it, rather than found it booked already. */
    made: boolean('made').notNull(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('bank_links_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.transactionId],
      foreignColumns: [bankTransactions.tenantId, bankTransactions.id],
      name: 'bank_links_of_a_transaction_here',
    }),
    foreignKey({
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
      name: 'bank_links_to_a_payment_here',
    }),
    foreignKey({
      columns: [table.tenantId, table.allocationId],
      foreignColumns: [paymentAllocations.tenantId, paymentAllocations.id],
      name: 'bank_links_to_a_refund_here',
    }),
    foreignKey({
      columns: [table.tenantId, table.incomingPaymentId],
      foreignColumns: [incomingPayments.tenantId, incomingPayments.id],
      name: 'bank_links_to_an_incoming_payment_here',
    }),
    foreignKey({
      columns: [table.tenantId, table.journalEntryId],
      foreignColumns: [journalEntries.tenantId, journalEntries.id],
      name: 'bank_links_to_a_booking_here',
    }),
    foreignKey({
      columns: [table.tenantId, table.cashEntryId],
      foreignColumns: [cashEntries.tenantId, cashEntries.id],
      name: 'bank_links_to_a_cash_entry_here',
    }),
    uniqueIndex('bank_links_payment_once').on(table.tenantId, table.paymentId),
    uniqueIndex('bank_links_refund_once').on(table.tenantId, table.allocationId),
    uniqueIndex('bank_links_incoming_once').on(table.tenantId, table.incomingPaymentId),
    uniqueIndex('bank_links_booking_once').on(table.tenantId, table.journalEntryId),
    index('bank_links_by_transaction').on(table.tenantId, table.transactionId),
    index('bank_links_by_cash_entry').on(table.tenantId, table.cashEntryId),
    check(
      'bank_links_to_one',
      sql`num_nonnulls(${table.paymentId}, ${table.allocationId}, ${table.incomingPaymentId}, ${table.journalEntryId}) = 1`,
    ),
    check('bank_links_amount', sql`${table.amountCents} <> 0`),
    check(
      'bank_links_cash_by_booking',
      sql`${table.cashEntryId} is null or ${table.journalEntryId} is not null`,
    ),
  ],
)

/** What the business books a returning transaction on (#333): the insurance, the rent, the fees. */
export const bankRules = pgTable(
  'bank_rules',
  {
    id: primaryId<'bank-rule'>(),
    ...tenantColumn,
    contains: text('contains').notNull(),
    direction: text('direction').$type<'in' | 'out'>().notNull(),
    account: text('account').notNull(),
    text: text('text').notNull(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('bank_rules_tenant_id_key').on(table.tenantId, table.id),
    // Whether it applies asks nothing of capitals either.
    uniqueIndex('bank_rules_once').on(
      table.tenantId,
      table.direction,
      sql`lower(${table.contains})`,
    ),
    check('bank_rules_direction', sql`${table.direction} in ('in', 'out')`),
    check('bank_rules_contains', sql`char_length(${table.contains}) between 3 and 100`),
    check('bank_rules_text', sql`char_length(${table.text}) between 1 and 200`),
  ],
)

/** Why a fetch from a bank brought nothing. Never a sentence of the bank. */
export const fetchFailures = [
  'refused',
  'approval',
  'no_camt',
  'no_account',
  'unreachable',
  'no_answer',
  'unreadable',
  'failed',
] as const

/**
 * The access of a business to its bank over FinTS (#1461), one for each
 * business so far: whom to ask and with which login, from which day on, and
 * how the last fetch ended. The PIN is not here but sealed in `secrets`.
 *
 * `runningUntil` is the place of the one fetch that runs, and ends by itself.
 * `lockedAt` stands from the moment the bank refused the login until another
 * PIN is kept: asked again with the same one, a bank may lock the account.
 * `loginOpen` stands from before a login is sent until its end is known. Where
 * the place is over and it still stands, the access counts as locked.
 * `unclearTries` counts the fetches in a row that sent the PIN and were not
 * told what the bank made of it. With two of them the access counts as locked
 * as well.
 *
 * Between `missingFrom` and `missingUntil` are days the bank did not give any
 * more. They stand until somebody says that they are read in.
 */
export const bankAccesses = pgTable(
  'bank_accesses',
  {
    id: primaryId<'bank-access'>(),
    ...tenantColumn,
    bankName: text('bank_name').notNull(),
    iban: text('iban').notNull(),
    url: text('url').notNull(),
    bankCode: text('bank_code').notNull(),
    login: text('login').notNull(),
    startDay: date('start_day').$type<IsoDate>().notNull(),
    systemId: text('system_id'),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    runningUntil: timestamp('running_until', { withTimezone: true }),
    loginOpen: boolean('login_open').notNull().default(false),
    unclearTries: integer('unclear_tries').notNull().default(0),
    lastEndedAt: timestamp('last_ended_at', { withTimezone: true }),
    lastFailure: text('last_failure').$type<(typeof fetchFailures)[number]>(),
    lastSucceededAt: timestamp('last_succeeded_at', { withTimezone: true }),
    lastAdded: integer('last_added'),
    lastBalanceDiffers: boolean('last_balance_differs'),
    missingFrom: date('missing_from').$type<IsoDate>(),
    missingUntil: date('missing_until').$type<IsoDate>(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('bank_accesses_tenant_id_key').on(table.tenantId, table.id),
    unique('bank_accesses_one_per_business').on(table.tenantId),
    check('bank_accesses_named', sql`char_length(${table.bankName}) between 1 and 100`),
    check(
      'bank_accesses_missing_days',
      sql`(${table.missingFrom} is null and ${table.missingUntil} is null) or (${table.missingFrom} is not null and ${table.missingUntil} is not null and ${table.missingFrom} <= ${table.missingUntil})`,
    ),
    check('bank_accesses_tries_counted', sql`${table.unclearTries} between 0 and 2`),
    check(
      'bank_accesses_failure_known',
      sql.raw(`"last_failure" in (${fetchFailures.map((each) => `'${each}'`).join(', ')})`),
    ),
  ],
)
