import { addDays, type IsoDate } from '@opengewerk/platform-domain'

import { daysBetween } from './appointment.js'

/**
 * Matching what a bank account shows with what the business has open (#333,
 * Feature-Gliederung 4.8): for each transaction proposals with the reason they
 * are made for, and a person books one of them with a click. Nothing is
 * guessed: a proposal goes by a number in the text, an amount, a name or a
 * rule of the business, and it says which.
 */

/** A transaction as the bank tells it, below nothing where money went out. */
export interface BankTransaction {
  readonly bookedOn: IsoDate
  readonly amountCents: number
  readonly name: string | null
  readonly purpose: string
}

/** An invoice of a customer that is still open. */
export interface OpenReceivable {
  readonly documentId: string
  readonly number: string
  readonly customerId: string
  readonly customerName: string
  readonly openCents: number
  /** The cash discount it still offers, with its last day. */
  readonly discount: { readonly amountCents: number; readonly lastDay: IsoDate } | null
}

/** An approved invoice of a supplier that is still open, or a credit note of theirs. */
export interface OpenPayable {
  readonly invoiceId: string
  readonly number: string
  readonly supplierId: string
  readonly supplierName: string
  readonly creditNote: boolean
  readonly openCents: number
  /** The discount taken when all of it is paid on a day. */
  readonly discountOn: (day: IsoDate) => number
}

/** Something booked on the bank account already that no transaction belongs to yet. */
export interface RecordedOnBank {
  readonly kind: 'payment' | 'refund' | 'incoming_payment' | 'entry'
  readonly id: string
  readonly on: IsoDate
  /**
   * Recorded anew by a cancellation, on the day of that: the money itself
   * moved before, on this day at the earliest. It adds these days to the ones
   * near the recorded one and takes none of them away: a day typed by hand may
   * be off, that of the payment as well as that of the refund.
   */
  readonly from?: IsoDate
  /** Signed as the transaction: below nothing where money went out. */
  readonly amountCents: number
  readonly label: string
  /** Whose payment it is, as an open item names them, or null for a booking by hand. */
  readonly partner: string | null
  /** Their name, or null where it is not to be used. */
  readonly partnerName: string | null
  /** The invoices it pays. */
  readonly numbers: readonly string[]
}

/** Cash taken to the bank or fetched there, by its line in the cash book. */
export interface CashOnTheWay {
  readonly id: string
  readonly number: number
  readonly on: IsoDate
  readonly amountCents: number
}

/** What the business books a returning transaction on. */
export interface BankRule {
  readonly id: string
  /** A part of the name or the text of the bank, whatever its capitals. */
  readonly contains: string
  readonly direction: 'in' | 'out'
  readonly account: string
  readonly text: string
}

export interface ProposedShare {
  readonly documentId: string
  readonly number: string
  readonly amountCents: number
  readonly discountCents: number
}

export interface ProposedPayment {
  readonly invoiceId: string
  readonly number: string
  readonly amountCents: number
  readonly discountCents: number
}

export type BankProposal =
  | {
      readonly kind: 'recorded'
      readonly recorded: Pick<RecordedOnBank, 'kind' | 'id' | 'label'>
      readonly reason: string
      /** Whether more than the amount and the day speaks for it. */
      readonly exact: boolean
    }
  | {
      readonly kind: 'receivables'
      readonly customerId: string
      readonly customerName: string
      readonly shares: readonly ProposedShare[]
      /** What is left over and becomes credit of the customer. */
      readonly restCents: number
      readonly reason: string
      /** Whether the amount is just what is open, and the number nobody else's as well. */
      readonly exact: boolean
    }
  | {
      readonly kind: 'payables'
      readonly supplierName: string
      readonly payments: readonly ProposedPayment[]
      readonly reason: string
      readonly exact: boolean
    }
  | {
      readonly kind: 'account'
      readonly account: string
      readonly text: string
      /** The line of the cash book it settles, which no other transaction does then. */
      readonly cashEntryId?: string
      readonly reason: string
      readonly exact: true
    }

/** How far a payment somebody entered by hand may lie from the day of the bank. */
const recordedWithinDays = 5

/**
 * What the text of a batch begins with whose parts do not add up to it, for
 * a fee, say: it stays one transaction, of several payers and of none.
 */
export const batchPurpose = 'Sammelbuchung'

