import type { DocumentLine, LineKind, LineUnit } from '../model/document-line.js'
import { quantityFactor } from '../model/document-line.js'
import type { TaxTreatment } from '../model/document.js'
import { taxNotes } from '../model/document.js'
import type { IsoDate } from '@opengewerk/platform-domain'
import type { RuleSet } from '@opengewerk/platform-domain'
import { RuleError, withoutNegativeZero } from '@opengewerk/platform-domain'
import type { TaxedAmount, VatRate } from './tax.js'
import { vatOn } from './tax.js'

/** What a line needs for its own total, and nothing more. */
export interface Priceable {
  readonly quantityMilli: number
  readonly unitPriceCents: number
  /** How many units the price is for (#456). Left out, it is one. */
  readonly priceBase?: number
}

/**
 * Quantity times unit price, divided by the price unit, in whole cents.
 * Divided once, at the end, so that 300 pieces at 3,50 euros per 100 are
 * exactly 10,50 euros and not three times a rounded cent.
 *
 * Rounded the way `applyRate` rounds, half away from zero, and for the same
 * reason: a credit note mirrors the invoice it corrects instead of drifting a
 * cent away from it. The two roundings have to agree, or a cancellation stops
 * cancelling.
 *
 * This is the one place the figure is worked out. The database holds the same
 * arithmetic in a check constraint, so a row that disagrees cannot be written,
 * and a test compares the two against the same cases.
 */
export function lineNetCents(line: Priceable): number {
  const exact = line.quantityMilli * line.unitPriceCents
  const divisor = quantityFactor * (line.priceBase ?? 1)

  return withoutNegativeZero(Math.sign(exact) * Math.round(Math.abs(exact) / divisor))
}

/** One rate on a document, with everything that falls under it. */
export interface RateTotal extends TaxedAmount {
  readonly rate: VatRate
}

export interface DocumentTotals {
  readonly netCents: number
  readonly taxCents: number
  readonly grossCents: number
  /**
   * One entry per rate that actually occurs, in a fixed order. A document can
   * carry more than one, and the tax has to be shown per rate: an invoice with
   * labour at nineteen and a reduced item at seven owes two figures, not one.
   *
   * Empty when no tax is shown at all, which is not the same as an entry of
   * zero. Section 19 and section 13b mean there is no tax to state, and a line
   * reading "0,00 EUR Umsatzsteuer" says something different and wrong.
   */
  readonly byRate: readonly RateTotal[]
  /** The sentence the document has to carry, or nothing under standard tax. */
  readonly taxNote: string | null
}

/**
 * What a document adds up to, by the rates of the day its work was done.
 *
 * A change of section 12 UStG applies to supplies carried out from the day it
 * comes into force (section 27 (1) sentence 1 UStG), so the rate is the one of
 * the day of the supply: the day of the maintenance a recurring invoice pays
 * for where it names one (#1037), else the end of its period, its only day,
 * or, where nobody entered one, the date of the document (`supplyDateOf`, the
 * same day the e-invoice asks about). Until #1017 it was the date of the
 * document, and work finished in June 2020 and invoiced in July came out at
 * sixteen percent instead of nineteen. Not today either, which is the whole point of the
 * engine: an invoice for work of the second half of 2020 is still one at
 * sixteen percent in 2030. Nothing here reads a clock.
 *
 * The order of operations matters and is the one German invoicing uses: the
 * lines of a rate are added up first, then the tax is worked out once on that
 * sum. Taxing each line and adding the tax afterwards gives a different figure
 * on about one invoice in three, because every line rounds on its own.
 *
 * A title among the lines is left out. Its amount is zero anyway, but it
 * carries the default rate like every line, and counted it would open a tax
 * group of its own: "19 % on 0,00 euros" on a document whose positions are
 * all taxed at another rate. A line without a kind is a position, which is
 * what every line was before titles existed.
 */
