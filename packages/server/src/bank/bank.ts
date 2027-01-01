import { createHash } from 'node:crypto'

import {
  accountFor,
  addDays,
  type BankProposal,
  bankProposals,
  carriesDueDate,
  type BankRule,
  type CashOnTheWay,
  cashFor,
  type Chart,
  type IsoDate,
  mostPaidAtOnce,
  namesNumber,
  type NumberOfPartner,
  type RecordedOnBank,
  type TenantId,
} from '@opengewerk/domain'
import {
  databaseCode,
  isUuid,
  lockFileNaming,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'

import { chosenChartOf, firstOpenDayFrom } from '../database/document-bookings.js'
import { book, BookingRefused } from '../database/journal.js'
import { todayInGermany } from '../today.js'
import {
  bankAccounts,
  bankLinks,
  bankRules,
  bankStatements,
  bankTransactions,
  cashEntries,
  customers,
  documents,
  dunningNoticeInvoices,
  incomingInvoices,
  incomingPayments,
  journalEntries,
  journalLines,
  paymentAllocations,
  payments,
  suppliers,
} from '../database/schema/index.js'
import { openItems, recordPayment } from '../payments/payments.js'
import { notRestricted } from '../privacy/customer-erasure.js'
import { openPayables, payIncomingInvoice } from '../purchase/incoming-invoices.js'
import { identityOf, type ReadStatement, type ReadTransaction } from './read-camt.js'
import { centsOfSomebody, counts, customerOfLink } from './whose.js'

/**
 * The bank account against the books (#333, Feature-Gliederung 4.8): what a
 * statement says is kept as it came, each transaction gets proposals, and
 * booking one writes what a person would have written by hand, a payment, a
 * payment to a supplier or a booking, with a link to the transaction. What of
 * a transaction is booked follows from the links that still count, so that a
 * payment reversed anywhere opens it again.
 */

/** Something the request cannot have, with the sentence that says why. */
export class BankRefused extends Error {}

const noChart =
  'Der Betrieb hat noch keinen Kontenrahmen gewählt. Das geht unter Einstellungen, Kontenrahmen.'

/** How many transactions one page of the list has. */
export const bankPageSize = 50

// --- Reading a statement -----------------------------------------------------

/**
 * What one transaction is recognized by in another statement, and which of
 * several alike in one statement it is. Two statements that overlap bring the
 * same one once, also in one file. Without a number of the bank two alike of
 * one day in two files cannot be told from the same one read twice, and count
 * as that.
 */
function keyOf(each: ReadTransaction): string {
  return createHash('sha256')
    .update(JSON.stringify([...identityOf(each), each.occurrence]))
    .digest('hex')
}

/** What the booking it is a part of is recognized by, or null without a number of the bank. */
const entryKeyOf = (each: ReadTransaction): string | null =>
  each.entry === null ? null : createHash('sha256').update(each.entry).digest('hex')

/**
 * The transactions of a file nobody has told yet by their booking as a whole:
 * one statement names a batch as one, another each of its parts, and both are
 * the same money. What came first stays, an earlier upload before this one
 * and the statement at the top of an archive before those below it. Nobody
 * reads in for the same business meanwhile: with its statement written, this
 * holds the counter of the business until it is through.
 */
async function notYetTold(
  tx: TenantTransaction,
  accountId: string,
  transactions: readonly ReadTransaction[],
) {
  const told = transactions.map((each) => ({ ...each, entryKey: entryKeyOf(each) }))
  const first = new Map<string, number>()

  for (const { entryKey, statement } of told) {
    if (entryKey !== null && !first.has(entryKey)) {
      first.set(entryKey, statement)
    }
  }

  const before = await tx
    .selectDistinct({ entryKey: bankTransactions.entryKey })
    .from(bankTransactions)
    .where(
      and(
        eq(bankTransactions.accountId, accountId as never),
        sql`${bankTransactions.entryKey} = any(${sql.param([...first.keys()])}::text[])`,
      ),
    )
  const known = new Set(before.map((row) => row.entryKey))

  return told.filter(
    ({ entryKey, statement }) =>
      entryKey === null || (!known.has(entryKey) && first.get(entryKey) === statement),
  )
}

export interface ReadIn {
  readonly added: number
  /** Transactions an earlier statement had brought already. */
  readonly known: number
}

/**
 * The day a file is from, which the years it is kept count from (#1331): when
 * the bank made it, and no day before the last it tells of. Where it does not
 * say, or names a day to come, it was there by the day it is read. A
 * transaction may be booked for a day ahead, as around the turn of the year;
 * more than a month ahead is a mistake, and would keep it for that long.
 */
function madeOnOf(statements: readonly ReadStatement[], today: IsoDate): IsoDate {
  const furthest = addDays(today, 31)
  const days = statements.flatMap(({ madeOn, transactions }) => [
    madeOn === null || madeOn > today ? today : madeOn,
    ...transactions.map(({ bookedOn }) => (bookedOn > furthest ? today : bookedOn)),
  ])

  return days.reduce((last, day) => (day > last ? day : last), days[0] ?? today)
}

/** Keeps the statements of a file: the account by its IBAN, and each transaction once. */
export async function keepStatements(
  tx: TenantTransaction,
  tenantId: TenantId,
  file: { readonly sha256: string; readonly name: string },
  statements: readonly ReadStatement[],
): Promise<ReadIn> {
  await tx
    .insert(bankStatements)
    .values({
      tenantId,
      fileSha256: file.sha256,
      fileName: file.name,
      madeOn: madeOnOf(statements, todayInGermany()),
    })
    .onConflictDoNothing({ target: [bankStatements.tenantId, bankStatements.fileSha256] })

  const [statement] = await tx
    .select({ id: bankStatements.id })
    .from(bankStatements)
    .where(eq(bankStatements.fileSha256, file.sha256))

  if (statement === undefined) {
    throw new Error('The statement was taken in and is not readable afterwards.')
  }

  let added = 0
  let total = 0

  for (const read of statements) {
    await tx
      .insert(bankAccounts)
      .values({
        tenantId,
        iban: read.iban,
        name: `${read.bank ?? 'Konto'} …${read.iban.slice(-4)}`,
      })
      .onConflictDoNothing({ target: [bankAccounts.tenantId, bankAccounts.iban] })

    const [account] = await tx
      .select({ id: bankAccounts.id })
      .from(bankAccounts)
      .where(eq(bankAccounts.iban, read.iban))

    if (account === undefined) {
      throw new Error('The account of the statement was not written.')
    }

    const rows = (await notYetTold(tx, account.id, read.transactions)).map((each) => ({
      tenantId,
      accountId: account.id,
      statementId: statement.id,
      key: keyOf(each),
      entryKey: each.entryKey,
      bookedOn: each.bookedOn,
      valueOn: each.valueOn,
      amountCents: each.amountCents,
      partnerName: each.partnerName,
      partnerIban: each.partnerIban,
      purpose: each.purpose,
    }))

    total += read.transactions.length

    for (let start = 0; start < rows.length; start += 1_000) {
      const written = await tx
        .insert(bankTransactions)
        .values(rows.slice(start, start + 1_000))
        .onConflictDoNothing({
          target: [bankTransactions.tenantId, bankTransactions.accountId, bankTransactions.key],
        })
        .returning({ id: bankTransactions.id })

      added += written.length
    }
  }

  return { added, known: total - added }
}

// --- What is booked of a transaction -----------------------------------------

/**
 * The cents of a transaction that are booked. Its column is written out: in a
 * select over one table drizzle leaves the name of the table away, and inside
 * the parentheses `id` would be that of the link.
 */
const bookedCents = sql<string>`coalesce((select sum(l.amount_cents) from bank_links l
  where l.transaction_id = bank_transactions.id and ${counts}), 0)`

export interface BankLinkView {
  readonly id: string
  readonly kind: 'payment' | 'refund' | 'incoming_payment' | 'entry'
  readonly amountCents: number
  readonly label: string
  /** Found booked already, and not made here: only this may be let go again here. */
  readonly made: boolean
  /** Leads to a customer whose name is not to be shown any more, and is not let go. */
  readonly hidden: boolean
}

export interface BankTransactionView {
  readonly id: string
  readonly accountId: string
  readonly bookedOn: IsoDate
  readonly amountCents: number
  readonly partnerName: string | null
  readonly partnerIban: string | null
  readonly purpose: string
  readonly ignored: boolean
  readonly openCents: number
  readonly links: readonly BankLinkView[]
  readonly proposals: readonly BankProposal[]
  /** The lines of the cash book a booking in transit may settle with what is open, the nearest first. */
  readonly cashLines: readonly CashOnTheWay[]
}

export interface BankView {
  readonly accounts: readonly {
    readonly id: string
    readonly name: string
    readonly iban: string
  }[]
  readonly transactions: readonly BankTransactionView[]
  readonly total: number
  readonly openTotal: number
  readonly rules: readonly BankRule[]
  /** Null before the business chose its chart: then nothing can be booked. */
  readonly chart: Chart | null
  /** Where its chart has the charges of the bank, which are booked by hand. */
  readonly chargesAccount: string | null
  /** Where it has the money in transit, which the cash book leaves there. */
  readonly transitAccount: string | null
}

const hiddenName = 'gesperrter oder gelöschter Kunde'

/** Whether a customer is restricted or deleted, by the SQL of their id. */
const isHidden = (id: SQL | typeof journalEntries.customerId | typeof documents.customerId) =>
  sql<boolean>`exists (select 1 from customers c
    where c.id = ${id} and (c.deleted_at is not null or not ${notRestricted(sql`c.id`)}))`

/** Whether what a link points at is of such a customer, as SQL over `bank_links l`. */
const ofHiddenCustomer = isHidden(customerOfLink)

async function linksOf(
  tx: TenantTransaction,
  ids: readonly string[],
): Promise<ReadonlyMap<string, readonly BankLinkView[]>> {
  const found = new Map<string, BankLinkView[]>()

  if (ids.length === 0) {
    return found
  }

  const { rows } = await tx.execute<{
    id: string
    transaction_id: string
    amount_cents: number
    made: boolean
    kind: BankLinkView['kind']
    label: string
    hidden: boolean
  }>(sql`
    select l.id, l.transaction_id, l.amount_cents, l.made,
           ${ofHiddenCustomer} as hidden,
           case when l.payment_id is not null then 'payment' when l.allocation_id is not null then 'refund'
                when l.incoming_payment_id is not null then 'incoming_payment' else 'entry' end as kind,
           coalesce(
             (select c.name from payments p join customers c on c.id = p.customer_id where p.id = l.payment_id),
             (select c.name from payment_allocations a join payments p on p.id = a.payment_id
                join customers c on c.id = p.customer_id where a.id = l.allocation_id),
             (select i.number || ', ' || s.name from incoming_payments n join incoming_invoices i on i.id = n.invoice_id
                join suppliers s on s.id = i.supplier_id where n.id = l.incoming_payment_id),
             (select e.text || coalesce((select ', Kassenbuch Nr. ' || c.number || ' ist storniert' from cash_entries c
                                          where c.id = l.cash_entry_id
                                            and exists (select 1 from cash_entries r where r.reverses_id = c.id)), '')
                from journal_entries e where e.id = l.journal_entry_id), '') as label
      from bank_links l
     where l.transaction_id in (${sql.join(
       ids.map((id) => sql`${id}`),
       sql`, `,
     )}) and ${counts}
     order by l.created_at, l.id`)

  for (const row of rows) {
    found.set(row.transaction_id, [
      ...(found.get(row.transaction_id) ?? []),
      {
        id: row.id,
        kind: row.kind,
        amountCents: Number(row.amount_cents),
        label: row.hidden ? hiddenName : row.label,
        made: row.made,
        hidden: row.hidden,
      },
    ])
  }

  return found
}

/**
 * The numbers of documents and incoming invoices that may stand in some texts
 * of the bank, whatever became of them, and whose they are: a refund names an
 * invoice settled long ago, and money on account an order. Asked by the
 * texts, because a business has thousands of numbers and a page of
 * transactions names a few. `bankProposals` looks closer, so here the letters
 * without umlauts and the digits do.
 *
 * Also of customers whose name is not to be used: the number is one of the
 * business, and only says that their money is booked already. Such a one is
 * `hidden`: beside it the bank does not tell who it is either (#326).
 */
async function numbersIn(
  tx: TenantTransaction,
  texts: readonly string[],
): Promise<(NumberOfPartner & { readonly hidden: boolean })[]> {
  // Capitals first, as in `bankProposals`: of "ß" they make two letters. The few other signs
  // that become a letter from A to Z, "ſ" and "ﬁ" among them, are not taken apart in SQL: a
  // number with one of them goes to `bankProposals` as it is.
  const signs = texts.map((text) => text.toUpperCase().replaceAll(/[^A-Z0-9]/g, '')).join(' ')
  const isThere = (number: SQL | typeof documents.number | typeof incomingInvoices.number) =>
    sql`(strpos(${signs}, upper(regexp_replace(replace(${number}, 'ß', 'ss'), '[^A-Za-z0-9]', '', 'g'))) > 0
         or ${number} ~ '[ıŉſǰẖ-ẚﬀ-ﬆ]')`
  const own = await tx
    .select({
      number: sql<string>`${documents.number}`,
      partner: documents.customerId,
      hidden: isHidden(documents.customerId),
      kind: documents.kind,
    })
    .from(documents)
    .where(and(isNotNull(documents.number), isThere(documents.number)))
  const theirs = await tx
    .select({ number: incomingInvoices.number, partner: incomingInvoices.supplierId })
    .from(incomingInvoices)
    .where(isThere(incomingInvoices.number))

  return [
    ...own.map(({ kind, ...each }) => ({
      ...each,
      own: true,
      // An order or an offer named beside a reminder is no invoice that was meant instead.
      ...(kind === 'dunning_notice'
        ? { kind: 'reminder' as const }
        : carriesDueDate(kind) && { kind: 'invoice' as const }),
    })),
    ...theirs.map((each) => ({ ...each, own: false, hidden: false })),
  ]
}

/**
 * The numbers of the reminders that ask for each invoice (#1466). Also of one
 * cancelled since: the customer has its paper and pays by the number on it.
 */
async function remindersByInvoice(
  tx: TenantTransaction,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const rows = await tx
    .select({
      invoiceId: sql<string>`${dunningNoticeInvoices.invoiceId}`,
      numbers: sql<string[]>`array_agg(${documents.number} order by ${documents.number})`,
    })
    .from(dunningNoticeInvoices)
    .innerJoin(documents, eq(documents.id, dunningNoticeInvoices.documentId))
    .where(isNotNull(documents.number))
    .groupBy(dunningNoticeInvoices.invoiceId)

  return new Map(rows.map((row) => [row.invoiceId, row.numbers]))
}

/** What was booked on the bank by hand since a day, and belongs to no transaction yet. */
async function recordedSince(
  tx: TenantTransaction,
  since: IsoDate,
  chart: Chart,
  today: IsoDate,
): Promise<RecordedOnBank[]> {
  const free = (column: string, id: typeof payments.id | typeof paymentAllocations.id) =>
    sql`not exists (select 1 from bank_links l where l.${sql.raw(column)} = ${id})`
  // Null for whom the name is not to be used, not even to compare it (Art. 18 DSGVO).
  const usableName = sql<
    string | null
  >`case when ${customers.deletedAt} is null and ${notRestricted(customers.id)} then ${customers.name} end`
  const shownName = sql<string>`coalesce(${usableName}, ${hiddenName})`
  const received = await tx
    .select({
      id: payments.id,
      on: payments.receivedOn,
      cents: payments.amountCents,
      label: shownName,
      partner: payments.customerId,
      partnerName: usableName,
      numbers: sql<string[]>`array(
        select d.number from payment_allocations a join documents d on d.id = a.document_id
         where a.payment_id = ${payments.id} and a.kind = 'invoice' and d.number is not null
         order by a.id)`,
      shares: sql<number[]>`array(
        select a.amount_cents from payment_allocations a join documents d on d.id = a.document_id
         where a.payment_id = ${payments.id} and a.kind = 'invoice' and d.number is not null
         order by a.id)`,
      // Who pays a reminder names that one, and its payment is for its invoices (#1466).
      remindedBy: sql<string[]>`array(
        select distinct n.number from payment_allocations a
          join dunning_notice_invoices i on i.invoice_id = a.document_id
          join documents n on n.id = i.document_id
         where a.payment_id = ${payments.id} and a.kind = 'invoice' and n.number is not null)`,
    })
    .from(payments)
    .innerJoin(customers, eq(customers.id, payments.customerId))
    .where(
      and(
        eq(payments.account, 'bank'),
        isNull(payments.reversedAt),
        gte(payments.receivedOn, since),
        free('payment_id', payments.id),
      ),
    )
  const refunds = await tx
    .select({
      id: paymentAllocations.id,
      on: paymentAllocations.allocatedOn,
      // Of a payment in the place of one a cancellation took back that day
      // (`rebookCashPayment`), which brought its refunds along.
      from: sql<string | null>`case when exists (select 1 from payments gone
        where gone.customer_id = ${payments.customerId} and gone.amount_cents = ${payments.amountCents}
          and gone.received_on = ${payments.receivedOn} and gone.id <> ${payments.id}
          and gone.reversed_on = ${paymentAllocations.allocatedOn}) then ${payments.receivedOn} end`,
      cents: paymentAllocations.amountCents,
      label: shownName,
      partner: payments.customerId,
      partnerName: usableName,
    })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .innerJoin(customers, eq(customers.id, payments.customerId))
    .where(
      and(
        eq(paymentAllocations.kind, 'refund'),
        // Reversed with its payment, a refund is no booking any more (`counts`).
        or(isNull(payments.reversedAt), eq(payments.refundsKept, true)),
        gte(paymentAllocations.allocatedOn, since),
        free('allocation_id', paymentAllocations.id),
      ),
    )
  const paid = await tx
    .select({
      id: incomingPayments.id,
      on: incomingPayments.paidOn,
      cents: incomingPayments.amountCents,
      number: incomingInvoices.number,
      creditNote: incomingInvoices.creditNote,
      partner: suppliers.id,
      label: suppliers.name,
    })
    .from(incomingPayments)
    .innerJoin(incomingInvoices, eq(incomingInvoices.id, incomingPayments.invoiceId))
    .innerJoin(suppliers, eq(suppliers.id, incomingInvoices.supplierId))
    .where(
      and(
        isNull(incomingPayments.cancelledAt),
        gte(incomingPayments.paidOn, since),
        sql`not exists (select 1 from bank_links l where l.incoming_payment_id = ${incomingPayments.id})`,
        // One out of the cash went over no bank.
        sql`not exists (select 1 from cash_entries c where c.incoming_payment_id = ${incomingPayments.id})`,
      ),
    )
  const entries = await tx
    .select({
      id: journalEntries.id,
      on: journalEntries.bookedOn,
      label: sql<string>`case when ${isHidden(journalEntries.customerId)} then ${hiddenName} else ${journalEntries.text} end`,
      cents: sql<string>`sum(case when ${journalLines.side} = 'debit' then ${journalLines.amountCents} else -${journalLines.amountCents} end)`,
      transitCents: sql<string>`(
        select coalesce(sum(case when t.side = 'credit' then t.amount_cents else -t.amount_cents end), 0)
          from journal_lines t
         where t.entry_id = ${journalEntries.id} and t.account = ${accountFor(chart, 'transit', today).number})`,
    })
    .from(journalEntries)
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        eq(journalEntries.kind, 'manual'),
        gte(journalEntries.bookedOn, since),
        eq(journalLines.account, accountFor(chart, 'bank', today).number),
        sql`not exists (select 1 from journal_entries r where r.reverses_id = ${journalEntries.id})`,
        sql`not exists (select 1 from bank_links l where l.journal_entry_id = ${journalEntries.id})`,
      ),
    )
    .groupBy(journalEntries.id, journalEntries.bookedOn, journalEntries.text)

  return [
    ...received.map((row) => ({
      kind: 'payment' as const,
      id: row.id,
      on: row.on as IsoDate,
      amountCents: row.cents,
      label: row.label,
      partner: row.partner,
      partnerName: row.partnerName,
      numbers: row.numbers,
      remindedBy: row.remindedBy,
      shares: row.shares,
    })),
    ...refunds.map((row) => ({
      kind: 'refund' as const,
      id: row.id,
      on: row.on as IsoDate,
      ...(row.from !== null && { from: row.from as IsoDate }),
      amountCents: -row.cents,
      label: row.label,
      partner: row.partner,
      partnerName: row.partnerName,
      numbers: [],
    })),
    ...paid.map((row) => ({
      kind: 'incoming_payment' as const,
      id: row.id,
      on: row.on as IsoDate,
      amountCents: row.creditNote ? row.cents : -row.cents,
      label: `${row.number}, ${row.label}`,
      partner: row.partner,
      partnerName: row.label,
      numbers: [row.number],
    })),
    ...entries.map((row) => ({
      kind: 'entry' as const,
      id: row.id,
      on: row.on as IsoDate,
      amountCents: Number(row.cents),
      label: row.label,
      partner: null,
      partnerName: null,
      numbers: [],
      inTransit: row.transitCents === row.cents,
    })),
  ]
}