const letters = (text: string): string => text.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')

/** A day, "20.11.2026" or "20.11.", and a discount, "3%": nothing a number goes on with. */
const dayOrShare = /(?:\p{N}{1,2}\.\s?\p{N}{1,2}\.|\p{N}+(?:[.,]\p{N}+)?\s?%)/uy

/** With a space on both sides it is a dash. */
const hyphen = /(?:-\s?|\s-)(?=\p{N})/uy

function standsAt(pattern: RegExp, text: string, at: number): boolean {
  pattern.lastIndex = at

  return pattern.test(text)
}

/** A number looked for as a whole, and what it begins with: that is compared sooner than a pattern. */
interface Whole {
  readonly begin: string
  readonly pattern: RegExp
}

/** Those of some numbers that may stand behind a hyphen by themselves. */
const wholeOnes = (numbers: readonly string[]): readonly Whole[] =>
  numbers
    .filter((number) => /^\p{N}/u.test(letters(number)))
    .map((number) => ({
      begin: letters(number).slice(0, 4),
      pattern: new RegExp(`${written(number, [])}(?!\\p{N})`, 'uy'),
    }))

/**
 * Whether a longer number goes on where one ends: with a hyphen and a digit,
 * also where the bank broke its line beside the hyphen. Neither a day, nor a
 * share, nor another of the numbers looked for goes on with this one, unless
 * that one goes on itself: "10042-10043-1" names neither of the two. Looked
 * at where one is found, and not in the pattern of each: a batch may name
 * dozens, and all of them in the pattern of each took seconds.
 */
function goesOn(text: string, end: number, others: readonly Whole[]): boolean {
  const ends = new Set([end])

  // Grows while it is walked: by where each of the others ends that stands there.
  for (const at of ends) {
    if (!standsAt(hyphen, text, at)) {
      return false
    }

    const next = hyphen.lastIndex

    if (standsAt(dayOrShare, text, next)) {
      return false
    }

    // Room for four signs with all that may stand between them.
    const begin = letters(text.slice(next, next + 20))

    for (const other of others) {
      if (begin.startsWith(other.begin) && standsAt(other.pattern, text, next)) {
        ends.add(other.pattern.lastIndex)
      }
    }
  }

  return true
}

/**
 * Whether a text names a number: all of its letters and digits in order, with
 * at most two other characters between them, because a bank breaks its lines
 * where it likes. It is not the beginning or the end of a longer number:
 * "RE-2026-004" stands neither in "RE-2026-0042" nor in "RE-2026-004-1",
 * unless what follows is one of the `others`, which is there by itself.
 */
export function namesNumber(text: string, number: string, others: readonly string[] = []): boolean {
  return mayBeNamed(number) && isNamed(text.toUpperCase(), number, wholeOnes(others))
}

function isNamed(text: string, number: string, others: readonly Whole[]): boolean {
  const pattern = new RegExp(`${written(number, [])}(?!\\p{N})`, 'gu')

  for (let found = pattern.exec(text); found !== null; found = pattern.exec(text)) {
    if (!goesOn(text, pattern.lastIndex, others)) {
      return true
    }

    // Another may begin inside this one: "111-1" stands in "1 111-1" twice.
    const [sign = ' '] = found[0]

    pattern.lastIndex = found.index + sign.length
  }

  return false
}

/** Three digits stand in half the texts of a bank. */
const mayBeNamed = (number: string): boolean => letters(number).length >= 4

/**
 * A number as a bank may write it. Where another one ends inside it, only
 * what the number has there or nothing: "RG88123A" is RG-88123A, and in
 * "RG-88123 A" the RG-88123 may be meant.
 */
function written(number: string, others: readonly string[]): string {
  const own = letters(number)
  const ends = new Set(
    others.map(letters).flatMap((other) => {
      const at = other === '' ? -1 : own.indexOf(other)

      return at < 0 ? [] : [at + other.length]
    }),
  )
  let way = /^\p{N}/u.test(own) ? '(?<![\\p{L}\\p{N}])' : ''
  let place = 0
  let between = ''

  for (const sign of number.toUpperCase()) {
    if (letters(sign) === '') {
      between += sign
      continue
    }

    if (place > 0) {
      way += ends.has(place)
        ? `(?:${between.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')})?`
        : '[^\\p{L}\\p{N}]{0,2}'
    }

    way += sign
    place += sign.length
    between = ''
  }

  return way
}

