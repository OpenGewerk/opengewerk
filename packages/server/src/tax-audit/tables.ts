import {
  type AuditPeriod,
  type AuditRow,
  type AuditTableKey,
  cashEntryKindLabels,
  type Chart,
  type DocumentKind,
  documentKindLabel,
  invoiceKinds,
  type IsoDate,
  journalEntryKindLabels,
  journalSideLabels,
  shippedAccountOn,
} from '@opengewerk/domain'
import {
  incomingInvoiceStateLabels,
  incomingRatesOn,
  type IncomingTax,
  incomingTaxLabel,
} from '@opengewerk/domain/incoming-invoice'
import { type TenantTransaction } from '@opengewerk/platform-server'
import { type SQL, sql } from 'drizzle-orm'

import { openAmounts } from '../payments/payments.js'
import { openPayables } from '../purchase/incoming-invoices.js'

/**
 * The rows of the tables an audit sees (#345), read from the books for the
 * days of the audit. Everything that has to be kept is in them, also what
 * was cancelled, and a customer restricted on a request for deletion as well:
 * the law asks for the data access, and Art. 18 (2) DSGVO leaves it.
 *
 * A booking counts by the day it is booked on. A document is in it by its own
 * date and by its booking: work of December invoiced in January is booked in
 * December, and the booking names an invoice that has to be there as well. A
 * payment is in it by the day the money moved, by its bookings and by the day
 * it was cancelled, which can be in the year after. Money can be for an invoice of an
 * earlier year, which is in no table here: its row says number and day itself.
 */

const day = (column: SQL) => sql`to_char(${column}, 'YYYY-MM-DD')`
/** The day a row was written, on the clock of the business. */
const writtenOn = (column: SQL) => day(sql`${column} at time zone 'Europe/Berlin'`)
/** What is booked as a document: the invoices, and a reminder with its fee and interest (#328). */
const bookedKinds = sql.raw(
  [...invoiceKinds, 'dunning_notice', 'dunning_cancellation'].map((kind) => `'${kind}'`).join(', '),
)

/**
 * Whether the booking `e` is one of the days of an audit: by the day it is
 * booked on. What was booked straight from the bank is so by the day of the
 * bank as well, on which it counts in the statement of income: a fee of
 * December is in the journal only in January where December was closed by
 * then. Reversed, it counts there in no year.
 */
const entryOf = ({ from, until }: AuditPeriod) => sql`(
  e.booked_on between ${from} and ${until}
  or (e.kind = 'manual' and e.document_date between ${from} and ${until}
      and not exists (select 1 from journal_entries b
                       where b.tenant_id = e.tenant_id and b.reverses_id = e.id)))`

/** Whether the document `d` is one of the days of an audit. */
const documentOf = ({ from, until }: AuditPeriod) => sql`(
  d.deleted_at is null and d.number is not null and d.kind in (${bookedKinds})
  and (d.document_date between ${from} and ${until}
       or exists (select 1 from journal_entries e
                   where e.tenant_id = d.tenant_id and e.document_id = d.id
                     and e.booked_on between ${from} and ${until})))`

/** Whether the incoming invoice `i` is, by its date, its booking or what cancels it. */
const incomingOf = ({ from, until }: AuditPeriod) => sql`(
  i.issued_on between ${from} and ${until}
  or exists (select 1 from journal_entries e
              where e.tenant_id = i.tenant_id and e.booked_on between ${from} and ${until}
                and (e.id in (i.journal_entry_id, i.own_tax_entry_id, i.service_tax_entry_id)
                     or e.reverses_id in (i.journal_entry_id, i.own_tax_entry_id, i.service_tax_entry_id))))`

/** Whether the payment `p` of a customer is, by its day, one of its bookings or its reversal. */
const paymentOf = ({ from, until }: AuditPeriod) => sql`(
  p.received_on between ${from} and ${until}
  or p.reversed_on between ${from} and ${until}
  or exists (select 1 from journal_entries e
              where e.tenant_id = p.tenant_id and e.payment_id = p.id
                and e.booked_on between ${from} and ${until}))`

/** Whether the payment `p` to a supplier is. */
const incomingPaymentOf = ({ from, until }: AuditPeriod) => sql`(
  p.paid_on between ${from} and ${until}
  or ${writtenOn(sql`p.cancelled_at`)} between ${from} and ${until}
  or exists (select 1 from journal_entries e
              where e.tenant_id = p.tenant_id and e.booked_on between ${from} and ${until}
                and (e.id = p.journal_entry_id or e.reverses_id = p.journal_entry_id)))`