/** Cash taken to the bank or fetched there since a day, as the bank would show it, as long as no transaction settles it. */
async function cashSince(tx: TenantTransaction, since: IsoDate): Promise<CashOnTheWay[]> {
  const rows = await tx
    .select({
      id: cashEntries.id,
      number: cashEntries.number,
      kind: cashEntries.kind,
      on: cashEntries.on,
      cents: cashEntries.amountCents,
    })
    .from(cashEntries)
    .where(
      and(
        inArray(cashEntries.kind, ['to_bank', 'from_bank']),
        gte(cashEntries.on, since),
        sql`not exists (select 1 from cash_entries r where r.reverses_id = cash_entries.id)`,
        sql`not exists (select 1 from bank_links l where l.cash_entry_id = cash_entries.id and ${counts})`,
      ),
    )

  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    on: row.on as IsoDate,
    amountCents: row.kind === 'to_bank' ? Math.abs(row.cents) : -Math.abs(row.cents),
  }))
}

async function rulesOf(tx: TenantTransaction): Promise<BankRule[]> {
  return tx
    .select({
      id: bankRules.id,
      contains: bankRules.contains,
      direction: bankRules.direction,
      account: bankRules.account,
      text: bankRules.text,
    })
    .from(bankRules)
    .orderBy(asc(bankRules.contains), asc(bankRules.id))
}