/** The number of an invoice, and whose series it is of: of the business itself, or of a supplier. */
interface Numbered {
  readonly number: string
  readonly own: boolean
}

/** Whether a number is another one with a word before it: RE-2026-0042 for 2026-0042, and not RA-1234 for A-1234. */
function isWithWord(longer: string, number: string): boolean {
  const [word = ''] = /^\p{L}*/u.exec(letters(longer)) ?? []

  return word !== '' && letters(longer) === word + letters(number)
}

/**
 * Of some numbers those a text means: where one stands inside a longer one,
 * "RG-88123" in "RG-88123A", and the text has the longer one, that one, and
 * the shorter only where it stands a second time. "RG-88123 A" may be either,
 * and both stay. The numbers `known` are none it is asked for, and still what
 * a shorter one may stand in.
 *
 * One of the other side with a word before what is looked for says nothing
 * about that: "RE 2026-0042" to a supplier is their 2026-0042, whether or not
 * the business has an RE-2026-0042.
 */
function meantIn(
  text: string,
  wanted: readonly Numbered[],
  known: readonly Numbered[],
): ReadonlySet<string> {
  let rest = text.toUpperCase()
  const meant = new Set<string>()
  // Every open item for each transaction of a page: a number whose letters do
  // not even stand there one after the other needs no closer look.
  const run = letters(text)
  const there = (each: Numbered) => run.includes(letters(each.number)) && mayBeNamed(each.number)
  const asked = wanted.filter(there)
  const near = [
    ...asked,
    ...known
      .filter(there)
      .filter(
        (each) =>
          !asked.some(({ number, own }) => own !== each.own && isWithWord(each.number, number)),
      ),
  ]
  const numbersOfThem = (some: readonly Numbered[]) => [...new Set(some.map((each) => each.number))]
  const longestFirst = numbersOfThem(near).toSorted(
    (one, other) => letters(other).length - letters(one).length,
  )
  // Behind a hyphen only one of the same side stands by itself: what a customer
  // adds to their number may be the one of a supplier by chance.
  const sides = new Set(asked.map((each) => each.own))
  const others = wholeOnes(numbersOfThem(near.filter((each) => sides.has(each.own))))

  for (const number of longestFirst) {
    // Two of the same letters, RE-1-23 and RE-12-3, nothing tells apart here.
    const twin = [...meant].some((each) => letters(each) === letters(number))

    if (twin || isNamed(rest, number, others)) {
      meant.add(number)
    }

    // Taken out where it stands, also before a word the bank wrote right behind it, and also
    // where a longer one goes on: "RG-88123A-4711" is neither RG-88123A nor RG-88123. More
    // between than a bank breaks a number with, so that none grows together here.
    rest = rest.replace(new RegExp(`${written(number, longestFirst)}(?!\\p{N})`, 'gu'), '    ')
  }

  return new Set(asked.map((each) => each.number).filter((number) => meant.has(number)))
}

const fillers = new Set([
  'GMBH',
  'UG',
  'AG',
  'KG',
  'OHG',
  'GBR',
  'EK',
  'CO',
  'SE',
  'UND',
  'FAMILIE',
  'HERR',
  'FRAU',
  'FIRMA',
])

/** The words of a name as a bank writes them, whose forms know no umlauts. */
const wordsOf = (name: string): string[] =>
  name
    .toUpperCase()
    .replaceAll('Ä', 'AE')
    .replaceAll('Ö', 'OE')
    .replaceAll('Ü', 'UE')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !fillers.has(word))

/** Whether a name of the bank is one of the business's: each word of the shorter is in the longer. */
export function sameName(one: string | null, other: string): boolean {
  const [left, right] = [wordsOf(one ?? ''), wordsOf(other)].toSorted(
    (first, second) => first.length - second.length,
  )

  return (
    left !== undefined &&
    right !== undefined &&
    left.length > 0 &&
    left.every((word) => right.includes(word))
  )
}

/** One open item as the two sides have it in common. */
interface Open {
  readonly key: string
  readonly number: string
  readonly partner: string
  readonly partnerName: string
  readonly openCents: number
  readonly discountCents: number
}

const sumOf = (items: readonly Open[], of: (item: Open) => number) =>
  items.reduce((sum, item) => sum + of(item), 0)