export function totalsFor(
  rules: RuleSet,
  lines: readonly (Pick<DocumentLine, 'netCents' | 'vatRate'> & { readonly kind?: LineKind })[],
  document: {
    readonly documentDate: IsoDate
    readonly serviceFrom: IsoDate | null
    readonly serviceUntil: IsoDate | null
    /** The day of the maintenance a recurring invoice names (#1037), which comes first. */
    readonly supplyOn?: IsoDate | null
    readonly taxTreatment: TaxTreatment
  },
): DocumentTotals {
  const positions = lines.filter((line) => line.kind !== 'title')
  // The rule of `supplyDateOf` in e-invoice.ts, written out here because that
  // module builds on this one.
  const suppliedOn =
    document.supplyOn ?? document.serviceUntil ?? document.serviceFrom ?? document.documentDate
  const netCents = withoutNegativeZero(positions.reduce((sum, line) => sum + line.netCents, 0))

  if (document.taxTreatment !== 'standard') {
    // No tax, and no entry saying zero. What the document owes instead is the
    // sentence, and that is not decoration: without it the invoice is wrong.
    return {
      netCents,
      taxCents: 0,
      grossCents: netCents,
      byRate: [],
      taxNote: taxNotes[document.taxTreatment],
    }
  }

  const netByRate = new Map<VatRate, number>()

  for (const line of positions) {
    netByRate.set(line.vatRate, (netByRate.get(line.vatRate) ?? 0) + line.netCents)
  }

  const byRate: RateTotal[] = []

  // Sorted, so that two runs over the same document produce the same document.
  // A Map keeps insertion order, which would make the block depend on which
  // line somebody typed first.
  for (const rate of [...netByRate.keys()].sort()) {
    const taxed = vatOn(rules, { netCents: netByRate.get(rate) ?? 0, rate }, suppliedOn)

    byRate.push({ rate, ...taxed })
  }

  const taxCents = withoutNegativeZero(byRate.reduce((sum, entry) => sum + entry.taxCents, 0))

  return {
    netCents,
    taxCents,
    grossCents: withoutNegativeZero(netCents + taxCents),
    byRate,
    taxNote: taxNotes.standard,
  }
}

/** How far the tax of a correction may lie off its net times its rate, in cents (#1250). */
const maxDriftCents = 50

/** What the invoice a Rechnungskorrektur corrects still asks for at a rate, net and tax. */
export interface RateLeft {
  readonly rate: VatRate
  readonly netCents: number
  readonly taxCents: number
}

/**
 * The totals of a Rechnungskorrektur reckoned against what its invoice still
 * asks for (#1250): at each rate it lessens, the tax it takes back is what is
 * left of the tax there less the tax on the net left after it, rounded as the
 * invoice rounds. So the tax left is always the tax on the net left, and one
 * that takes back all of a rate takes back all its tax, however earlier ones
 * rounded. On its own each correction rounds its tax by itself, and two that
 * together take back everything could take back a cent more than was charged.
 * The tax of a rate then differs from its net times the rate by a cent or two,
 * which the rules of the e-invoice allow (BR-CO-17); never by more than
 * `maxDriftCents`.
 *
 * A rate the invoice no longer has, or one the correction would take below
 * nought, stays as the lines reckon it: issuing refuses it anyway.
 */