/** What somebody may beside the journal, whose rights the bank stands behind. */
interface MayBeside {
  /** Whoever does not book needs nobody's name for it: a hidden one stays hidden (#326). */
  readonly book: boolean
  readonly payInvoices: boolean
  readonly readCustomers: boolean
  readonly readSuppliers: boolean
}

/** What a payment is called for whoever may not read the invoices it is for. */
const unnamed = {
  payment: { link: 'einem Kunden', recorded: 'Zahlung von einem Kunden' },
  refund: { link: 'einen Kunden', recorded: 'Rückzahlung an einen Kunden' },
  incoming_payment: { link: 'eines Lieferanten', recorded: 'Eingangsrechnung eines Lieferanten' },
} as const

/** What stands for the name of whom something booked is for, or `null` where it may be read. */
const namelessFor = (kind: BankLinkView['kind'], may: MayBeside) =>
  kind === 'entry' || (kind === 'incoming_payment' ? may.readSuppliers : may.readCustomers)
    ? null
    : unnamed[kind]

/**
 * The proposals as somebody may see and book them. An invoice they may not pay
 * or not read is not named to them. It fits all the same, so nothing behind it
 * is certain any more: an account would be the wrong place for its money.
 */
function proposalsFor(proposals: readonly BankProposal[], may: MayBeside): BankProposal[] {
  const kept: BankProposal[] = []
  let passed = false

  for (const each of proposals) {
    if (
      (each.kind === 'receivables' && !(may.payInvoices && may.readCustomers)) ||
      (each.kind === 'payables' && !(may.payInvoices && may.readSuppliers))
    ) {
      passed = true
      continue
    }

    const nameless = each.kind === 'recorded' ? namelessFor(each.recorded.kind, may) : null
    const shown =
      each.kind !== 'recorded' || nameless === null
        ? each
        : { ...each, recorded: { ...each.recorded, label: nameless.recorded } }

    kept.push(
      passed && shown.exact
        ? { ...shown, reason: `${shown.reason}, bitte prüfen`, exact: false }
        : shown,
    )
  }

  return kept
}

