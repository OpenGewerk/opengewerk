import type { IsoDate } from '@opengewerk/platform-domain'

import { accountFor, type AccountPurpose, type Chart } from '../chart/chart.js'
import type { CashReceiptTax } from '../model/cash-book.js'
import { type JournalEntryDraft, type JournalLine, journalTextLength } from './journal.js'

/**
 * How the lines of the cash book (#336) book into the journal of #321, for
 * the kinds that book on their own. An invoice paid in cash books as the
 * payment it is (`receiptPosting` on the cash account), and money from a
 * technician as its payment on money in transit plus the line here that moves
 * it into the cash.
 *
 * A booking names neither customer nor person: it is never changed or
 * removed, and a name in it would outlast an erasure. What the line was for
 * stands in the cash book.
 */

/** The kinds of line that book on their own, with what they book. */
export type CashPosting =
  | {
      readonly kind: 'receipt'
      readonly tax: CashReceiptTax
      /** The rate of the tax on the day, in basis points: 1900 for 19 %. Ignored without tax. */
      readonly basisPoints: number
    }
  | { readonly kind: 'contribution' | 'withdrawal' | 'from_bank' | 'to_bank' | 'handover' }

const postedText: Readonly<Record<CashPosting['kind'], string>> = {
  receipt: 'Bareinnahme',
  contribution: 'Einlage in die Kasse',
  withdrawal: 'Entnahme aus der Kasse',
  from_bank: 'Abhebung von der Bank',
  to_bank: 'Einzahlung auf die Bank',
  handover: 'Bargeld vom Monteur',
}

/**
 * The tax in a gross amount at a rate, rounded to the cent: what remains is
 * the revenue, so that the two add up to what was taken.
 */
export function taxInGross(grossCents: number, basisPoints: number): number {
  return Math.round((grossCents * basisPoints) / (10_000 + basisPoints))
}

/** The booking of a line, on a day, with the line's number in its text. */
export function cashPosting(
  chart: Chart,
  line: {
    readonly posting: CashPosting
    readonly bookedOn: IsoDate
    readonly on: IsoDate
    readonly number: number
    readonly amountCents: number
  },
): JournalEntryDraft {
  const account = (purpose: AccountPurpose) => accountFor(chart, purpose, line.bookedOn).number
  const cash = account('cash')
  const amount = line.amountCents
  const balance = new Map<string, number>()
  const add = (number: string, cents: number) => {
    balance.set(number, (balance.get(number) ?? 0) + cents)
  }

  switch (line.posting.kind) {
    case 'receipt': {
      add(cash, amount)

      const { tax, basisPoints } = line.posting

      if (tax === 'small_business') {
        add(account('revenue_small_business'), -amount)
      } else if (tax === 'tax_free') {
        add(account('revenue_tax_free'), -amount)
      } else {
        const vat = taxInGross(amount, basisPoints)

        add(account(tax === 'standard' ? 'revenue_standard' : 'revenue_reduced'), -(amount - vat))
        add(account(tax === 'standard' ? 'output_vat_standard' : 'output_vat_reduced'), -vat)
      }

      break
    }
    case 'contribution':
      add(cash, amount)
      add(account('private_contributions'), -amount)
      break
    case 'withdrawal':
      add(account('private_withdrawals'), amount)
      add(cash, -amount)
      break
    case 'from_bank':
    case 'handover':
      add(cash, amount)
      add(account('transit'), -amount)
      break
    case 'to_bank':
      add(account('transit'), amount)
      add(cash, -amount)
      break
  }

  const lines: JournalLine[] = [...balance.entries()]
    .filter(([, cents]) => cents !== 0)
    .map(([number, cents]) => ({
      account: number,
      side: cents > 0 ? 'debit' : 'credit',
      amountCents: Math.abs(cents),
      taxKey: null,
    }))
  const text = `Kassenbuch ${String(line.number)}: ${postedText[line.posting.kind]}`

  return {
    kind: 'regular',
    bookedOn: line.bookedOn,
    documentDate: line.on,
    text: [...text].slice(0, journalTextLength).join(''),
    lines,
  }
}