export function correctionTotals(
  rules: RuleSet,
  totals: DocumentTotals,
  left: readonly RateLeft[],
  suppliedOn: IsoDate,
): DocumentTotals {
  const byRate = totals.byRate.map((entry) => {
    const there = left.find((rate) => rate.rate === entry.rate)
    const after = (there?.netCents ?? 0) + entry.netCents

    if (there === undefined || entry.netCents >= 0 || after < 0) {
      return entry
    }

    const taxAfter = vatOn(rules, { netCents: after, rate: entry.rate }, suppliedOn).taxCents
    // Never more tax than nought: where earlier corrections, rounded each by
    // itself, or a cash discount left less tax than the tax on the net left, a
    // correction gives none back, it takes none. And never more than half a
    // euro off its net times its rate, well within the tolerance of BR-CO-17
    // (under one unit), however far earlier ones drifted: what is more goes
    // back with the next.
    const reckoned = Math.min(
      Math.max(taxAfter - there.taxCents, entry.taxCents - maxDriftCents),
      entry.taxCents + maxDriftCents,
    )
    // And never more than is left of the tax there. Where that would put it
    // more than half a euro off, the lines reckon it, and issuing refuses
    // what takes back more than is left, as before: no e-invoice outside
    // BR-CO-17 comes out of it.
    const bounded = Math.max(Math.min(reckoned, 0), -Math.max(there.taxCents, 0))

    if (Math.abs(bounded - entry.taxCents) > maxDriftCents) {
      return entry
    }

    const taxCents = withoutNegativeZero(bounded)

    return { ...entry, taxCents, grossCents: withoutNegativeZero(entry.netCents + taxCents) }
  })
  const taxCents = withoutNegativeZero(byRate.reduce((sum, entry) => sum + entry.taxCents, 0))

  return {
    ...totals,
    taxCents,
    grossCents: withoutNegativeZero(totals.netCents + taxCents),
    byRate,
  }
}

/**
 * What a document asks to be paid: its totals, less what the progress
 * invoices before it billed. The same figures as the totals for every document
 * that deducts nothing, which is nearly all of them.
 */
export interface BilledAmount {
  readonly netCents: number
  readonly taxCents: number
  readonly grossCents: number
  /** Per rate, in the same fixed order as the totals. */
  readonly byRate: readonly RateTotal[]
}

/** An earlier invoice taken off this one, as far as the arithmetic needs it. */
export interface Deducted {
  readonly number: string
  readonly taxTreatment: TaxTreatment
  readonly billed: BilledAmount
  /**
   * What came in on it, when that is what is taken off (#189): the final
   * invoice deducts the amounts received, section 14 (5) UStG. Null where the
   * billed amount is taken off, which a progress invoice does with the ones
   * before it, and every final invoice issued before payments were recorded.
   */
  readonly received?: BilledAmount | null
  /**
   * The cash discount granted on it (#1226), which a final invoice takes off
   * beside what came in. Null or left out where none was granted.
   */
  readonly discounted?: BilledAmount | null
}

/**
 * What a deduction takes off: the amount received where it is known, and the
 * cash discount granted on it (#1226), else the one billed.
 */
export function deductedPart(deduction: Deducted): BilledAmount {
  if (deduction.received === undefined || deduction.received === null) {
    return deduction.billed
  }

  return deduction.discounted
    ? addedAmounts(deduction.received, deduction.discounted)
    : deduction.received
}

/** Two amounts split by rate, added rate by rate. */
export function addedAmounts(first: BilledAmount, second: BilledAmount): BilledAmount {
  const byRate = new Map(first.byRate.map((entry) => [entry.rate, entry]))

  for (const entry of second.byRate) {
    const there = byRate.get(entry.rate)

    byRate.set(
      entry.rate,
      there === undefined
        ? entry
        : {
            ...there,
            netCents: there.netCents + entry.netCents,
            taxCents: there.taxCents + entry.taxCents,
            grossCents: there.grossCents + entry.grossCents,
          },
    )
  }

  return {
    netCents: first.netCents + second.netCents,
    taxCents: first.taxCents + second.taxCents,
    grossCents: first.grossCents + second.grossCents,
    byRate: [...byRate.values()].sort((a, b) => a.rate.localeCompare(b.rate)),
  }
}