/** The list of transactions, the newest first, with proposals for those still open. */
export async function bankView(
  tx: TenantTransaction,
  asked: { readonly open: boolean; readonly page: number },
  today: IsoDate,
  may: MayBeside,
): Promise<BankView> {
  const chart = await chosenChartOf(tx)
  const isOpen = sql`not ${bankTransactions.ignored} and ${bookedCents} <> ${bankTransactions.amountCents}`
  const [all] = await tx.select({ n: sql<string>`count(*)` }).from(bankTransactions)
  const [open] = await tx
    .select({ n: sql<string>`count(*)` })
    .from(bankTransactions)
    .where(isOpen)
  const rows = await tx
    .select({
      id: bankTransactions.id,
      accountId: bankTransactions.accountId,
      bookedOn: bankTransactions.bookedOn,
      amountCents: bankTransactions.amountCents,
      partnerName: bankTransactions.partnerName,
      partnerIban: bankTransactions.partnerIban,
      purpose: bankTransactions.purpose,
      ignored: bankTransactions.ignored,
      booked: bookedCents,
      ofSomebody: centsOfSomebody,
      wasHidden: sql<boolean>`exists (select 1 from bank_links l
        where l.transaction_id = bank_transactions.id and ${ofHiddenCustomer})`,
    })
    .from(bankTransactions)
    .where(asked.open ? isOpen : undefined)
    .orderBy(desc(bankTransactions.bookedOn), desc(bankTransactions.id))
    .limit(bankPageSize)
    .offset(asked.page * bankPageSize)
  const links = await linksOf(
    tx,
    rows.map((row) => row.id),
  )
  const rules = await rulesOf(tx)
  const oldest = rows.at(-1)?.bookedOn as IsoDate | undefined
  const openOf = ({ ignored, amountCents, booked }: (typeof rows)[number]) =>
    ignored ? 0 : amountCents - Number(booked)
  // Booked in part, somebody is at it by hand: what is left fits no proposal.
  const isToPropose = (row: (typeof rows)[number]) => openOf(row) !== 0 && !links.has(row.id)
  // Also for what is left of a transaction booked in part, which no proposal is made for.
  const cash =
    chart === null || oldest === undefined ? [] : await cashSince(tx, addDays(oldest, -10))
  const transitAccount = chart === null ? null : accountFor(chart, 'transit', today).number
  const proposing = chart !== null && oldest !== undefined && rows.some(isToPropose)
  const everyNumber =
    proposing || !may.book
      ? await numbersIn(
          tx,
          rows.map((row) => row.purpose),
        )
      : []
  const numbers = everyNumber.map(({ number }) => number)
  const namesHidden = (purpose: string) =>
    everyNumber.some(({ number, hidden }) => hidden && namesNumber(purpose, number, numbers))
  const reminders = proposing ? await remindersByInvoice(tx) : new Map<string, readonly string[]>()
  const known =
    chart === null || oldest === undefined || !proposing
      ? null
      : {
          receivables: (await openItems(tx, today)).invoices.flatMap((each) =>
            each.number === null
              ? []
              : [
                  {
                    documentId: each.documentId,
                    number: each.number,
                    customerId: each.customerId,
                    customerName: each.customerName,
                    openCents: each.openCents,
                    discount: each.cashDiscount,
                    reminder: each.kind === 'dunning_notice',
                    remindedBy: reminders.get(each.documentId) ?? [],
                  },
                ],
          ),
          payables: await openPayables(tx),
          recorded: await recordedSince(tx, addDays(oldest, -10), chart, today),
          everyNumber,
          cash,
          rules,
          transitAccount,
        }

  return {
    accounts: await tx
      .select({ id: bankAccounts.id, name: bankAccounts.name, iban: bankAccounts.iban })
      .from(bankAccounts)
      .orderBy(asc(bankAccounts.name), asc(bankAccounts.id)),
    total: Number(all?.n ?? 0),
    openTotal: Number(open?.n ?? 0),
    rules,
    chart,
    chargesAccount: chart === null ? null : accountFor(chart, 'bank_charges', today).number,
    transitAccount,
    transactions: rows.map((each) => {
      const { booked: _, ofSomebody, wasHidden, ...row } = each
      const own = (links.get(row.id) ?? []).map((link) => {
        const nameless = link.hidden ? null : namelessFor(link.kind, may)

        return nameless === null ? link : { ...link, label: nameless.link }
      })
      const openCents = openOf(each)
      const proposals =
        known === null || !isToPropose(each)
          ? []
          : bankProposals(
              {
                bookedOn: row.bookedOn as IsoDate,
                amountCents: row.amountCents,
                name: row.partnerName,
                purpose: row.purpose,
              },
              known,
            )

      // Whose name is not shown, the bank does not tell either (Art. 18 DSGVO).
      // Their payment reversed, somebody has to book the transaction anew and sees
      // whom it is of; not all of it booked for others then, it may be theirs all the same.
      // Whoever only reads the bank is not told in between, nor beside a proposal of theirs or
      // the number of a document of theirs, which the list of documents calls restricted.
      const hidden =
        own.some((each) => each.hidden) ||
        (Number(ofSomebody) !== row.amountCents &&
          ((wasHidden && (openCents === 0 || !may.book)) ||
            (!may.book && namesHidden(row.purpose)))) ||
        (!may.book &&
          proposals.some((each) => each.kind === 'recorded' && each.recorded.label === hiddenName))

      return {
        ...row,
        ...(hidden ? { partnerName: null, partnerIban: null, purpose: '' } : {}),
        bookedOn: row.bookedOn as IsoDate,
        openCents,
        links: own,
        cashLines:
          openCents === 0
            ? []
            : cashFor({ bookedOn: row.bookedOn as IsoDate, amountCents: openCents }, cash),
        proposals: proposalsFor(proposals, may),
      }
    }),
  }
}

