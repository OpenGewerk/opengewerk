import { addDays, type IsoDate, type RuleSet } from '@opengewerk/platform-domain'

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
 * the same invoice asked for it already.
 */
export function flatSumOf(
  rules: RuleSet,
  debtor: DebtorKind,
  defaultOn: IsoDate | null,
  askedBefore: boolean,
): number {
  if (debtor !== 'business' || defaultOn === null || askedBefore) {
    return 0
  }

  return rules.valueAt('late_payment.flat_fee', 'cents', defaultOn)
}
