import { addDays, type IsoDate, type TenantId } from '@opengewerk/domain'
import { type Database, SecretKey } from '@opengewerk/platform-server'

import { keepBankPin } from '../bank/fetching/access.js'
import type { BankFetching } from '../bank/fetching/fetch.js'
import type { CamtEntry } from '../bank/test-camt.js'
import { bankAccesses } from '../database/schema/bank.js'
import { practiceBankCode } from './practice-bank/messages.js'
import { practiceIban, practiceLogin } from './practice-bank/practice-bank.js'
import { previewUser } from './preview-database.js'
import { PreviewRefused } from './refuse-production.js'

/**
 * Fetching transactions from a bank in the preview (#1461), from the practice
 * bank next to it and from no other. Without `PREVIEW_BANK_URL` the preview
 * has none of it, like an installation.
 */

/**
 * What the preview seals with, a key of its own, because a preview database
 * is nobody's and has no SESSION_SECRET to keep.
 */
export const previewKey = SecretKey.from('opengewerk preview, sealed for this machine only')

/** The PIN the practice bank takes unless told otherwise. Made up, as everything about it. */
const practicePin = 'probe-4711'

/**
 * The address of the practice bank, or null without one. On this machine
 * only: what answers there is told the login without HTTPS.
 */
export function previewBankUrl(environment: NodeJS.ProcessEnv = process.env): string | null {
  const wanted = environment['PREVIEW_BANK_URL']?.trim()

  if (!wanted) {
    return null
  }

  const url = URL.canParse(wanted) ? new URL(wanted) : null

  if (url?.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username !== '') {
    throw new PreviewRefused(
      'PREVIEW_BANK_URL muss die Übungsbank auf diesem Rechner sein, zum Beispiel ' +
        '"http://127.0.0.1:55642/".',
    )
  }

  return url.toString()
}

/** What the server is handed in for it: that one address and no other. */
export function previewBank(url: string): BankFetching {
  return {
    // No registered number. A real bank would not know it.
    productId: 'OPENGEWERK-UEBUNG',
    addressProblem: (address) =>
      address === url ? null : 'Die Vorschau ruft nur von der Übungsbank ab.',
  }
}

/**
 * The transactions the practice bank has: five to fetch, one before the first
 * day and one that is noted only. An invoice or a bill whose amount is in the
 * statement of the sample data already is paid there and not once more.
 */
export function practiceEntries(
  today: IsoDate,
  invoices: readonly { number: string; customerName: string; openCents: number }[],
  bills: readonly { number: string; supplierName: string; openCents: number }[],
  /** The amounts of the transactions the bank page has by now. */
  paid: readonly number[],
): { readonly documents: readonly (readonly CamtEntry[])[]; readonly noted: readonly CamtEntry[] } {
  const on = (daysAgo: number) => addDays(today, -daysAgo)
  const proposed: CamtEntry[] = [
    ...invoices
      .filter(({ openCents }) => !paid.includes(openCents))
      .slice(0, 2)
      .map((invoice, index) => ({
        on: on(1 + index),
        cents: invoice.openCents,
        name: invoice.customerName,
        purpose: `Rechnung ${invoice.number}`,
      })),
    ...bills
      .filter(({ openCents }) => !paid.includes(-openCents))
      .slice(0, 1)
      .map((bill) => ({
        on: on(3),
        cents: -bill.openCents,
        name: bill.supplierName,
        purpose: `RG ${bill.number}`,
      })),
    { on: on(14), cents: -250, purpose: 'Kontoführung, Entgelt für die Karte' },
  ]
  const without: CamtEntry[] = [
    { on: on(5), cents: -4_900, name: 'Parkhaus am Markt', purpose: 'Stellplatz' },
    { on: on(6), cents: 12_000, name: 'Erika Beispiel', purpose: 'Vielen Dank' },
    { on: on(7), cents: -3_150, name: 'Blumen Beispiel', purpose: 'Strauß' },
    { on: on(8), cents: -1_999, name: 'Bürobedarf Beispiel', purpose: 'Papier' },
  ]

  return {
    documents: [
      [
        ...proposed,
        ...without.slice(0, 5 - proposed.length),
        { on: on(20), cents: -7_700, name: 'Zu früh', purpose: 'Vor dem ersten Tag' },
      ],
    ],
    noted: [{ on: on(0), cents: -5_000, name: 'Vorgemerkt', purpose: 'Noch nicht gebucht' }],
  }
}

/** Gives the business its access to the practice bank, and the bank its transactions. */
export async function plantBankAccess(
  database: Database,
  tenantId: TenantId,
  base: string,
  url: string,
  today: IsoDate,
): Promise<void> {
  const read = async <Answer>(path: string): Promise<Answer> => {
    const response = await fetch(new URL(path, base))

    if (!response.ok) {
      throw new Error(`The sample data broke at GET ${path}: ${String(response.status)}`)
    }

    return (await response.json()) as Answer
  }
  const { invoices } = await read<{
    invoices: { number: string; customerName: string; openCents: number }[]
  }>('/payments/open-items')
  const owed = await read<
    { number: string; supplierName: string; openCents: number; creditNote: boolean }[]
  >('/incoming-invoices/proposal')
  const { transactions } = await read<{ transactions: { amountCents: number }[] }>(
    '/bank?show=all&page=0',
  )
  const entries = practiceEntries(
    today,
    invoices,
    owed.filter((each) => !each.creditNote),
    transactions.map(({ amountCents }) => amountCents),
  )
  const taken = await fetch(new URL('/practice/entries', url), {
    method: 'PUT',
    body: JSON.stringify(entries),
  }).catch(() => null)

  if (taken?.status !== 204) {
    throw new PreviewRefused(`Unter ${url} antwortet keine Übungsbank.`)
  }

  // Under the right the routes for it take, which the change log has a word for.
  const identity = { tenantId, userId: previewUser.id, reason: 'journal.write' }

  await database.forTenant(identity, async (tx) => {
    await tx.insert(bankAccesses).values({
      tenantId,
      bankName: 'Übungsbank',
      iban: practiceIban,
      url,
      bankCode: practiceBankCode,
      login: practiceLogin,
      startDay: addDays(today, -14),
    })
    await keepBankPin(tx, previewKey, tenantId, practicePin)
  })
}