/**
 * The part of an invoice that a payment of this many cents covers, split the
 * way the invoice is (#189).
 *
 * Section 14 (5) UStG takes off the partial amounts received and the tax on
 * them, so a payment is a gross amount that has to be divided into net and
 * tax, rate by rate. Shared out in the proportion of the gross amounts per
 * rate, and within a rate in the proportion of its net to its gross, each
 * rounded to the cent; the last rate takes what rounding left over, so the
 * parts add up to the payment exactly. A payment of the whole amount gives
 * back the invoice's own figures to the cent, and one of nothing gives zero.
 */
export function receivedShare(billed: BilledAmount, receivedGrossCents: number): BilledAmount {
  if (receivedGrossCents === billed.grossCents) {
    return billed
  }

  if (billed.byRate.length === 0 || billed.grossCents === 0) {
    // Nothing to divide by rate: under section 19 there is no tax, and the
    // whole payment is the net amount.
    const share = billed.grossCents === 0 ? 0 : receivedGrossCents / billed.grossCents
    const netCents = withoutNegativeZero(Math.round(billed.netCents * share))

    return {
      netCents,
      taxCents: withoutNegativeZero(receivedGrossCents - netCents),
      grossCents: receivedGrossCents,
      byRate: [],
    }
  }

  let left = receivedGrossCents
  const byRate = billed.byRate.map((entry, index) => {
    const last = index === billed.byRate.length - 1
    const grossCents = last
      ? left
      : Math.round((receivedGrossCents * entry.grossCents) / billed.grossCents)

    left -= grossCents

    const netCents =
      entry.grossCents === 0
        ? grossCents
        : Math.round((grossCents * entry.netCents) / entry.grossCents)

    return {
      ...entry,
      netCents: withoutNegativeZero(netCents),
      taxCents: withoutNegativeZero(grossCents - netCents),
      grossCents: withoutNegativeZero(grossCents),
    }
  })

  const netCents = byRate.reduce((sum, entry) => sum + entry.netCents, 0)
  const taxCents = byRate.reduce((sum, entry) => sum + entry.taxCents, 0)

  return {
    netCents: withoutNegativeZero(netCents),
    taxCents: withoutNegativeZero(taxCents),
    grossCents: receivedGrossCents,
    byRate,
  }
}

/** The totals of a document that deducts nothing, as the amount it bills. */
export function billedOf(totals: DocumentTotals): BilledAmount {
  return {
    netCents: totals.netCents,
    taxCents: totals.taxCents,
    grossCents: totals.grossCents,
    byRate: totals.byRate,
  }
}

/**
 * What a document bills once the progress invoices before it have been taken
 * off: section 4.2, the total progress less what was billed so far.
 *
 * Taken off as they were printed, net and tax per rate, and never worked out
 * again. That is what makes the chain add up to the cent: every progress
 * invoice bills the difference between its own total and what the ones before
 * it said, so the final invoice ends exactly at the total of the work, however
 * each of them rounded.
 *
 * Section 14 (5) UStG asks for something narrower of a final invoice: the
 * partial amounts received before the work was done, and the tax on them.
 * Since #189 a final invoice takes off what came in on each progress invoice,
 * `received`, as the office recorded it, and since #1226 the cash discount
 * granted on it beside that (`deductedPart`); a progress invoice still open is then
 * part of what the final invoice asks for, which is where it belongs, because
 * after the final invoice it cannot be claimed on its own. A progress invoice
 * takes off what the ones before it billed, as section 4.2 of the concept
 * writes the cumulative progress invoice.
 *
 * A rate is matched by its name and not by its figure. Should the rate change
 * between a progress invoice and the final one, the final invoice taxes the
 * whole work at the rate of its own date and deducts the tax that was stated
 * before, which is how a change of rate is settled. The figure printed for the
 * rate is the document's own.
 *
 * The treatment has to be the same throughout. A progress invoice with tax and
 * a final invoice under section 19 cannot be subtracted from each other without
 * producing a negative tax nobody owes, so that is refused with the number of
 * the invoice that does not fit.
 */