const street = (of: string) =>
  sql.raw(`nullif(concat_ws(' ', ${of}.street, ${of}.house_number), '')`)

const labelled = (labels: Readonly<Record<string, string>>, value: unknown): string =>
  labels[String(value)] ?? String(value)

async function read(tx: TenantTransaction, query: SQL): Promise<AuditRow[]> {
  const { rows } = await tx.execute<Record<string, string | number | null>>(query)

  return rows
}

/** Cents out of `bigint` and `sum` come as text: whole numbers again. */
function inCents(rows: readonly AuditRow[], ...columns: readonly string[]): AuditRow[] {
  return rows.map((row) => ({
    ...row,
    ...Object.fromEntries(
      columns.map((column) => [column, row[column] === null ? null : Number(row[column])]),
    ),
  }))
}

const readers: Readonly<
  Record<AuditTableKey, (tx: TenantTransaction, period: AuditPeriod) => Promise<AuditRow[]>>
> = {
  async journal(tx, period) {
    const rows = await read(
      tx,
      sql`select e.year || '-' || e.number as entry, l.position,
                 ${day(sql`e.booked_on`)} as "bookedOn", ${day(sql`e.document_date`)} as "documentDate",
                 e.kind, e.text, l.account, l.side, l.amount_cents as amount, l.tax_key as "taxKey",
                 d.number as document, r.year || '-' || r.number as reverses,
                 ${writtenOn(sql`e.created_at`)} as "writtenOn"
            from journal_entries e
            join journal_lines l on l.tenant_id = e.tenant_id and l.entry_id = e.id
            left join documents d on d.tenant_id = e.tenant_id and d.id = e.document_id
            left join journal_entries r on r.tenant_id = e.tenant_id and r.id = e.reverses_id
           where ${entryOf(period)}
           order by e.year, e.number, l.position`,
    )

    return inCents(rows, 'amount').map((row) => ({
      ...row,
      kind: labelled(journalEntryKindLabels, row['kind']),
      side: labelled(journalSideLabels, row['side']),
    }))
  },

  async accounts(tx, period) {
    const { from, until } = period
    // The sums are those of the books, whatever else the journal shows.
    const booked = sql`e.booked_on between ${from} and ${until}`
    const rows = await read(
      tx,
      sql`select l.account, e.chart, max(o.name) as own, ${day(sql`max(coalesce(r.booked_on, e.booked_on))`)} as "lastOn",
                 coalesce(sum(l.amount_cents) filter (where l.side = 'debit' and ${booked}), 0) as debit,
                 coalesce(sum(l.amount_cents) filter (where l.side = 'credit' and ${booked}), 0) as credit
            from journal_entries e
            join journal_lines l on l.tenant_id = e.tenant_id and l.entry_id = e.id
            -- A reversal takes the accounts of the day it takes back, also where they are gone.
            left join journal_entries r on r.tenant_id = e.tenant_id and r.id = e.reverses_id
            left join own_accounts o
              on o.tenant_id = e.tenant_id and o.chart = e.chart and o.number = l.account
           where ${entryOf(period)}
           group by l.account, e.chart
           order by l.account`,
    )

    return inCents(rows, 'debit', 'credit').map(({ own, lastOn, ...row }) => ({
      ...row,
      // An account can be gone at the end of the audit and not yet there at its beginning.
      name:
        shippedAccountOn(row['chart'] as Chart, String(row['account']), lastOn as IsoDate)?.name ??
        shippedAccountOn(row['chart'] as Chart, String(row['account']), until)?.name ??
        shippedAccountOn(row['chart'] as Chart, String(row['account']), from)?.name ??
        own ??
        null,
      chart: String(row['chart']).toUpperCase(),
    }))
  },

  async invoices(tx, period) {
    // What a final invoice is booked with: the whole work less what its
    // progress invoices billed, paid or not. `billed` takes off what came in,
    // and the first documents, from before deductions, ask for the whole.
    const own = (cents: 'netCents' | 'taxCents') =>
      sql`(s.content -> 'totals' ->> ${cents})::bigint - coalesce(
            (select sum((taken.deduction -> 'billed' ->> ${cents})::bigint)
               from jsonb_array_elements(s.content -> 'deductions') as taken (deduction)), 0)`
    const rows = await read(
      tx,
      sql`select d.number, d.kind, ${day(sql`d.document_date`)} as "documentDate",
                 d.customer_id as customer, s.content -> 'recipient' ->> 'name' as "customerName",
                 (s.content -> 'totals' ->> 'netCents')::bigint as net,
                 (s.content -> 'totals' ->> 'taxCents')::bigint as tax,
                 (s.content -> 'totals' ->> 'grossCents')::bigint as gross,
                 ${own('netCents')} as "ownNet", ${own('taxCents')} as "ownTax",
                 coalesce(s.content -> 'billed', s.content -> 'totals') ->> 'grossCents' as billed,
                 p.number as follows
            from documents d
            join document_snapshots s on s.tenant_id = d.tenant_id and s.document_id = d.id
            left join documents p
              on p.tenant_id = d.tenant_id and p.id = d.predecessor_document_id
                 and p.kind in (${bookedKinds})
           where ${documentOf(period)}
           order by d.document_date, d.number`,
    )

    return inCents(rows, 'net', 'tax', 'gross', 'ownNet', 'ownTax', 'billed').map((row) => ({
      ...row,
      kind: documentKindLabel[row['kind'] as DocumentKind],
    }))
  },

  async incoming_invoices(tx, period) {
    const signed = (column: string) =>
      sql.raw(`case when i.credit_note then -i.${column} else i.${column} end`)
    const rows = await read(
      tx,
      sql`select i.id, i.number, i.supplier_id as supplier, s.name as "supplierName",
                 case when i.credit_note then 'Gutschrift' else 'Rechnung' end as kind,
                 ${day(sql`i.issued_on`)} as "issuedOn", ${day(sql`i.supplied_on`)} as "suppliedOn",
                 ${day(sql`i.received_on`)} as "receivedOn", ${day(sql`i.due_on`)} as "dueOn",
                 ${signed('net_cents')} as net, ${signed('tax_cents')} as tax,
                 ${signed('gross_cents')} as gross, i.state, i.reason,
                 b.year || '-' || b.number as entry,
                 (select string_agg(t.year || '-' || t.number, ', ' order by t.year, t.number)
                    from journal_entries t
                   where t.tenant_id = i.tenant_id
                     and t.id in (i.own_tax_entry_id, i.service_tax_entry_id)) as "taxEntry"
            from incoming_invoices i
            join suppliers s on s.tenant_id = i.tenant_id and s.id = i.supplier_id
            left join journal_entries b on b.tenant_id = i.tenant_id and b.id = i.journal_entry_id
           where ${incomingOf(period)}
           order by i.issued_on, i.number, i.id`,
    )

    return inCents(rows, 'net', 'tax', 'gross').map((row) => ({
      ...row,
      state: labelled(incomingInvoiceStateLabels, row['state']),
    }))
  },

  async incoming_positions(tx, period) {
    const rows = await read(
      tx,
      sql`select p.invoice_id as invoice, p.position, p.account, p.tax as "taxRate",
                 ${day(sql`coalesce(i.supplied_on, i.issued_on)`)} as "taxDay",
                 case when i.credit_note then -p.net_cents else p.net_cents end as net,
                 case when i.credit_note then -p.tax_cents else p.tax_cents end as tax
            from incoming_invoice_positions p
            join incoming_invoices i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
           where ${incomingOf(period)}
           order by i.issued_on, i.number, i.id, p.position`,
    )

    // The rate of the day of its supply, which the name in the row does not say.
    return inCents(rows, 'net', 'tax').map(({ taxDay, ...row }) => ({
      ...row,
      taxRate: incomingTaxLabel(row['taxRate'] as IncomingTax, incomingRatesOn(taxDay as IsoDate)),
    }))
  },

  payments: (tx, period) =>
    read(
      tx,
      sql`select p.id, ${day(sql`p.received_on`)} as "receivedOn", p.customer_id as customer,
                 c.name as "customerName", p.amount_cents as amount,
                 case p.account when 'cash' then 'Kasse' when 'bank' then 'Bank' else 'Geldtransit' end as account,
                 ${day(sql`p.reversed_on`)} as "reversedOn"
            from payments p
            join customers c on c.tenant_id = p.tenant_id and c.id = p.customer_id
           where ${paymentOf(period)}
           order by p.received_on, p.created_at, p.id`,
    ),

  allocations: (tx, period) =>
    read(
      tx,
      sql`select a.id, a.payment_id as payment, ${day(sql`p.received_on`)} as "receivedOn",
                 c.name as "customerName", ${day(sql`a.allocated_on`)} as "allocatedOn",
                 case a.kind when 'invoice' then 'Auf eine Rechnung' when 'refund' then 'Zurückgezahlt'
                             when 'claim' then 'Auf eine Forderung'
                             else 'Geändert durch eine Rechnungskorrektur' end as kind,
                 d.number as document, ${day(sql`d.document_date`)} as "documentDate",
                 case when a.kind = 'release' then -a.amount_cents else a.amount_cents end as amount,
                 a.discount_cents as discount,
                 case when a.kind = 'refund' and p.refunds_kept then null
                      else ${day(sql`p.reversed_on`)} end as "reversedOn"
            from payment_allocations a
            join payments p on p.tenant_id = a.tenant_id and p.id = a.payment_id
            join customers c on c.tenant_id = p.tenant_id and c.id = p.customer_id
            left join documents d on d.tenant_id = a.tenant_id and d.id = a.document_id
           where ${paymentOf(period)}
              or a.allocated_on between ${period.from} and ${period.until}
           order by a.allocated_on, a.created_at, a.id`,
    ),

  async incoming_payments(tx, period) {
    const rows = await read(
      tx,
      sql`select p.id, ${day(sql`p.paid_on`)} as "paidOn", p.invoice_id as invoice,
                 i.number, ${day(sql`i.issued_on`)} as "issuedOn",
                 s.name as "supplierName",
                 case when i.credit_note then -p.amount_cents else p.amount_cents end as amount,
                 case when i.credit_note then -p.discount_cents else p.discount_cents end as discount,
                 ${writtenOn(sql`p.cancelled_at`)} as "cancelledOn"
            from incoming_payments p
            join incoming_invoices i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
            join suppliers s on s.tenant_id = i.tenant_id and s.id = i.supplier_id
           where ${incomingPaymentOf(period)}
           order by p.paid_on, p.created_at, p.id`,
    )

    return inCents(rows, 'amount', 'discount')
  },

  async cash_book(tx, { from, until }) {
    const rows = await read(
      tx,
      sql`select c.number, ${day(sql`c."on"`)} as "on", c.kind, c.text, c.amount_cents as amount,
                 ${writtenOn(sql`c.created_at`)} as "writtenOn"
            from cash_entries c
           where c."on" between ${from} and ${until}
           order by c.number`,
    )

    return rows.map((row) => ({ ...row, kind: labelled(cashEntryKindLabels, row['kind']) }))
  },

  async open_items(tx, period) {
    const invoices = await read(
      tx,
      sql`select d.id, d.number, c.name
            from documents d
            join customers c on c.tenant_id = d.tenant_id and c.id = d.customer_id
           where ${documentOf(period)}`,
    )
    const incoming = await read(
      tx,
      sql`select i.id from incoming_invoices i where ${incomingOf(period)}`,
    )
    const ours = new Map(invoices.map((row) => [String(row['id']), row]))
    const theirs = new Set(incoming.map((row) => String(row['id'])))

    return [
      ...(await openAmounts(tx, { withRestricted: true })).flatMap((open) => {
        const named = ours.get(open.documentId)

        return named === undefined
          ? []
          : [
              {
                side: 'Kunde',
                id: open.documentId,
                number: named['number'] ?? null,
                name: named['name'] ?? null,
                open: open.billedCents - open.receivedCents,
              },
            ]
      }),
      ...(await openPayables(tx))
        .filter((invoice) => theirs.has(invoice.invoiceId))
        .map((invoice) => ({
          side: 'Lieferant',
          id: invoice.invoiceId,
          number: invoice.number,
          name: invoice.supplierName,
          open: invoice.creditNote ? -invoice.openCents : invoice.openCents,
        })),
    ]
  },

  customers: (tx, period) =>
    read(
      tx,
      sql`select c.id, c.name, ${street('c')} as street, c.postal_code as "postalCode", c.city, c.country,
                 c.vat_id as "vatId"
            from customers c
           where exists (select 1 from documents d where d.customer_id = c.id and ${documentOf(period)})
              or exists (select 1 from payments p where p.customer_id = c.id and ${paymentOf(period)})
           order by c.name, c.id`,
    ),

  suppliers: (tx, period) =>
    read(
      tx,
      sql`select s.id, s.name, ${street('s')} as street, s.postal_code as "postalCode", s.city, s.country,
                 s.customer_number as "customerNumber"
            from suppliers s
           where exists (select 1 from incoming_invoices i
                          where i.supplier_id = s.id and ${incomingOf(period)})
           order by s.name, s.id`,
    ),
}

/** The rows of a table in the days of an audit. */
export function auditRows(
  tx: TenantTransaction,
  table: AuditTableKey,
  period: AuditPeriod,
): Promise<AuditRow[]> {
  return readers[table](tx, period)
}