// --- Booking a transaction ---------------------------------------------------

/** An id as the database writes it: it takes one in capitals for the same, a comparison here does not. */
const asKept = (id: unknown) => (typeof id === 'string' ? id.toLowerCase() : id)

const outdated = 'Das passt nicht mehr zu diesem Umsatz. Bitte die Liste neu laden.'
const settledElsewhere = 'Das ist inzwischen einem anderen Umsatz zugeordnet.'

/**
 * Holds a transaction and says what of it is still open; everything that books
 * it goes through here. `asked` is what was open where somebody chose what to
 * book: with another amount since, it is not what they saw.
 */
async function heldOpen(tx: TenantTransaction, id: string, asked?: unknown) {
  const [row] = isUuid(id)
    ? await tx
        .select()
        .from(bankTransactions)
        .where(eq(bankTransactions.id, id as never))
        // Not `update`: a link written meanwhile (`carryRefundLink`) has to be able to name it.
        .for('no key update')
    : []

  if (!row) {
    throw new BankRefused('Diesen Umsatz gibt es nicht.')
  }

  const [booked] = await tx
    .select({ cents: bookedCents })
    .from(bankTransactions)
    .where(eq(bankTransactions.id, row.id))
  const openCents = row.amountCents - Number(booked?.cents ?? 0)

  if (row.ignored || openCents === 0) {
    throw new BankRefused('Dieser Umsatz ist schon erledigt.')
  }

  if (asked !== undefined && asked !== openCents) {
    throw new BankRefused(outdated)
  }

  return { ...row, bookedOn: row.bookedOn as IsoDate, openCents }
}