const named = (items: readonly Open[]) => items.map((item) => item.number).join(', ')

/** The open items of one partner a transaction may be for. */
interface Candidate {
  readonly spread: Spread
  readonly reason: string
  /** Whether the text of the bank names their numbers. */
  readonly byNumber: boolean
}

/** Whose a number is the bank names, and what else speaks for them. */
interface Claim {
  readonly numbers: readonly string[]
  readonly partner: string | null
  /** Whether the bank names them, too. */
  readonly byName: boolean
  /** Whether the amount is right. */
  readonly fits: boolean
}

/**
 * Whether a number named, with the right amount, is of this partner: two
 * suppliers may both have an RG-1234. Then the name decides, and the amount
 * where it does not.
 */
function isTheirs(claim: Claim, all: readonly Claim[]): boolean {
  const numbers = new Set(claim.numbers.map(letters))

  return !all.some(
    (other) =>
      other.partner !== claim.partner &&
      other.numbers.some((number) => numbers.has(letters(number))) &&
      (other.byName === claim.byName ? other.fits : other.byName),
  )
}

interface Spread {
  readonly items: readonly (Open & { readonly paid: number; readonly discount: number })[]
  readonly rest: number
  readonly exact: boolean
  readonly how: string
}

/** An amount on open items of one partner: just right, less the discount, or as far as it goes. */
function spreadOver(items: readonly Open[], amount: number): Spread {
  const open = sumOf(items, (item) => item.openCents)

  if (amount === open) {
    return {
      items: items.map((item) => ({ ...item, paid: item.openCents, discount: 0 })),
      rest: 0,
      exact: true,
      how: 'der Betrag stimmt',
    }
  }

  // One with nothing left but its discount takes no money, and no payment names it.
  const less = items.flatMap((item) => {
    const paid = item.openCents - item.discountCents

    return paid > 0 ? [{ ...item, paid, discount: item.discountCents }] : []
  })

  if (less.length > 0 && amount === less.reduce((sum, item) => sum + item.paid, 0)) {
    return {
      items: less,
      rest: 0,
      exact: true,
      how: 'der Betrag stimmt abzüglich Skonto',
    }
  }

  let left = amount
  const filled = items.flatMap((item) => {
    const paid = Math.min(left, item.openCents)

    left -= paid

    return paid > 0 ? [{ ...item, paid, discount: 0 }] : []
  })

  return {
    items: filled,
    rest: left,
    exact: false,
    how: amount < open ? 'es ist weniger als offen' : 'es ist mehr als offen',
  }
}

/**
 * The open items a transaction may be for, each with its reason: those whose
 * number the text names, else those of the one with its name whose amount
 * fits, else the only one with this amount.
 */
function candidates(
  transaction: BankTransaction,
  items: readonly Open[],
  /** Whose numbers the items have. */
  own: boolean,
  /** The numbers of everybody: the longer one may be of somebody else. */
  known: readonly Numbered[],
): Candidate[] {
  const amount = Math.abs(transaction.amountCents)
  const text = `${transaction.purpose} ${transaction.name ?? ''}`
  const meant = meantIn(
    text,
    items.map((item) => ({ number: item.number, own })),
    known,
  )
  const all = items.filter((item) => meant.has(item.number))

  if (all.length > 0) {
    return [...new Set(all.map((item) => item.partner))].map((partner) => {
      const own = all.filter((item) => item.partner === partner)
      const spread = spreadOver(own, amount)

      return {
        spread,
        reason: `${own.length === 1 ? 'Rechnung' : 'Rechnungen'} ${named(own)} im Verwendungszweck, ${spread.how}`,
        byNumber: true,
      }
    })
  }

  const fits = (item: Open) =>
    item.openCents === amount ||
    (item.discountCents > 0 && item.openCents - item.discountCents === amount)
  const byName = items.filter((item) => sameName(transaction.name, item.partnerName))
  const right = byName.filter(fits)

  if (right.length > 0) {
    return right.map((item) => {
      const spread = spreadOver([item], amount)

      return { spread, reason: `Name passt, ${spread.how}`, byNumber: false }
    })
  }

  // All of one partner in one transfer, without a number in it.
  if (byName.length > 1 && new Set(byName.map((item) => item.partner)).size === 1) {
    const spread = spreadOver(byName, amount)

    if (spread.exact) {
      const less = spread.items.some((item) => item.discount > 0)

      return [
        {
          spread,
          reason: `Name passt, der Betrag stimmt mit allem, was offen ist${less ? ', abzüglich Skonto' : ''}`,
          byNumber: false,
        },
      ]
    }
  }

  const alone = items.filter(fits)

  return alone.length === 1
    ? [
        {
          spread: { ...spreadOver(alone, amount), exact: false },
          reason: 'Nur der Betrag passt, bitte prüfen',
          byNumber: false,
        },
      ]
    : []
}

