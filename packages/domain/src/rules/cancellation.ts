import { isCancellable } from '../model/document.js'
import type {
  CorrectionContent,
  DocumentContent,
  IssuerContent,
} from '../model/document-content.js'
import type { IsoDate } from '@opengewerk/platform-domain'
import type { BilledAmount, DocumentTotals } from './invoice.js'
import { RuleError, withoutNegativeZero } from '@opengewerk/platform-domain'

function opposite(value: number): number {
  return withoutNegativeZero(-value)
}

function turnedRound(billed: BilledAmount): BilledAmount {
  return {
    netCents: opposite(billed.netCents),
    taxCents: opposite(billed.taxCents),
    grossCents: opposite(billed.grossCents),
    byRate: billed.byRate.map((entry) => ({
      ...entry,
      netCents: opposite(entry.netCents),
      taxCents: opposite(entry.taxCents),
      grossCents: opposite(entry.grossCents),
    })),
  }
}

function totalsTurnedRound(totals: DocumentTotals): DocumentTotals {
  return { ...turnedRound(totals), taxNote: totals.taxNote }
}

/**
 * The cancellation of an invoice: the same document with every figure turned
 * round, and a note of which invoice it takes back. Leading decision 4 and
 * section 4.2: an issued invoice is never changed and never deleted, it is
 * cancelled, and both stay in the books.
 *
 * Mirrored out of what the invoice froze, and not put together again from its
 * rows. A cancellation has to take back exactly what was billed, to the cent
 * and with the deductions of a cumulative invoice included, and the frozen
 * record is the one statement of that. Worked out again from the lines under
 * today's rules, it could take back a figure that is not the one on the
 * customer's paper.
 *
 * The issuer is the business as it is today, because the cancellation is a
 * document it writes today. The recipient, the site and the time of the work
 * stay the invoice's own: the cancellation is about that invoice, to that
 * person, for that work. The texts around the lines stay behind, they were
 * the letter the invoice was.
 */
export function cancellationOf(
  original: DocumentContent,
  facts: {
    readonly number: string | null
    readonly documentDate: IsoDate
    readonly issuer: IssuerContent
  },
): DocumentContent {
  if (!isCancellable(original.kind) || original.number === null) {
    throw new RuleError('Storniert wird eine festgeschriebene Rechnung, und nichts anderes.')
  }

  const corrects: CorrectionContent = {
    kind: original.kind,
    number: original.number,
    documentDate: original.documentDate,
  }

  return {
    ...original,
    kind: 'cancellation_invoice',
    number: facts.number,
    documentDate: facts.documentDate,
    introText: null,
    closingText: null,
    issuer: facts.issuer,
    lines: original.lines.map((line) => ({
      ...line,
      quantityMilli: opposite(line.quantityMilli),
      netCents: opposite(line.netCents),
    })),
    totals: totalsTurnedRound(original.totals),
    deductions: original.deductions.map((deduction) => ({
      ...deduction,
      billed: turnedRound(deduction.billed),
      received: deduction.received === null ? null : turnedRound(deduction.received),
      // The cash discount granted on it comes back with it (#1226).
      discounted: deduction.discounted ? turnedRound(deduction.discounted) : null,
    })),
    billed: turnedRound(original.billed),
    signature: null,
    corrects,
    // A cancellation gives back what the invoice asked for, it asks for
    // nothing itself, and the due date of the invoice is not one of its own.
    paymentTerm: null,
    transfer: null,
    // And it tells the customer nothing new: whatever went with the invoice
    // went with the invoice.
    instructions: [],
  }
}

/**
 * The cancellation of a reminder of the Mahnwesen (#1261): the reminder's
 * figures with what it asked for on top of its invoices turned round, and a
 * note of which reminder it takes back.
 *
 * Only the claim of the reminder is turned round: its fee, the interest and
 * the flat sum. What the invoices still asked for is theirs, not the
 * reminder's; the cancellation names them, with what was open of each on the
 * day of the reminder, and gives back nothing of it. Like the cancellation of
 * an invoice it is mirrored out of what the reminder froze, it asks for
 * nothing itself, and it tells the customer nothing new.
 */
export function reminderCancellationOf(
  original: DocumentContent,
  facts: {
    readonly number: string | null
    readonly documentDate: IsoDate
    readonly issuer: IssuerContent
  },
): DocumentContent {
  const dunning = original.dunning

  if (original.kind !== 'dunning_notice' || original.number === null || dunning === null) {
    throw new RuleError('Storniert wird hier eine festgeschriebene Mahnung, und nichts anderes.')
  }

  const claim = dunning.feeCents + dunning.interestCents + dunning.flatSumCents

  return {
    ...original,
    kind: 'dunning_cancellation',
    number: facts.number,
    documentDate: facts.documentDate,
    introText: null,
    closingText: null,
    issuer: facts.issuer,
    lines: [],
    totals: totalsTurnedRound(original.totals),
    deductions: [],
    billed: turnedRound(original.billed),
    signature: null,
    corrects: {
      kind: original.kind,
      number: original.number,
      documentDate: original.documentDate,
    },
    paymentTerm: null,
    transfer: null,
    instructions: [],
    dunning: {
      ...dunning,
      invoices: dunning.invoices.map((invoice) => ({
        ...invoice,
        interestCents: opposite(invoice.interestCents),
        flatSumCents: opposite(invoice.flatSumCents),
      })),
      feeCents: opposite(dunning.feeCents),
      interestCents: opposite(dunning.interestCents),
      flatSumCents: opposite(dunning.flatSumCents),
      openCents: opposite(claim),
    },
  }
}