type LinkTarget =
  | { readonly paymentId: string }
  | { readonly allocationId: string }
  | { readonly incomingPaymentId: string }
  | { readonly journalEntryId: string; readonly cashEntryId: string | null }

async function link(
  tx: TenantTransaction,
  tenantId: TenantId,
  transactionId: string,
  amountCents: number,
  target: LinkTarget,
  made: boolean,
): Promise<void> {
  const [written] = await tx
    .insert(bankLinks)
    .values({
      tenantId,
      transactionId: transactionId as never,
      amountCents,
      made,
      ...(target as object),
    })
    .returning({ id: bankLinks.id })
  // Written, it has waited for everybody who writes in this business: what it
  // points at may be reversed by now, and the transaction would stay open.
  const { rows: counting } = await tx.execute(
    sql`select 1 from bank_links l where l.id = ${written?.id} and ${counts}`,
  )

  if (counting.length === 0) {
    throw new BankRefused(outdated)
  }

  if ('cashEntryId' in target && target.cashEntryId !== null) {
    // And of two who settle one line at the same moment, one is told.
    const [other] = await tx
      .select({ id: bankTransactions.id })
      .from(bankTransactions)
      .where(
        and(
          ne(bankTransactions.id, transactionId as never),
          sql`exists (select 1 from bank_links l where l.transaction_id = bank_transactions.id
            and l.cash_entry_id = ${target.cashEntryId} and ${counts})`,
        ),
      )
      .limit(1)

    if (other !== undefined) {
      throw new BankRefused(settledElsewhere)
    }
  }
}

/**
 * Puts the transaction of a refund to the one recorded in its place, where its
 * payment was recorded anew: the money left the bank once. Its link counts no
 * more with the old payment, and the transaction would be open again.
 */
export async function carryRefundLink(
  tx: TenantTransaction,
  tenantId: TenantId,
  allocationId: string,
  inItsPlace: string,
): Promise<void> {
  const [settled] = await tx
    .delete(bankLinks)
    .where(eq(bankLinks.allocationId, allocationId as never))
    .returning({
      transactionId: bankLinks.transactionId,
      amountCents: bankLinks.amountCents,
      made: bankLinks.made,
    })

  if (settled !== undefined) {
    await link(
      tx,
      tenantId,
      settled.transactionId,
      settled.amountCents,
      { allocationId: inItsPlace },
      settled.made,
    )
  }
}

/**
 * Books a transaction as what a customer paid, on the invoices named; what is
 * over becomes credit of the customer, as with every payment.
 */
export async function bookReceivables(
  tx: TenantTransaction,
  tenantId: TenantId,
  id: string,
  input: { readonly customerId?: unknown; readonly shares?: unknown; readonly openCents?: unknown },
  today: IsoDate,
): Promise<void> {
  const row = await heldOpen(tx, id, input.openCents)

  if (row.openCents < 0) {
    throw new BankRefused('Geld, das hinausging, ist keine Zahlung eines Kunden.')
  }

  if ((await chosenChartOf(tx)) === null) {
    throw new BankRefused(noChart)
  }

  const { payment } = await recordPayment(
    tx,
    tenantId,
    {
      customerId: input.customerId,
      amountCents: row.openCents,
      receivedOn: row.bookedOn,
      shares: input.shares,
    },
    today,
  )

  await link(tx, tenantId, row.id, row.openCents, { paymentId: payment.id }, true)
}