/** What a candidate claims by its numbers: nothing where the bank names none. */
function claimsOf(transaction: BankTransaction, { spread, byNumber }: Candidate): Claim[] {
  const [first] = spread.items

  return first === undefined || !byNumber
    ? []
    : [
        {
          numbers: spread.items.map((item) => item.number),
          partner: first.partner,
          byName: sameName(transaction.name, first.partnerName),
          fits: spread.exact,
        },
      ]
}

const nearby = (on: IsoDate, bookedOn: IsoDate) =>
  on >= addDays(bookedOn, -recordedWithinDays) && on <= addDays(bookedOn, recordedWithinDays)

/** The lines of the cash book a transaction may settle, the one of the nearest day first. */
export function cashFor(
  transaction: Pick<BankTransaction, 'bookedOn' | 'amountCents'>,
  cash: readonly CashOnTheWay[],
): readonly CashOnTheWay[] {
  const away = (line: CashOnTheWay) => Math.abs(daysBetween(line.on, transaction.bookedOn))

  return cash
    .filter(
      (line) =>
        line.amountCents === transaction.amountCents && nearby(line.on, transaction.bookedOn),
    )
    .toSorted((one, other) => away(one) - away(other) || one.number - other.number)
}

/** The numbers a recorded payment is for: a supplier's where one was paid, else those of the business. */
const numbersOf = ({ kind, numbers }: RecordedOnBank): readonly Numbered[] =>
  numbers.map((number) => ({ number, own: kind !== 'incoming_payment' }))

const onItsDay = (each: RecordedOnBank, bookedOn: IsoDate) => nearby(each.on, bookedOn)

/** What is booked already with the amount of a transaction, near its day. */
const recordedNear = (
  { amountCents, bookedOn }: BankTransaction,
  recorded: readonly RecordedOnBank[],
): readonly RecordedOnBank[] =>
  recorded.filter(
    (each) =>
      each.amountCents === amountCents &&
      (onItsDay(each, bookedOn) ||
        (each.from !== undefined && bookedOn >= each.from && bookedOn <= each.on)),
  )

/**
 * How sure it is each of what is booked already near its day. It is that
 * booking for certain only where the bank names its partner or one of its
 * invoices as well: two customers may pay the same amount in one week.
 */
