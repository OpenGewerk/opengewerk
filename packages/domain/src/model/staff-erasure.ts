import type { IsoDate, RuleSet } from '@opengewerk/platform-domain'

import { retentionOf } from './retention.js'

/**
 * When what the business holds about the people who work for it falls due
 * under the deletion concept (#846, decided on 04.11.2026). Three kinds, each
 * from a period in the rule package `retention`:
 *
 * - a sickness, a year after its last day (`sickness_records`): a health
 *   datum (Art. 9 GDPR) goes once the integration management and the
 *   continued pay no longer need it;
 * - the time and leave of one year of one person, eight years after the end of
 *   the year, or of the later year its last record was entered or corrected in
 *   (`payroll_records`): the time is a paper of the payroll where the
 *   pay goes by the hour, and the leave of a year and what it was entitled to
 *   go with the time of the same year;
 * - the file of somebody who left, three years after the end of the year they
 *   left (`personnel_files`), when the claims from the employment are time
 *   barred. Their name stays as an empty file for as long as a year of theirs
 *   is still kept, so that the time belongs to somebody.
 */

/** The first day a sickness that ended on a day may go. */
export function sicknessErasureDueOn(lastDay: IsoDate, today: IsoDate, rules: RuleSet): IsoDate {
  return retentionOf('sickness_records', lastDay, today, rules).mayGoOn
}

/**
 * The first day the time and leave of a year may go. The two years of the
 * minimum wage and working time acts lie well inside the eight of the payroll,
 * and the database keeps the shorter bound on every record of time as well
 * (migration 0036).
 *
 * Counted from the end of the year, or of the later year in which the last of
 * its records was entered (opengewerk#1033): a paper of the bookkeeping is
 * kept from the end of the year it came into being (§ 147 Abs. 4 AO), and the
 * last days of December are often entered in January, a correction months
 * after. An earlier year of entry, such as leave entered ahead, changes
 * nothing.
 */
export function staffYearErasureDueOn(
  year: number,
  today: IsoDate,
  rules: RuleSet,
  lastEntered: number = year,
): IsoDate {
  const counted = Math.max(year, lastEntered)

  return retentionOf('payroll_records', `${String(counted)}-12-31` as IsoDate, today, rules).mayGoOn
}

/** The first day the file of somebody who left on a day may go. */
export function personErasureDueOn(leftOn: IsoDate, today: IsoDate, rules: RuleSet): IsoDate {
  return retentionOf('personnel_files', leftOn, today, rules).mayGoOn
}

/**
 * What keeps the file of somebody who left although it is due: an access to
 * this business that has not ended. The data of an account go only after its
 * last day (`removeAccountData` in the foundation), and a person who can still
 * sign in has not left in the sense that matters here. And overtime paid out,
 * or put right, that the payroll has not heard of yet (#348): with the file
 * goes the number it would go out under, and no month after it could go out.
 * And work after the last day entered for them (#1381): the day is most likely
 * a slip, and the file could not be put right once it is gone.
 */
export const personHolds = ['access_open', 'payout_waiting', 'worked_after'] as const

export type PersonHold = (typeof personHolds)[number]

const personHoldWords: Readonly<Record<PersonHold, string>> = {
  access_open: 'Ihr Zugang hat keinen letzten Tag, der vorbei ist.',
  payout_waiting: 'Eine Auszahlung von Überstunden ist noch nicht an die Lohnabrechnung übergeben.',
  worked_after:
    'Nach dem eingetragenen letzten Tag stehen noch Arbeitszeiten oder Lohnzeilen. Bitte den letzten Tag in der Akte prüfen.',
}

/** What the office reads about a hold, as the reason a file is not deleted. */
export function personHoldSentence(hold: PersonHold): string {
  return personHoldWords[hold]
}