/** Books a transaction as the payment of approved invoices of suppliers, or of their credit notes. */
export async function bookPayables(
  tx: TenantTransaction,
  tenantId: TenantId,
  id: string,
  input: { readonly payments?: unknown; readonly openCents?: unknown },
  today: IsoDate,
): Promise<void> {
  const row = await heldOpen(tx, id, input.openCents)
  const wanted = Array.isArray(input.payments) ? (input.payments as readonly unknown[]) : []

  if (wanted.length === 0) {
    throw new BankRefused('Es fehlt, welche Eingangsrechnungen bezahlt wurden.')
  }

  if (wanted.length > mostPaidAtOnce) {
    throw new BankRefused(
      `Ein Umsatz bezahlt höchstens ${String(mostPaidAtOnce)} Eingangsrechnungen auf einmal.`,
    )
  }

  // Every invoice before the first booking, which takes the chain of the log:
  // somebody who pays the second one meanwhile holds it and waits for that.
  const ids = wanted
    .map((each) => (each as { readonly invoiceId?: unknown } | null)?.invoiceId)
    .filter((invoiceId): invoiceId is string => typeof invoiceId === 'string' && isUuid(invoiceId))

  if (ids.length > 0) {
    await tx
      .select({ id: incomingInvoices.id })
      .from(incomingInvoices)
      .where(inArray(incomingInvoices.id, ids as never[]))
      .orderBy(asc(incomingInvoices.id))
      .for('update')
  }

  let left = Math.abs(row.openCents)

  for (const each of wanted) {
    const { invoiceId, openCents, amountCents, discountCents } = (each ?? {}) as Record<
      string,
      unknown
    >
    const [invoice] =
      typeof invoiceId === 'string' && isUuid(invoiceId)
        ? await tx
            .select({ version: incomingInvoices.version, creditNote: incomingInvoices.creditNote })
            .from(incomingInvoices)
            .where(eq(incomingInvoices.id, invoiceId as never))
            .for('update')
        : []

    if (!invoice) {
      throw new BankRefused('Diese Eingangsrechnung gibt es nicht.')
    }

    if (invoice.creditNote !== row.openCents > 0) {
      throw new BankRefused(
        invoice.creditNote
          ? 'Eine Gutschrift wird mit Geld beglichen, das hereinkommt.'
          : 'Eine Rechnung wird mit Geld bezahlt, das hinausgeht.',
      )
    }

    const paid = await payIncomingInvoice(
      tx,
      tenantId,
      invoiceId as string,
      { version: invoice.version, openCents, paidOn: row.bookedOn, amountCents, discountCents },
      today,
    )

    if (paid === null) {
      throw new BankRefused('Diese Eingangsrechnung gibt es nicht.')
    }

    left -= amountCents as number

    if (left < 0) {
      throw new BankRefused('Das ist mehr, als der Umsatz hergibt.')
    }

    await link(
      tx,
      tenantId,
      row.id,
      (row.openCents > 0 ? 1 : -1) * (amountCents as number),
      { incomingPaymentId: paid.id },
      true,
    )
  }
}

/**
 * The line of the cash book a booking settles, which is not proposed to
 * another transaction any more, or null. Only the one that was asked for, as
 * proposals and the form by hand name it: which of several it was, or that it
 * was none, the server cannot tell.
 */
async function cashSettledBy(
  tx: TenantTransaction,
  chart: Chart,
  row: { readonly bookedOn: IsoDate; readonly openCents: number },
  /** Its own day tells the account: that of the bank may lie before the chart begins. */
  entry: { readonly id: string; readonly on: IsoDate },
  asked: unknown,
): Promise<string | null> {
  if (asked === undefined || asked === null) {
    return null
  }

  // As much as the transaction, and not only a part of what the booking says.
  const [inTransit] = await tx
    .select({
      cents: sql<string>`coalesce(sum(case when ${journalLines.side} = 'credit' then ${journalLines.amountCents} else -${journalLines.amountCents} end), 0)`,
    })
    .from(journalLines)
    .where(
      and(
        eq(journalLines.entryId, entry.id as never),
        eq(journalLines.account, accountFor(chart, 'transit', entry.on).number),
      ),
    )
  const lines =
    Number(inTransit?.cents ?? 0) !== row.openCents
      ? []
      : cashFor(
          { bookedOn: row.bookedOn, amountCents: row.openCents },
          await cashSince(tx, addDays(row.bookedOn, -10)),
        )

  const line = lines.find((each) => each.id === asKept(asked))

  if (line === undefined) {
    throw new BankRefused(outdated)
  }

  return line.id
}

/**
 * Books a transaction on an account, as a booking by hand: a fee, a tax paid,
 * the rent, money the owner took. With `remember` the business keeps it as a
 * rule, which proposes the same the next time.
 */
export async function bookOnAccount(
  tx: TenantTransaction,
  tenantId: TenantId,
  id: string,
  input: {
    readonly account?: unknown
    readonly text?: unknown
    readonly remember?: unknown
    readonly cashEntryId?: unknown
    readonly openCents?: unknown
  },
): Promise<void> {
  const row = await heldOpen(tx, id, input.openCents)
  const chart = await chosenChartOf(tx)
  const account = typeof input.account === 'string' ? input.account.trim() : ''
  const text = typeof input.text === 'string' ? input.text.trim() : ''

  if (chart === null) {
    throw new BankRefused(noChart)
  }

  if (!/^\d{4,8}$/.test(account) || text === '') {
    throw new BankRefused('Es fehlt das Konto oder ein Text, wofür gebucht wird.')
  }

  const bookedOn = await firstOpenDayFrom(tx, chart, row.bookedOn)
  const bank = accountFor(chart, 'bank', bookedOn).number

  if (account === bank) {
    throw new BankRefused('Das Gegenkonto ist nicht die Bank selbst.')
  }

  const amountCents = Math.abs(row.openCents)
  const incoming = row.openCents > 0

  try {
    const entry = await book(tx, {
      tenantId,
      chart,
      draft: {
        kind: 'manual',
        bookedOn,
        documentDate: row.bookedOn,
        text,
        lines: [
          { account: bank, side: incoming ? 'debit' : 'credit', amountCents, taxKey: null },
          { account, side: incoming ? 'credit' : 'debit', amountCents, taxKey: null },
        ],
      },
    })

    // Asked after the booking, which waits for everybody who books in this
    // business: of two who settle one line at the same moment, one is told.
    const cashEntryId = await cashSettledBy(
      tx,
      chart,
      row,
      { id: entry.id, on: bookedOn },
      input.cashEntryId,
    )

    await link(tx, tenantId, row.id, row.openCents, { journalEntryId: entry.id, cashEntryId }, true)
  } catch (error) {
    if (error instanceof BookingRefused) {
      throw new BankRefused(error.message)
    }

    throw error
  }

  // An empty text is refused as a short one is: a rule was asked for.
  if (input.remember !== undefined && input.remember !== null) {
    const contains = typeof input.remember === 'string' ? input.remember.trim() : ''

    // Counted as the database does, whatever the characters.
    const long = [...contains].length

    if (long < 3 || long > 100) {
      throw new BankRefused('Woran die Regel den Umsatz erkennt, hat 3 bis 100 Zeichen.')
    }

    const direction = incoming ? 'in' : 'out'
    const [added] = await tx
      .insert(bankRules)
      .values({ tenantId, contains, direction, account, text })
      .onConflictDoNothing()
      .returning({ id: bankRules.id })

    // There already, in capitals or not: what was said last holds.
    if (added === undefined) {
      await tx
        .update(bankRules)
        .set({ contains, account, text })
        .where(
          and(
            eq(bankRules.direction, direction),
            sql`lower(${bankRules.contains}) = lower(${contains})`,
          ),
        )
    }
  }
}