function recordedFor(
  transaction: BankTransaction,
  near: readonly RecordedOnBank[],
  invoices: readonly (Candidate & { readonly partner: string; readonly own: boolean })[],
  /** The numbers of all that is known, whatever its amount. */
  numbers: readonly Numbered[],
  /** Whether an invoice the bank names is of the partner of a booking, and of nobody else. */
  theirs: (each: RecordedOnBank) => boolean,
  /** Whose open invoice it is for certain. */
  sure: ReadonlySet<string>,
  /** Whom the name of the bank fits. */
  named: ReadonlySet<string>,
) {
  const text = `${transaction.purpose} ${transaction.name ?? ''}`
  const fitting = invoices.filter((each) => each.spread.exact)
  const proposed = (
    { kind, id, label }: RecordedOnBank,
    reason: string,
    exact: boolean,
  ): BankProposal => ({ kind: 'recorded', recorded: { kind, id, label }, reason, exact })
  const fits = (each: RecordedOnBank) =>
    onItsDay(each, transaction.bookedOn)
      ? 'Schon gebucht, Betrag und Tag passen'
      : 'Schon gebucht, Betrag passt, durch ein Storno neu erfasst'
  const certain: BankProposal[] = []
  const byHand: BankProposal[] = []
  const unsure: BankProposal[] = []

  if (near.length === 0) {
    return { certain, byHand, unsure }
  }

  // Together with the open ones that fit: the number paid already may stand
  // inside that of the invoice the bank names.
  const meant = meantIn(
    text,
    [
      ...near.flatMap(numbersOf),
      ...fitting.flatMap(({ byNumber, spread, own }) =>
        byNumber ? spread.items.map((item) => ({ number: item.number, own })) : [],
      ),
    ],
    numbers,
  )

  for (const each of near) {
    if (each.partner === null) {
      byHand.push(proposed(each, fits(each), true))
    } else if (each.numbers.some((number) => meant.has(number))) {
      if (theirs(each)) {
        certain.push(proposed(each, fits(each), true))
      } else {
        unsure.push(
          proposed(
            each,
            'Schon gebucht, aber die Rechnungsnummer gibt es mehrfach, bitte prüfen',
            false,
          ),
        )
      }
    } else if (each.numbers.length > 0 && meant.size > 0) {
      // Paid another invoice than the one the bank names.
      unsure.push(proposed(each, 'Schon gebucht für eine andere Rechnung, bitte prüfen', false))
    } else if (sure.has(each.partner) || (named.has(each.partner) && named.size === 1)) {
      certain.push(proposed(each, fits(each), true))
    } else if (named.has(each.partner)) {
      unsure.push(
        proposed(each, 'Schon gebucht, aber der Name passt zu mehreren, bitte prüfen', false),
      )
    } else {
      unsure.push(
        proposed(
          each,
          onItsDay(each, transaction.bookedOn)
            ? 'Schon gebucht, nur Betrag und Tag passen, bitte prüfen'
            : 'Schon gebucht, durch ein Storno neu erfasst, nur der Betrag passt, bitte prüfen',
          false,
        ),
      )
    }
  }

  return { certain, byHand, unsure }
}

