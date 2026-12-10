import { addDays, type IsoDate, type RuleSet } from '@opengewerk/platform-domain'

import type { DunningContent } from '../model/document-content.js'
import type { BilledAmount } from './invoice.js'
import { type DebtorKind, lateInterestOn } from './payment.js'

/**
 * The Mahnwesen of #328, as figures: when an invoice is in default and what
 * the default costs. Decided by Moritz on 07.12.2026: default begins under
 * section 286 BGB, with a reminder (subsection 1), else 30 days after the due
 * day and the receipt of the invoice (subsection 3), towards a consumer only
 * where the invoice pointed that out, which every invoice to a consumer does
 * from #328 on. Every level of the office's, the friendly
 * Zahlungserinnerung included, is a reminder in the sense of the law: it asks
 * for the money clearly.
 *
 * What the business does not know it does not assume. An invoice whose
 * receipt is unknown, because it did not go out by mail from OpenGewerk, falls
 * into default with the first reminder only, never earlier than the law has
 * it.
 */

/** What is known about one overdue invoice, for when its default began. */
export interface DefaultFacts {
  readonly dueOn: IsoDate
  /** The day the customer got the invoice, or null where it is not known. */
  readonly receivedOn: IsoDate | null
  readonly debtor: DebtorKind
  /** Whether the invoice pointed out the 30 days (section 286 (3) sentence 1 BGB). */
  readonly notedThirtyDays: boolean
  /** The day the first reminder of it reached the customer, or null before one. */
  readonly firstReminderOn: IsoDate | null
}

/**
 * The day the invoice fell into default, or null while it is not. The
 * earlier of the first reminder and the 30 days, where those apply.
 */
export function defaultFrom(rules: RuleSet, facts: DefaultFacts): IsoDate | null {
  const thirtyDays =
    facts.receivedOn !== null && (facts.debtor === 'business' || facts.notedThirtyDays)
      ? addDays(
          facts.dueOn > facts.receivedOn ? facts.dueOn : facts.receivedOn,
          rules.valueAt('payment.default_after_days', 'days', facts.dueOn),
        )
      : null
  const candidates = [thirtyDays, facts.firstReminderOn].filter(
    (day): day is IsoDate => day !== null,
  )

  return candidates.length === 0 ? null : candidates.reduce((a, b) => (a < b ? a : b))
}

const dayMs = 24 * 60 * 60 * 1000

function daysFrom(from: IsoDate, to: IsoDate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs)
}

/** The first day of the next half year, when the Bundesbank sets the base rate anew. */
function nextHalfYear(day: IsoDate): IsoDate {
  const year = Number(day.slice(0, 4))

  return (
    day < `${String(year)}-07-01` ? `${String(year)}-07-01` : `${String(year + 1)}-01-01`
  ) as IsoDate
}

/** The default interest on one invoice up to a day. */
export interface DunnedInterest {
  /** The first day that bears interest, the day after default began (section 187 (1) BGB). */
  readonly fromDay: IsoDate | null
  readonly days: number
  readonly interestCents: number
  /** The rate of the last part, base rate plus premium, in basis points. */
  readonly basisPoints: number
}

/**
 * The default interest on what is open of an invoice from the day after its
 * default began up to and including `until`, split at each half year so that
 * every part bears the base rate of its own half year (section 247 BGB). None
 * while it is not in default.
 */
export function interestUntil(
  rules: RuleSet,
  owed: { readonly principalCents: number; readonly debtor: DebtorKind },
  defaultOn: IsoDate | null,
  until: IsoDate,
): DunnedInterest {
  if (defaultOn === null || defaultOn >= until || owed.principalCents <= 0) {
    return { fromDay: null, days: 0, interestCents: 0, basisPoints: 0 }
  }

  const fromDay = addDays(defaultOn, 1)
  let day = fromDay
  let interestCents = 0
  let basisPoints = 0

  // Up to and including `until`: the part ends the day before the next one starts.
  const end = addDays(until, 1)

  while (day < end) {
    const next = nextHalfYear(day)
    const stop = next < end ? next : end
    const part = lateInterestOn(
      rules,
      { principalCents: owed.principalCents, days: daysFrom(day, stop), debtor: owed.debtor },
      day,
    )

    interestCents += part.interestCents
    basisPoints = part.basisPoints
    day = stop
  }

  return { fromDay, days: daysFrom(fromDay, end), interestCents, basisPoints }
}

/**
 * The flat sum of section 288 (5) BGB, once per claim towards a business in
 * default, by the rules of the day the default began. Nothing towards a
 * consumer, nothing before default, and nothing where an earlier reminder of
 * the same invoice asked for it already. The fees earlier reminders of the
 * invoice asked for are credited against it (sentence 3): together they come
 * to the flat sum, never to more.
 */