export function billedAfter(
  totals: DocumentTotals,
  deductions: readonly Deducted[],
  taxTreatment: TaxTreatment,
): BilledAmount {
  const odd = deductions.find((deduction) => deduction.taxTreatment !== taxTreatment)

  if (odd) {
    throw new RuleError(
      `Die Abschlagsrechnung ${odd.number} ist anders besteuert als diese Rechnung. Beide ` +
        'gehen nur mit demselben Steuerfall ineinander auf.',
    )
  }

  if (deductions.length === 0) {
    return billedOf(totals)
  }

  const perRate = new Map<VatRate, { basisPoints: number; netCents: number; taxCents: number }>()

  for (const entry of totals.byRate) {
    perRate.set(entry.rate, {
      basisPoints: entry.basisPoints,
      netCents: entry.netCents,
      taxCents: entry.taxCents,
    })
  }

  for (const deduction of deductions) {
    for (const entry of deductedPart(deduction).byRate) {
      const current = perRate.get(entry.rate) ?? {
        basisPoints: entry.basisPoints,
        netCents: 0,
        taxCents: 0,
      }

      perRate.set(entry.rate, {
        basisPoints: current.basisPoints,
        netCents: current.netCents - entry.netCents,
        taxCents: current.taxCents - entry.taxCents,
      })
    }
  }

  const byRate: RateTotal[] = [...perRate.keys()].sort().map((rate) => {
    const entry = perRate.get(rate) ?? { basisPoints: 0, netCents: 0, taxCents: 0 }

    return {
      rate,
      basisPoints: entry.basisPoints,
      netCents: withoutNegativeZero(entry.netCents),
      taxCents: withoutNegativeZero(entry.taxCents),
      grossCents: withoutNegativeZero(entry.netCents + entry.taxCents),
    }
  })

  const netCents = withoutNegativeZero(
    deductions.reduce(
      (rest, deduction) => rest - deductedPart(deduction).netCents,
      totals.netCents,
    ),
  )
  const taxCents = withoutNegativeZero(
    deductions.reduce(
      (rest, deduction) => rest - deductedPart(deduction).taxCents,
      totals.taxCents,
    ),
  )

  return { netCents, taxCents, grossCents: withoutNegativeZero(netCents + taxCents), byRate }
}

/** What the two sides say about how a document should be taxed. */
export interface TaxSituation {
  /** The customer receives construction work under section 13b UStG. */
  readonly customerIsConstructionServiceRecipient: boolean
  /** The business claims section 19 for itself, a tenant parameter. */
  readonly businessClaimsSmallBusiness: boolean
}

/**
 * The treatment a document should carry, given the customer and the business.
 *
 * The order is not a preference, it is the law. Section 19 is a statement
 * about the issuer and applies to everything they invoice; where no tax is
 * owed in the first place there is none to reverse, so section 13b has nothing
 * to shift. A small business invoicing a construction firm still writes the
 * section 19 sentence and not the section 13b one.
 *
 * The answer is a proposal, not a verdict. It is written onto the document
 * when it is created and can be corrected while the document is a draft,
 * because the two flags do not know every case: a repair below the threshold
 * of section 13b is still a repair, and somebody has to be able to say so.
 */
export function treatmentFor(situation: TaxSituation): TaxTreatment {
  if (situation.businessClaimsSmallBusiness) {
    return 'small_business'
  }

  if (situation.customerIsConstructionServiceRecipient) {
    return 'reverse_charge'
  }

  return 'standard'
}

/**
 * The units a quantity comparison may put side by side.
 *
 * Only the same unit compares. It exists as a function rather than an equality
 * so that the one exception has a place to live: a lump sum is never compared,
 * because "1 Pauschale" against "1 Pauschale" says nothing about whether the
 * same work was done.
 */
export function comparableQuantities(delivered: LineUnit, ordered: LineUnit): boolean {
  return delivered === ordered && delivered !== 'flat_rate'
}