export function bankProposals(
  transaction: BankTransaction,
  known: {
    readonly receivables: readonly OpenReceivable[]
    readonly payables: readonly OpenPayable[]
    readonly recorded: readonly RecordedOnBank[]
    readonly cash: readonly CashOnTheWay[]
    readonly rules: readonly BankRule[]
    /** The account of money in transit, where the cash book leaves what goes to the bank. */
    readonly transitAccount: string | null
  },
): BankProposal[] {
  const { bookedOn, amountCents } = transaction
  const inflow = amountCents > 0
  const ofSeveral = transaction.purpose.startsWith(batchPurpose)
  const invoices: (Candidate & {
    readonly partner: string
    /** Whether it is an invoice of the business itself, or one of a supplier. */
    readonly own: boolean
    readonly proposal: Extract<BankProposal, { kind: 'receivables' | 'payables' }>
  })[] = []
  const others: BankProposal[] = []
  const near = recordedNear(transaction, known.recorded)
  const claimOf = (each: RecordedOnBank): Claim => ({
    numbers: each.numbers,
    partner: each.partner,
    byName: each.partnerName !== null && sameName(transaction.name, each.partnerName),
    fits: near.includes(each),
  })
  // Only where the number may stand in the text: to compare the name of each for
  // every transaction of a page would take long where thousands are booked.
  const run = letters(`${transaction.purpose} ${transaction.name ?? ''}`)
  const claims = known.recorded
    .filter((each) => each.numbers.some((number) => run.includes(letters(number))))
    .map(claimOf)
  // Of customers and suppliers alike, open or paid: "RE-7001-B" of the one is not "RE-7001" of the other.
  const numbers: readonly Numbered[] = [
    ...known.receivables.map(({ number }) => ({ number, own: true })),
    ...known.payables.map(({ number }) => ({ number, own: false })),
    ...known.recorded.flatMap(numbersOf),
  ]

  if (inflow) {
    const open = known.receivables.map((item) => ({
      key: item.documentId,
      number: item.number,
      partner: item.customerId,
      partnerName: item.customerName,
      openCents: item.openCents,
      discountCents:
        item.discount !== null && bookedOn <= item.discount.lastDay
          ? Math.min(item.discount.amountCents, item.openCents)
          : 0,
    }))

    for (const candidate of candidates(transaction, open, true, numbers)) {
      const { spread, reason } = candidate
      const [first] = spread.items

      claims.push(...claimsOf(transaction, candidate))

      // The amount of a batch is of several payers: on one of them goes what fits, and nothing else.
      if (first !== undefined && (spread.exact || !ofSeveral)) {
        invoices.push({
          ...candidate,
          partner: first.partner,
          own: true,
          proposal: {
            kind: 'receivables',
            customerId: first.partner,
            customerName: first.partnerName,
            shares: spread.items.map((item) => ({
              documentId: item.key,
              number: item.number,
              amountCents: item.paid,
              discountCents: item.discount,
            })),
            restCents: spread.rest,
            reason,
            exact: spread.exact,
          },
        })
      }
    }
  }

  // A credit note of a supplier comes in, an invoice of theirs goes out.
  const owed = known.payables
    .filter((item) => item.creditNote === inflow)
    .map((item) => ({
      key: item.invoiceId,
      number: item.number,
      partner: item.supplierId,
      partnerName: item.supplierName,
      openCents: item.openCents,
      discountCents: inflow ? 0 : item.discountOn(bookedOn),
    }))

  for (const candidate of candidates(transaction, owed, false, numbers)) {
    const { spread, reason } = candidate
    const [first] = spread.items

    claims.push(...claimsOf(transaction, candidate))

    // More than is open stays nobody's: a supplier has no credit here.
    if (first !== undefined && spread.rest === 0 && (spread.exact || !ofSeveral)) {
      invoices.push({
        ...candidate,
        partner: first.partner,
        own: false,
        proposal: {
          kind: 'payables',
          supplierName: first.partnerName,
          payments: spread.items.map((item) => ({
            invoiceId: item.key,
            number: item.number,
            amountCents: item.paid,
            discountCents: item.discount,
          })),
          reason,
          exact: spread.exact,
        },
      })
    }
  }

  if (known.transitAccount !== null) {
    for (const line of cashFor(transaction, known.cash)) {
      others.push({
        kind: 'account',
        account: known.transitAccount,
        text: inflow ? 'Einzahlung aus der Kasse' : 'Abhebung für die Kasse',
        cashEntryId: line.id,
        reason: `Kassenbuch Nr. ${String(line.number)}, Betrag und Tag passen`,
        exact: true,
      })
    }
  }

  const words = `${transaction.name ?? ''} ${transaction.purpose}`.toUpperCase()

  for (const rule of known.rules) {
    if ((rule.direction === 'in') === inflow && words.includes(rule.contains.toUpperCase())) {
      others.push({
        kind: 'account',
        account: rule.account,
        text: rule.text,
        reason: `Regel „${rule.contains}“`,
        exact: true,
      })
    }
  }

  const byName = invoices.filter((each) => each.spread.exact && !each.byNumber)
  // Of several with that name the name settles nothing, whether their invoice is open or paid.
  const named = new Set([
    ...byName.map(({ partner }) => partner),
    ...near.flatMap(({ partner, partnerName }) =>
      partner !== null && partnerName !== null && sameName(transaction.name, partnerName)
        ? [partner]
        : [],
    ),
  ])
  const looked = invoices.map((each) => {
    const doubt = !each.spread.exact
      ? null
      : !each.byNumber && (byName.length > 1 || named.size > 1)
        ? 'beides bei mehreren'
        : claimsOf(transaction, each).every((claim) => isTheirs(claim, claims))
          ? null
          : 'aber die Nummer gibt es mehrfach'

    return doubt === null
      ? each
      : {
          ...each,
          spread: { ...each.spread, exact: false },
          proposal: {
            ...each.proposal,
            reason: `${each.reason}, ${doubt}, bitte prüfen`,
            exact: false,
          },
        }
  })
  const those = (wanted: (each: Candidate) => boolean) =>
    looked.filter(wanted).map(({ proposal }) => proposal)
  const recorded = recordedFor(
    transaction,
    near,
    invoices,
    numbers,
    (each) => isTheirs(claimOf(each), claims),
    new Set(looked.flatMap(({ partner, spread }) => (spread.exact ? [partner] : []))),
    named,
  )

  // An invoice whose number or partner the bank names, with the amount right,
  // stands before a booking by hand and before cash: beside it, an amount and
  // a day are a guess. What asks for a look comes last.
  return [
    ...recorded.certain,
    ...those(({ spread }) => spread.exact),
    ...recorded.byHand,
    ...others,
    ...those(({ spread, byNumber }) => !spread.exact && byNumber),
    ...recorded.unsure,
    ...those(({ spread, byNumber }) => !spread.exact && !byNumber),
  ]
}