export function flatSumOf(
  rules: RuleSet,
  debtor: DebtorKind,
  defaultOn: IsoDate | null,
  askedBefore: boolean,
  feesBefore = 0,
): number {
  if (debtor !== 'business' || defaultOn === null || askedBefore) {
    return 0
  }

  return Math.max(0, rules.valueAt('late_payment.flat_fee', 'cents', defaultOn) - feesBefore)
}

/** One overdue invoice as a reminder finds it (#328). */
export interface DunnedInvoiceFacts extends Omit<DefaultFacts, 'debtor'> {
  readonly number: string
  readonly documentDate: IsoDate
  readonly openCents: number
  /** Whether an earlier reminder of it asked for the flat sum already. */
  readonly flatSumAskedBefore: boolean
  /** The fees earlier reminders that named it asked for, credited against the flat sum. */
  readonly feesAskedBefore: number
  /**
   * The date of the last reminder of it issued before, which asked for the
   * interest up to that day, or null before one. A reminder asks only for the
   * interest since: the earlier ones are claims of their own and stay open.
   */
  readonly interestAskedUntil: IsoDate | null
}

/** The level a reminder is written at, as the business set it. */
export interface DunningLevelFacts {
  readonly position: number
  readonly name: string
  readonly feeConsumerCents: number
  readonly feeBusinessCents: number
}

/**
 * What a reminder asks for on a day (#328): each invoice with what is open of
 * it and its default interest up to that day, the fee of the level towards a
 * consumer or a business, and the flat sum where a business is in default and
 * no earlier reminder of the invoice asked for it. An invoice that falls into
 * default only with this very reminder bears no interest yet; the reminder
 * begins its default. The interest runs from the later of the default and the
 * last reminder of the invoice, which asked for it up to its own date.
 *
 * Towards a business in default the fee of the level goes into the flat sum:
 * the flat sum is credited against the costs of pursuing the claim (section
 * 288 (5) sentence 3 BGB), and a reminder is such a cost. So the reminder
 * asks for no fee once one of its invoices is in default, whether it asks for
 * the flat sum itself or an earlier one did. That asks for less than the law
 * allows where the fees of a claim come to more than the flat sum, never for
 * more.
 */
export function dunningOf(
  rules: RuleSet,
  reminder: {
    readonly level: DunningLevelFacts
    readonly on: IsoDate
    readonly payUntil: IsoDate
    readonly debtor: DebtorKind
    readonly invoices: readonly DunnedInvoiceFacts[]
  },
): DunningContent {
  const invoices = reminder.invoices.map((invoice) => {
    const since = defaultFrom(rules, { ...invoice, debtor: reminder.debtor })
    const counted = since !== null && since < reminder.on ? since : null
    const from =
      counted !== null &&
      invoice.interestAskedUntil !== null &&
      invoice.interestAskedUntil > counted
        ? invoice.interestAskedUntil
        : counted
    const interest = interestUntil(
      rules,
      { principalCents: invoice.openCents, debtor: reminder.debtor },
      from,
      reminder.on,
    )
    const flatSumCents = flatSumOf(
      rules,
      reminder.debtor,
      counted,
      invoice.flatSumAskedBefore,
      invoice.feesAskedBefore,
    )

    return {
      content: {
        number: invoice.number,
        documentDate: invoice.documentDate,
        dueOn: invoice.dueOn,
        openCents: invoice.openCents,
        defaultSince: counted,
        defaultBy:
          counted === null
            ? null
            : invoice.firstReminderOn !== null && counted === invoice.firstReminderOn
              ? 'reminder'
              : 'thirty_days',
        interestDays: interest.days,
        basisPoints: interest.basisPoints,
        interestCents: interest.interestCents,
        flatSumCents,
      },
    }
  })
  const feeCents =
    reminder.debtor === 'business'
      ? invoices.some((each) => each.content.defaultSince !== null)
        ? 0
        : reminder.level.feeBusinessCents
      : reminder.level.feeConsumerCents
  const interestCents = invoices.reduce((sum, each) => sum + each.content.interestCents, 0)
  // Once per claim, and a reminder of one customer asks for each of his.
  const flatSumCents = invoices.reduce((sum, each) => sum + each.content.flatSumCents, 0)
  const owed = invoices.reduce((sum, each) => sum + each.content.openCents, 0)

  return {
    levelPosition: reminder.level.position,
    levelName: reminder.level.name,
    payUntil: reminder.payUntil,
    invoices: invoices.map((each) => each.content),
    feeCents,
    interestCents,
    flatSumCents,
    openCents: owed + feeCents + interestCents + flatSumCents,
  }
}

/** What a reminder itself asks for, the claim on top of the invoices: no VAT, no rate. */
export function dunningClaimOf(dunning: DunningContent): BilledAmount {
  const cents = dunning.feeCents + dunning.interestCents + dunning.flatSumCents

  return { netCents: cents, taxCents: 0, grossCents: cents, byRate: [] }
}