/**
 * Puts a transaction to what is booked already, so that it is not booked
 * twice: to one booking, or to several that are together as much as it.
 */
export async function linkRecorded(
  tx: TenantTransaction,
  tenantId: TenantId,
  id: string,
  input: {
    readonly kind?: unknown
    readonly ids?: unknown
    readonly cashEntryId?: unknown
    readonly openCents?: unknown
  },
  today: IsoDate,
): Promise<void> {
  const row = await heldOpen(tx, id, input.openCents)
  const chart = await chosenChartOf(tx)

  if (chart === null) {
    throw new BankRefused(noChart)
  }

  const asked = new Set(
    Array.isArray(input.ids) ? (input.ids as readonly unknown[]).map(asKept) : [],
  )
  const found = (await recordedSince(tx, addDays(row.bookedOn, -30), chart, today)).filter(
    (each) => each.kind === input.kind && asked.has(each.id),
  )

  // Each of them there still, and together what is open. Of bookings by hand
  // only one: it has the line of the cash book it settles with it.
  if (
    found.length !== asked.size ||
    (input.kind === 'entry' && asked.size > 1) ||
    found.reduce((sum, each) => sum + each.amountCents, 0) !== row.openCents
  ) {
    throw new BankRefused(outdated)
  }

  for (const each of found) {
    await link(
      tx,
      tenantId,
      row.id,
      each.amountCents,
      each.kind === 'payment'
        ? { paymentId: each.id }
        : each.kind === 'refund'
          ? { allocationId: each.id }
          : each.kind === 'incoming_payment'
            ? { incomingPaymentId: each.id }
            : {
                journalEntryId: each.id,
                cashEntryId: await cashSettledBy(tx, chart, row, each, input.cashEntryId),
              },
      false,
    ).catch((error: unknown) => {
      // `unique_violation`: somebody put it to another transaction at the same moment.
      throw databaseCode(error) === '23505' ? new BankRefused(settledElsewhere) : error
    })
  }
}

/** Lets go of what was only put to a transaction. What the transaction made is reversed where it stands. */
export async function unlink(
  tx: TenantTransaction,
  tenantId: TenantId,
  id: string,
  linkId: string,
): Promise<void> {
  // First of all what everybody locks who writes in this business: somebody who
  // records the payment anew has it and takes the link along (`carryRefundLink`),
  // and with the link gone from here first each would wait for the other.
  await lockFileNaming(tx, tenantId)

  const link = isUuid(id)
    ? (await linksOf(tx, [id])).get(id.toLowerCase())?.find((each) => each.id === asKept(linkId))
    : undefined

  // Open again, the transaction would tell whom its link does not name (Art. 18 DSGVO).
  if (link?.hidden === true) {
    throw new BankRefused(
      'Diese Zuordnung gehört zu einem gesperrten oder gelöschten Kunden und bleibt bestehen.',
    )
  }

  // Only what was found above, and so nothing hidden, however the ids are written.
  const gone =
    link === undefined
      ? []
      : await tx
          .delete(bankLinks)
          .where(and(eq(bankLinks.id, link.id as never), eq(bankLinks.made, false)))
          .returning({ id: bankLinks.id })

  if (gone.length === 0) {
    throw new BankRefused('Lösen lässt sich nur, was vorher schon gebucht war.')
  }
}

/** Marks a transaction that books nothing, or takes the mark back. */
export async function setIgnored(
  tx: TenantTransaction,
  id: string,
  ignored: boolean,
): Promise<void> {
  if (ignored) {
    const row = await heldOpen(tx, id)

    if (row.openCents !== row.amountCents) {
      throw new BankRefused('Von diesem Umsatz ist schon etwas gebucht.')
    }
  }

  const changed = isUuid(id)
    ? await tx
        .update(bankTransactions)
        .set({ ignored })
        .where(eq(bankTransactions.id, id as never))
        .returning({ id: bankTransactions.id })
    : []

  if (changed.length === 0) {
    throw new BankRefused('Diesen Umsatz gibt es nicht.')
  }
}

export async function removeRule(
  tx: TenantTransaction,
  tenantId: TenantId,
  id: string,
): Promise<void> {
  if (isUuid(id)) {
    // Before the rule itself, as who says it anew holds both the same way.
    await lockFileNaming(tx, tenantId)
    await tx.delete(bankRules).where(eq(bankRules.id, id as never))
  }
}

export async function renameAccount(
  tx: TenantTransaction,
  id: string,
  name: unknown,
): Promise<void> {
  const typed = typeof name === 'string' ? name.trim() : ''

  // Characters, as the database counts them.
  if (typed === '' || [...typed].length > 100) {
    throw new BankRefused('Ein Konto hat einen Namen mit bis zu 100 Zeichen.')
  }

  const changed = isUuid(id)
    ? await tx
        .update(bankAccounts)
        .set({ name: typed })
        .where(eq(bankAccounts.id, id as never))
        .returning({ id: bankAccounts.id })
    : []

  if (changed.length === 0) {
    throw new BankRefused('Dieses Konto gibt es nicht.')
  }
}
