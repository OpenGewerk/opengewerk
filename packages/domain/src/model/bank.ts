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
  /** Whether it is a reminder itself, open with its fee, its interest and its flat sum. */
  readonly reminder?: boolean
  /** The numbers of the reminders that ask for it: who pays one of them pays this as well (#1466). */
  readonly remindedBy?: readonly string[]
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
  /** The invoices it pays, and the reminder whose fee it pays. */
  readonly numbers: readonly string[]
  /** The numbers of the reminders that ask for them. They tell which payment it is, and are no invoice of it. */
  readonly remindedBy?: readonly string[]
  /** What of it is on each of these invoices, in their order. */
  readonly shares?: readonly number[]
  /** A booking by hand that has all of its money in transit, as cash on its way to the bank does. */
  readonly inTransit?: boolean
}

/** A number of an invoice or another document, and whose it is. */
export interface NumberOfPartner {
  readonly number: string
  /** Whether the business gave it, or a supplier. */
  readonly own: boolean
  readonly partner: string
  /** Whether the business asks for money with it, and how. Without it, it is an order or an offer. */
  readonly kind?: 'invoice' | 'reminder'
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
  /** What is open on the invoice before it, which goes back with the booking: changed since, it is refused. */
  readonly openCents: number
  readonly amountCents: number
  readonly discountCents: number
}

export interface ProposedPayment {
  readonly invoiceId: string
  readonly number: string
  /** As with `ProposedShare`. */
  readonly openCents: number
  readonly amountCents: number
  readonly discountCents: number
}

export type BankProposal =
  | {
      readonly kind: 'recorded'
      readonly recorded: Pick<RecordedOnBank, 'kind' | 'label'> & {
        /** More than one where several bookings of one partner went over the bank together. */
        readonly ids: readonly string[]
        /** As with an account: a booking by hand may be what became of a line of the cash book. */
        readonly cashEntryId?: string
      }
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
      readonly exact: boolean
    }

/** How far a payment somebody entered by hand may lie from the day of the bank. */
const recordedWithinDays = 5

/**
 * What the text of a batch begins with whose parts do not add up to it, for
 * a fee, say: it stays one transaction, of several payers and of none.
 */
export const batchPurpose = 'Sammelbuchung'

const letters = (text: string): string => text.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')

const startsWithDigit = /^\p{N}/u

/** A day, "20.11.2026" or "20.11.", and a discount, "3%": nothing a number goes on with. */
const dayOrShare = /(?:\p{N}{1,2}\.\s?\p{N}{1,2}\.|\p{N}+(?:[.,]\p{N}+)?\s?%)/uy

/** With a space on both sides it is a dash. */
const hyphen = /^(?:-\s?|\s-)$/u

/**
 * The text of a bank by its letters and digits, the signs a number is looked
 * for by. Compared one after the other, and not with a pattern for each number:
 * a page may ask for hundreds of them in fifty texts, and with patterns a few
 * numbers made for it kept the server busy for seconds.
 */
interface Said {
  readonly text: string
  /** The signs alone. */
  readonly run: string
  /** Where in the text each sign stands. */
  readonly at: readonly number[]
  /** What stands between each sign and the one before. */
  readonly before: readonly string[]
  /** From which sign on there are never more than two others between, as where a bank breaks its lines. */
  readonly since: readonly number[]
}

function saidIn(written: string): Said {
  const text = written.toUpperCase()
  const [at, before, since]: [number[], string[], number[]] = [[], [], []]
  let run = ''
  let place = 0
  let between = ''

  for (const sign of text) {
    if (letters(sign) === '') {
      between += sign
    } else {
      since.push([...between].length > 2 ? run.length : (since.at(-1) ?? 0))
      at.push(place)
      before.push(between)

      // One beyond the first plane of Unicode counts as two, here as in the string.
      if (sign.length > 1) {
        since.push(since.at(-1) ?? 0)
        at.push(place + 1)
        before.push('')
      }

      run += sign
      between = ''
    }

    place += sign.length
  }

  return { text, run, at, before, since }
}

/** A number as it is looked for. */
interface Sought {
  /** Its letters and digits. */
  readonly signs: string
  /** What it has between each of them and the one before. */
  readonly before: readonly string[]
  /** Whether that is more than two others somewhere, as in "RG-88123 / 2". */
  readonly wide: boolean
}

function soughtOf(number: string): Sought {
  // A bank writes several spaces as one.
  const { run, before, since } = saidIn(number.replace(/\s+/gu, ' '))

  return { signs: run, before, wide: (since.at(-1) ?? 0) > 0 }
}

/** What two of the same number have in common: "RG-88123 / 2" is not RG-88123 + 2. */
const keyOf = (number: string, { signs, wide }: Sought): string =>
  wide ? number.toUpperCase().replace(/\s+/gu, ' ') : signs

/** What stands where a number was taken out: no sign, so that none begins or ends inside it. */
const taken = ' '

/** Whether a number stands at a sign, and is neither the beginning nor the end of a longer one. */
function standsAt({ run, before, since }: Said, start: number, number: Sought): boolean {
  const { signs } = number
  const end = start + signs.length
  const joined = (place: number) => before[place] === '' && run[place - 1] !== taken

  return (
    run.startsWith(signs, start) &&
    ((since[end - 1] ?? end) <= start ||
      // More than two others, too, where the number is written with them itself.
      (number.wide &&
        before
          .slice(start + 1, end)
          .every(
            (between, at) => [...between].length <= 2 || between === number.before[at + 1],
          ))) &&
    !(start > 0 && joined(start) && startsWithDigit.test(signs)) &&
    !(joined(end) && startsWithDigit.test(run.slice(end, end + 2)))
  )
}

/** Each sign a number stands at. */
function* placesOf(said: Said, number: Sought): Generator<number> {
  for (
    let start = said.run.indexOf(number.signs);
    start >= 0;
    start = said.run.indexOf(number.signs, start + 1)
  ) {
    if (standsAt(said, start, number)) {
      yield start
    }
  }
}

/**
 * The signs of a text a number goes on with that ends before them: a digit
 * behind a hyphen, also where the bank broke its line beside the hyphen.
 * Neither a day, nor a share, nor another of the numbers looked for goes on
 * with the one before, unless that one goes on itself: "10042-10043-1" names
 * neither of the two.
 */
function onwardIn(said: Said, others: readonly Sought[]): ReadonlySet<number> {
  const onward = new Set<number>()

  for (let next = said.run.length - 1; next > 0; next -= 1) {
    if (
      !hyphen.test(said.before[next] ?? '') ||
      !startsWithDigit.test(said.run.slice(next, next + 2))
    ) {
      continue
    }

    dayOrShare.lastIndex = said.at[next] ?? 0

    if (
      !dayOrShare.test(said.text) &&
      !others.some((other) => standsAt(said, next, other) && !onward.has(next + other.signs.length))
    ) {
      onward.add(next)
    }
  }

  return onward
}

function isNamed(said: Said, number: Sought, onward: ReadonlySet<number>): boolean {
  for (const start of placesOf(said, number)) {
    if (!onward.has(start + number.signs.length)) {
      return true
    }
  }

  return false
}

/** As many invoices of suppliers one transaction pays: each is booked by itself. */
export const mostPaidAtOnce = 100

const amongSeveral = 'aber bei mehreren, bitte prüfen'

/** Three digits stand in half the texts of a bank. */
const mayBeNamed = (signs: string): boolean => signs.length >= 4

/**
 * Whether a text names a number: all of its letters and digits in order, with
 * at most two other characters between them, because a bank breaks its lines
 * where it likes, or what the number has there itself. It is not the beginning or the end of a longer number:
 * "RE-2026-004" stands neither in "RE-2026-0042" nor in "RE-2026-004-1",
 * unless what follows is one of the `others`, which is there by itself.
 */
export function namesNumber(text: string, number: string, others: readonly string[] = []): boolean {
  const said = saidIn(text)
  const sought = soughtOf(number)

  // The others only where the signs stand at all: a business has many numbers.
  return (
    mayBeNamed(sought.signs) &&
    said.run.includes(sought.signs) &&
    isNamed(said, sought, onwardIn(said, others.map(soughtOf)))
  )
}

/** Where each of the places ends at which a shorter number stands inside a longer one. */
function endsWithin(longer: string, shorter: string): readonly number[] {
  const ends: number[] = []

  for (let at = longer.indexOf(shorter); at >= 0; at = longer.indexOf(shorter, at + 1)) {
    ends.push(at + shorter.length)
  }

  return ends
}

/**
 * A text without a number, wherever that stands. Where one of the others ends
 * inside it, only with what the number has there or nothing: "RG88123A" is
 * RG-88123A, and in "RG-88123 A" the RG-88123 may be meant.
 */
function without(said: Said, number: Sought, others: readonly string[]): Said {
  const { signs, before } = number
  const places = [...placesOf(said, number)]
  // Most numbers stand nowhere, and need no look at all the others.
  const ends = new Set(
    (places.length === 0 ? [] : others).flatMap((other) => endsWithin(signs, other)),
  )
  let { run } = said
  let behind = 0

  for (const start of places) {
    const asWritten = [...ends].every((end) => {
      const between = said.before[start + end]

      return end === signs.length || between === '' || between === before[end]
    })

    if (asWritten && start >= behind) {
      behind = start + signs.length
      run = run.slice(0, start) + taken.repeat(signs.length) + run.slice(behind)
    }
  }

  return { ...said, run }
}

/** The number of an invoice, and whose series it is of: of the business itself, or of a supplier. */
interface Numbered {
  readonly number: string
  readonly own: boolean
}

/** Whether a number is another one with a word before it: RE-2026-0042 for 2026-0042, and not RA-1234 for A-1234. */
function isWithWord(longer: string, number: string): boolean {
  return (
    longer.endsWith(number) &&
    /^\p{L}+$/u.test(longer.slice(0, -number.length)) &&
    !/^\p{L}/u.test(number)
  )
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
  let rest = saidIn(text)
  // Every open item for each transaction of a page: a number whose signs do
  // not even stand there one after the other needs no closer look.
  const there = (some: readonly Numbered[]) =>
    some
      .map((each) => ({ ...each, signs: letters(each.number) }))
      .filter(({ signs }) => mayBeNamed(signs) && rest.run.includes(signs))
      .map((each) => ({ ...each, ...soughtOf(each.number) }))
  const asked = there(wanted)
  const near = [
    ...asked,
    ...there(known).filter(
      (each) => !asked.some(({ signs, own }) => own !== each.own && isWithWord(each.signs, signs)),
    ),
  ]
  // Behind a hyphen only one of the same side stands by itself: what a customer
  // adds to their number may be the one of a supplier by chance.
  const sides = [true, false].flatMap((own) => {
    const signs = new Set(asked.filter((each) => each.own === own).map((each) => each.signs))
    const beside = near
      .filter((each) => each.own === own)
      .map((each) => [keyOf(each.number, each), each] as const)

    return signs.size === 0
      ? []
      : [{ signs, onward: onwardIn(rest, [...new Map(beside).values()]) }]
  })
  const longestFirst = new Map(
    near
      .toSorted((one, other) => other.signs.length - one.signs.length)
      .map((each) => [each.number, each]),
  )
  const all = [...new Set(near.map(({ signs }) => signs))]
  // Two of the same letters, RE-1-23 and RE-12-3, nothing tells apart: both, then. But "RG-88123 / 2"
  // is not RG-88123 + 2, and so each is looked for itself, before one of them is taken out.
  const alike = new Map<string, (typeof near)[number][]>()

  for (const each of longestFirst.values()) {
    alike.set(each.signs, [...(alike.get(each.signs) ?? []), each])
  }

  const meant = new Set<string>()

  for (const some of alike.values()) {
    for (const each of some) {
      if (sides.some(({ signs, onward }) => signs.has(each.signs) && isNamed(rest, each, onward))) {
        meant.add(each.number)
      }
    }

    // Also before a word the bank wrote right behind it, and also where a longer one goes on:
    // "RG-88123A-4711" is neither RG-88123A nor RG-88123.
    for (const each of some) {
      rest = without(rest, each, all)
    }
  }

  return new Set(asked.flatMap(({ number }) => (meant.has(number) ? [number] : [])))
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

/** Every word of a name as a bank writes them, whose forms know no umlauts. */
const everyWordOf = (name: string): string[] =>
  name
    .toUpperCase()
    .replaceAll('Ä', 'AE')
    .replaceAll('Ö', 'OE')
    .replaceAll('Ü', 'UE')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '')

/** The words of a name that tell somebody apart. */
const wordsOf = (name: string): string[] =>
  everyWordOf(name).filter((word) => word.length > 1 && !fillers.has(word))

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

/**
 * Whether the bank names just this one: the same words, whatever their order.
 * `sameName` takes "M. Berg" and "Autohaus Berg GmbH" for the family Berg,
 * which a person looks at before booking. Where the answer lets out what the
 * bank says about somebody, a relative of the same name is somebody else.
 */
export function isWholeName(one: string | null, other: string): boolean {
  const [left, right] = [one ?? '', other].map((name) => everyWordOf(name).toSorted().join(' '))

  return left !== '' && left === right
}

/** One open item as the two sides have it in common. */
interface Open {
  readonly key: string
  readonly number: string
  readonly partner: string
  readonly partnerName: string
  readonly openCents: number
  readonly discountCents: number
  /** Whether it is a reminder of the business itself. */
  readonly reminder: boolean
  /** The numbers of the reminders that ask for it. */
  readonly remindedBy: readonly string[]
}

const sumOf = <Item>(items: readonly Item[], of: (item: Item) => number) =>
  items.reduce((sum, item) => sum + of(item), 0)

/** The open items of one partner a transaction may be for. */
interface Candidate {
  readonly spread: Spread
  readonly reason: string
  /** Whether the text of the bank names their numbers. */
  readonly byNumber: boolean
  /** The numbers it names them by: their own, or those of the reminders that ask for them. */
  readonly numbers: readonly string[]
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

/** What the text of the bank names of some items: "Mahnung MA-1 und Rechnungen RE-1, RE-2". */
function namedAs(items: readonly Open[], meant: ReadonlySet<string>): string {
  const reminders = new Set(
    items.flatMap((item) =>
      item.reminder ? [item.number] : item.remindedBy.filter((number) => meant.has(number)),
    ),
  )
  const invoices = items.filter((item) => !item.reminder && meant.has(item.number))
  const some = (one: string, more: string, numbers: readonly string[]) =>
    numbers.length === 0 ? [] : [`${numbers.length === 1 ? one : more} ${numbers.join(', ')}`]

  return [
    ...some('Mahnung', 'Mahnungen', [...reminders]),
    ...some(
      'Rechnung',
      'Rechnungen',
      invoices.map((item) => item.number),
    ),
  ].join(' und ')
}

/** What an open item takes: all of it, and less the discount where there is one. */
interface Price {
  readonly item: Open
  readonly amountCents: number
  readonly discount: number
}

const inFull = (item: Open): Price => ({ item, amountCents: item.openCents, discount: 0 })

const lessDiscount = (item: Open): Price => ({
  item,
  amountCents: item.openCents - item.discountCents,
  discount: item.discountCents,
})

/** Everything some open items may take, each of them by itself: one with a discount has two prices. */
const pricesOf = (items: readonly Open[]): readonly Price[] =>
  items.flatMap((item) => [
    inFull(item),
    // One with nothing left but its discount takes no money.
    ...(item.discountCents > 0 && item.discountCents < item.openCents ? [lessDiscount(item)] : []),
  ])

/**
 * An amount on the open items of one partner the text names. The number of a
 * reminder stands for its fee and its interest and for the invoices it asks
 * for (#1466). Who pays it may leave out the fee, or pay some of the invoices
 * only: every choice is looked at that is right to the cent and has all the
 * invoices in it that the text names themselves. For certain it is that one
 * only where there is no other. Where nothing is right, all of it, beginning
 * with the invoices the text names.
 */
function spreadOverNamed(
  items: readonly Open[],
  meant: ReadonlySet<string>,
  amount: number,
): { readonly spread: Spread; readonly how: string } {
  const isNamed = (item: Open) => !item.reminder && meant.has(item.number)
  const named = items.filter(isNamed)
  const others = pricesOf(items.filter((item) => !isNamed(item)))
  const isReduced = (item: Open) => item.discountCents > 0
  /** What one of them takes, in full and less its discount: that may be nothing. */
  const choicesOf = (item: Open): readonly (readonly Price[])[] => [
    [inFull(item)],
    ...(isReduced(item) ? [pricesOf([item]).slice(1)] : []),
  ]
  // Of more than are put together in every way nobody knows whether it is the only one.
  const isLookedThrough =
    others.length === 0 || others.length + named.filter(isReduced).length <= mostPutTogether
  // By themselves they are paid in full, or all of them less their discounts.
  const kept: readonly (readonly Price[])[] =
    others.length > 0 && isLookedThrough
      ? named.reduce<readonly (readonly Price[])[]>(
          (all, item) => all.flatMap((way) => choicesOf(item).map((choice) => [...way, ...choice])),
          [[]],
        )
      : [
          named.map(inFull),
          ...(named.some(isReduced) ? [named.flatMap((item) => choicesOf(item).at(-1) ?? [])] : []),
        ]
  const ways = kept.flatMap((those) => {
    const left = amount - sumOf(those, ({ amountCents }) => amountCents)
    const beside =
      left === 0
        ? [[]]
        : left < 0
          ? []
          : waysTo(
              left,
              others.slice(0, mostPutTogether),
              (taken, { item }) => !taken.some((each) => each.item === item),
            )

    return beside.map((some) => [...those, ...some])
  })
  const byNumber = (way: readonly Price[]) =>
    way.filter(({ item }) => meant.has(item.number)).length
  const [first] = ways.toSorted(
    (left, right) => left.length - right.length || byNumber(right) - byNumber(left),
  )

  if (first !== undefined && first.length > 0) {
    const taken = items.flatMap((item) => {
      const price = first.find((each) => each.item === item)

      return price === undefined
        ? []
        : [{ ...item, paid: price.amountCents, discount: price.discount }]
    })
    const isWithoutFee = items.some(
      (item) => item.reminder && !taken.some(({ key }) => key === item.key),
    )
    const how = isWithoutFee
      ? 'der Betrag stimmt ohne Gebühr und Zinsen'
      : taken.some((item) => item.discount > 0)
        ? 'der Betrag stimmt abzüglich Skonto'
        : 'der Betrag stimmt'
    const exact = ways.length === 1 && isLookedThrough

    return {
      spread: { items: taken, rest: 0, exact, how },
      how: exact ? how : 'der Betrag passt mehrfach',
    }
  }

  // An invoice named itself goes before those only its reminder asks for, and the fee last.
  const placeOf = (item: Open) => (isNamed(item) ? 0 : item.reminder ? 2 : 1)
  const spread = spreadOver(
    items.toSorted((left, right) => placeOf(left) - placeOf(right)),
    amount,
  )

  // Right only where there were too many to look through: all of it is all of it, and
  // all of it less the discounts may be something else as well.
  return spread.exact && spread.items.some((item) => item.discount > 0)
    ? { spread: { ...spread, exact: false }, how: 'der Betrag passt mehrfach' }
    : { spread, how: spread.how }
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
  // Not in the name: the 2000 of "Bau 2000 GmbH" is no invoice.
  const text = transaction.purpose
  const meant = meantIn(
    text,
    items.flatMap((item) => [item.number, ...item.remindedBy].map((number) => ({ number, own }))),
    known,
  )
  const all = items.filter((item) =>
    [item.number, ...item.remindedBy].some((number) => meant.has(number)),
  )

  if (all.length > 0) {
    return [...new Set(all.map((item) => item.partner))].map((partner) => {
      const theirs = all.filter((item) => item.partner === partner)
      const { spread, how } = spreadOverNamed(theirs, meant, amount)
      const those = spread.exact ? spread.items : theirs

      return {
        spread,
        reason: `${namedAs(those, meant)} im Verwendungszweck, ${how}`,
        byNumber: true,
        numbers: spread.items.flatMap((item) =>
          [item.number, ...item.remindedBy].filter((number) => meant.has(number)),
        ),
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

      return { spread, reason: `Name passt, ${spread.how}`, byNumber: false, numbers: [] }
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
          numbers: [],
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
          numbers: [],
        },
      ]
    : []
}

/** What a candidate claims by its numbers: nothing where the bank names none. */
function claimsOf(
  transaction: BankTransaction,
  { spread, byNumber, numbers }: Candidate,
): (Claim & { readonly partner: string })[] {
  const [first] = spread.items

  return first === undefined || !byNumber
    ? []
    : [
        {
          numbers,
          partner: first.partner,
          byName: sameName(transaction.name, first.partnerName),
          fits: spread.exact,
        },
      ]
}

/** Whether one of several with the same amount stands out: it is the only one, or the only one of the very day. */
const standsOut = (
  { on }: { readonly on: IsoDate },
  alike: readonly { readonly on: IsoDate }[],
  bookedOn: IsoDate,
): boolean =>
  alike.length === 1 ||
  (on === bookedOn && alike.filter((other) => other.on === bookedOn).length === 1)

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

/** What a recorded payment is known by: the invoices it pays and the reminders that ask for them. */
const knownBy = ({ numbers, remindedBy = [] }: RecordedOnBank) => [...numbers, ...remindedBy]

/** The numbers a recorded payment is for: a supplier's where one was paid, else those of the business. */
const numbersOf = (each: RecordedOnBank): readonly Numbered[] =>
  knownBy(each).map((number) => ({ number, own: each.kind !== 'incoming_payment' }))

const onItsDay = (each: RecordedOnBank, bookedOn: IsoDate) => nearby(each.on, bookedOn)

/** What may be a transaction that is booked already: one booking, or several together. */
type Booked = RecordedOnBank & {
  readonly parts: readonly RecordedOnBank[]
  /** Whether there are more ways than are looked at, or than are shown: another one may be as good. */
  readonly isOneOfMore?: boolean
}

/** Whether the money may have moved on the day of the bank, also where it was recorded anew later. */
const mayBeOf = (each: RecordedOnBank, bookedOn: IsoDate) =>
  onItsDay(each, bookedOn) ||
  (each.from !== undefined && bookedOn >= each.from && bookedOn <= each.on)

/** What is booked already with the amount of a transaction, near its day. */
const recordedNear = (
  { amountCents, bookedOn }: BankTransaction,
  recorded: readonly RecordedOnBank[],
): readonly Booked[] =>
  recorded.flatMap((each) =>
    each.amountCents === amountCents && mayBeOf(each, bookedOn) ? [{ ...each, parts: [each] }] : [],
  )

/**
 * So many bookings of one partner are put together in every way there is: of
 * more, those the bank names, and then those nearest to the day.
 */
const mostPutTogether = 12

/** So many of the ways are looked at: where one amount is there often, there are hundreds, and each is as good. */
const mostWays = 100

/** And so many are shown. */
const mostWaysShown = 5

/** What some of them are together, in every way there is: each has one of its amounts, or is left out. */
function sumsOf(those: readonly (readonly number[])[]): ReadonlySet<number> {
  const sums = new Set<number>()

  for (const amounts of those.slice(0, mostPutTogether)) {
    for (const sum of [0, ...sums]) {
      for (const amount of amounts) {
        sums.add(sum + amount)
      }
    }
  }

  return sums
}

/** The ways to take some of the bookings that are together an amount to the cent. */
function waysTo<Each extends { readonly amountCents: number }>(
  amountCents: number,
  bookings: readonly Each[],
  /** Whether one may go with those that are taken. */
  goesWith: (taken: readonly Each[], each: Each) => boolean = () => true,
): readonly (readonly Each[])[] {
  const ways: (readonly Each[])[] = []
  const take = (from: number, sum: number, taken: readonly Each[]) => {
    if (taken.length > 0 && sum === amountCents) {
      ways.push(taken)

      return
    }

    for (const [index, each] of bookings.entries()) {
      if (index >= from && ways.length < mostWays && goesWith(taken, each)) {
        take(index + 1, sum + each.amountCents, [...taken, each])
      }
    }
  }

  take(0, 0, [])

  return ways
}

/**
 * Several bookings of one partner that are together what went over the bank:
 * who pays two invoices in one transfer books each of them by hand, and a
 * credit note taken off as well. Where the ones the bank names are as much to
 * the cent, those. Else every choice of them that is, because another one of
 * the week, a larger one or a credit note paid by itself, is of another
 * transaction: first those with the most the bank names, then the nearest to
 * the day. With somebody the bank does not name only all of a day, or all:
 * some amounts of anybody come to every other. One whose invoice is named goes
 * before those of which it names only the reminder (#1466).
 */
function recordedTogether(
  { amountCents, bookedOn }: BankTransaction,
  recorded: readonly RecordedOnBank[],
  isNamedItself: (each: RecordedOnBank) => boolean,
  /** Whether it names what it pays, and be it the fee of the reminder. */
  isByNumber: (each: RecordedOnBank) => boolean,
  isNamed: (each: RecordedOnBank) => boolean,
  isOfNamed: (each: RecordedOnBank) => boolean,
): readonly Booked[] {
  const byPartner = new Map<string, RecordedOnBank[]>()

  for (const each of recorded) {
    // One that is as much by itself stands there by itself.
    if (each.partner !== null && each.amountCents !== amountCents && mayBeOf(each, bookedOn)) {
      const key = `${each.kind} ${each.partner}`

      byPartner.set(key, [...(byPartner.get(key) ?? []), each])
    }
  }

  const awayFrom = ({ on }: { readonly on: IsoDate }) => Math.abs(daysBetween(on, bookedOn))
  const isAll = (some: readonly RecordedOnBank[]) =>
    some.reduce((sum, each) => sum + each.amountCents, 0) === amountCents
  const byNamed = (left: Booked, right: Booked) =>
    right.parts.filter(isNamedItself).length - left.parts.filter(isNamedItself).length ||
    right.parts.filter(isNamed).length - left.parts.filter(isNamed).length
  const byDay = (left: Booked, right: Booked) => awayFrom(left) - awayFrom(right)
  /** One without any invoice may be what the bank names an open one for: it is among those shown. */
  const byInvoice = (left: Booked, right: Booked) =>
    Number(left.numbers.length > 0) - Number(right.numbers.length > 0)

  return [...byPartner.values()].flatMap((some) => {
    const all = some.toSorted((left, right) => awayFrom(left) - awayFrom(right))
    const itself = all.filter(isNamedItself)
    const named = itself.length > 0 ? itself : all.filter(isNamed)
    // Beside an invoice the fee its reminder is named for, and only of a reminder whatever it asks for.
    const told = [...(itself.length > 0 ? [all.filter(isByNumber)] : []), named].find(isAll)
    // As much as its fee may be a payment of another invoice the reminder asks for.
    const left =
      told !== undefined && told.length > itself.length && itself.length > 0
        ? amountCents - sumOf(itself, (each) => each.amountCents)
        : 0
    // What is more than that is no part of it, and takes no place from the others.
    const others = all.filter(
      (each) =>
        isNamed(each) &&
        !isNamedItself(each) &&
        Math.abs(each.amountCents) <= Math.abs(told ? left : amountCents),
    )
    // With the ones the bank names first, before there are more ways than are looked at.
    const tried = [...new Set([...itself, ...others, ...all])].slice(0, mostPutTogether)
    const isCut = others.length > 0 && others.length + (told ? 0 : itself.length) > mostPutTogether
    const ways = told
      ? [
          told,
          ...(left === 0 ? [] : waysTo(left, others.slice(0, mostPutTogether))).map((some) => [
            ...itself,
            ...some,
          ]),
        ]
      : [
          ...(all.some(isOfNamed) ? waysTo(amountCents, tried) : []),
          // Of more than are put together in every way at least these.
          ...[...new Set(all.map(({ on }) => on))].map((day) => all.filter(({ on }) => on === day)),
          all,
        ].filter(isAll)
    // One with more than it takes has something beside it that comes to nothing.
    const least: (readonly RecordedOnBank[])[] = []

    for (const way of ways.toSorted((left, right) => left.length - right.length)) {
      if (!least.some((other) => other.every((each) => way.includes(each)))) {
        least.push(way)
      }
    }

    const isOneOfMore = isCut || (others.length > 0 && least.length > mostWaysShown)

    return least
      .flatMap((way) => {
        const parts = some.filter((each) => way.includes(each))
        // Of the day of the bank only where all of them are of it.
        const farthest = all.findLast((each) => way.includes(each))

        return farthest === undefined
          ? []
          : [
              {
                ...farthest,
                parts,
                isOneOfMore,
                amountCents,
                label: [...new Set(parts.map(({ label }) => label))].join('; '),
                numbers: parts.flatMap(({ numbers }) => numbers),
                remindedBy: parts.flatMap(({ remindedBy = [] }) => remindedBy),
              },
            ]
      })
      .toSorted(
        (left, right) => byNamed(left, right) || byInvoice(left, right) || byDay(left, right),
      )
      .slice(0, mostWaysShown)
      .toSorted((left, right) => byNamed(left, right) || byDay(left, right))
  })
}

/**
 * How sure it is each of what is booked already near its day. It is that
 * booking for certain only where the bank names its partner or one of its
 * invoices as well: two customers may pay the same amount in one week, and
 * one of them twice. Several together are it only where the bank names each of
 * them: two amounts may come to a third one by chance.
 */
function recordedFor(
  transaction: BankTransaction,
  near: readonly Booked[],
  invoices: readonly (Candidate & { readonly partner: string; readonly own: boolean })[],
  /** The numbers of all that is known, whatever its amount. */
  numbers: readonly Numbered[],
  /** Whether an invoice the bank names is of the partner of a booking, and of nobody else. */
  theirs: (each: Booked, meant: ReadonlySet<string>) => boolean,
  /** Whose open invoice it is for certain. */
  sure: ReadonlySet<string>,
  /** Whom the name of the bank fits. */
  named: ReadonlySet<string>,
  /** Whose invoices the bank names, open or paid by what is booked here, whatever their amount and day. */
  whose: ReadonlySet<string>,
  /**
   * Whose number of any kind it names, settled long ago or not, whichever way
   * the money goes. It only says where something stands. A doubt it is not:
   * among all the numbers there ever were, a year or the number of a customer
   * at a supplier is somebody's invoice by chance.
   */
  called: ReadonlySet<string>,
  /** The invoices of the business the bank names itself, open or paid by what is booked here. */
  told: ReadonlySet<string>,
  /** Whether a number of a payment is that of a reminder, whose fee it paid. */
  isReminder: (each: RecordedOnBank, number: string) => boolean,
  /** What customers owe. */
  open: readonly Open[],
  ofSeveral: boolean,
) {
  const text = transaction.purpose
  const proposed = (
    { kind, parts, label }: Booked,
    reason: string,
    exact: boolean,
  ): BankProposal => ({
    kind: 'recorded',
    recorded: { kind, ids: parts.map(({ id }) => id), label },
    reason: `Schon gebucht${parts.length > 1 ? ` in ${String(parts.length)} Buchungen` : ''}${reason}`,
    exact,
  })
  const fits = (each: Booked) =>
    onItsDay(each, transaction.bookedOn)
      ? ', Betrag und Tag passen'
      : ', Betrag passt, durch ein Storno neu erfasst'
  const certain: BankProposal[] = []
  /** Booked already as far as the bank tells, and only which of them, or whether it is all of it, stays open. */
  const several: BankProposal[] = []
  const byHand: BankProposal[] = []
  /** Of somebody the bank names, by name or by number, and something about it does not fit. */
  const doubted: BankProposal[] = []
  const unsure: BankProposal[] = []

  if (near.length === 0) {
    return { certain, several, doubted, byHand, unsure }
  }

  // Together with the open ones that fit: the number paid already may stand
  // inside that of the invoice the bank names.
  const meant = meantIn(
    text,
    [
      ...near.flatMap(numbersOf),
      // By no number there are none of them.
      ...invoices.flatMap(({ spread, own, numbers: theirs }) =>
        spread.exact ? theirs.map((number) => ({ number, own })) : [],
      ),
    ],
    numbers,
  )
  /** Whether the bank names an invoice it pays, and not only a reminder that asks for it. */
  const isNamed = (each: RecordedOnBank) =>
    each.numbers.some((number) => meant.has(number) && !isReminder(each, number))
  const isMeant = (each: RecordedOnBank) => knownBy(each).some((number) => meant.has(number))
  /**
   * Whether it names an invoice this is not for. A reminder beside that one
   * says nothing then about the others it asks for, and still tells of its fee.
   */
  const namesOther = (each: RecordedOnBank) =>
    !each.numbers.every((number) => isReminder(each, number)) &&
    [...told].some((number) => !each.numbers.includes(number))
  /**
   * Whether one with the very number of what it paid is open: beside that one,
   * the name tells. Another open invoice the bank names with its amount goes
   * first then, as it does beside money for another invoice.
   */
  const isOpenToo = (each: RecordedOnBank) =>
    invoices.some(({ numbers: open }) =>
      open.some((other) => knownBy(each).some((number) => letters(number) === letters(other))),
    )
  /**
   * Whether what is open of the same reminder is this amount as well, where the
   * bank names only the reminder: of two alike, the money may be for the one
   * not paid yet (#1466). Some of what is open together, its fee among them,
   * may as well stand for some of the parts.
   */
  const isAskedForToo = (each: Booked) => {
    // Of one payment for several invoices all but what is on those the bank names.
    const parts = each.parts.flatMap((part) => {
      const { amountCents, numbers: its, shares } = part

      if (!isNamed(part)) {
        return [part]
      }

      const isLeft = (at: number) => !meant.has(its[at] ?? '') || isReminder(part, its[at] ?? '')
      const onNamed = shares?.filter((_, at) => !isLeft(at)) ?? [amountCents]
      const left = amountCents - sumOf(onNamed, (cents) => cents)

      return left > 0
        ? [
            {
              ...part,
              numbers: its.filter((_, at) => isLeft(at)),
              shares: shares?.filter((_, at) => isLeft(at)) ?? [],
              amountCents: left,
            },
          ]
        : []
    })
    // Of a fee that is paid the number of the reminder is its own.
    const its = parts.flatMap(knownBy).filter((number) => meant.has(number))
    const left = open.filter((item) =>
      item.reminder ? its.includes(item.number) : item.remindedBy.some((one) => its.includes(one)),
    )
    const prices = left.map((item) => pricesOf([item]).map(({ amountCents }) => amountCents))
    // Of one payment for several invoices each of them counts, and what is on account.
    const paid = parts.flatMap(({ amountCents, shares = [] }) =>
      [...shares, amountCents - sumOf(shares, (cents) => cents)].filter((cents) => cents > 0),
    )

    // Of more than are put together in every way nobody knows.
    if (left.length > 0 && Math.max(prices.flat().length, paid.length) > mostPutTogether) {
      return true
    }

    const sums = sumsOf(prices)

    return (
      // All of it may be for what is open as well, also where one of the parts is named.
      invoices.some(
        ({ spread, numbers: theirs }) =>
          spread.exact && theirs.some((number) => its.includes(number)),
      ) || [...sumsOf(paid.map((cents) => [cents]))].some((sum) => sums.has(sum))
    )
  }
  /**
   * Not sure beside others the bank names by their numbers, of whatever day,
   * nor by its name beside others of the same partner, unless the day tells.
   */
  const fitting = (each: Booked): BankProposal => {
    // Beside one whose invoice is named, a reminder of others tells nothing.
    const named = near.filter(near.some(isNamed) ? isNamed : isMeant)
    const meantOf = (booked: Booked) =>
      knownBy(booked)
        .filter((number) => meant.has(number))
        .map((number) => keyOf(number, soughtOf(number)))
    const own = new Set(meantOf(each))
    const hasMore = (other: Booked) => meantOf(other).some((number) => !own.has(number))
    // One of somebody else with the same number is out where the name tells them
    // apart, unless it has another one that the bank names, too.
    const alike = named.includes(each)
      ? named.filter((other) => hasMore(other) || theirs(other, meant))
      : near.filter((other) => other.partner === each.partner)
    const isBesideNamed = named.length > 0 && !named.includes(each)

    return !isBesideNamed &&
      !alike.some((other) => other.isOneOfMore === true) &&
      standsOut(each, alike, transaction.bookedOn)
      ? proposed(each, fits(each), true)
      : proposed(each, `${fits(each)}, ${amongSeveral}`, false)
  }
  const put = (each: Booked) => {
    // A batch has several parts, of which what one invoice was paid with is not the whole,
    // nor for certain what paid others than the bank names.
    if (
      ofSeveral &&
      (new Set(each.numbers.filter((number) => !isReminder(each, number)).map(letters)).size < 2 ||
        !each.numbers.every((number) => meant.has(number)))
    ) {
      several.push(
        proposed(each, `${fits(each)}, aber es ist eine Sammelbuchung, bitte prüfen`, false),
      )

      return
    }

    if (
      each.parts.length > 1 &&
      !each.parts.every((part) => isNamed(part) || (isMeant(part) && !namesOther(each)))
    ) {
      several.push(
        proposed(each, `${fits(each)}, aber die Bank nennt nicht alle davon, bitte prüfen`, false),
      )

      return
    }

    const proposal = fitting(each)

    ;(proposal.exact ? certain : several).push(proposal)
  }
  const beside = ({ partner }: RecordedOnBank) =>
    partner !== null && (named.has(partner) || called.has(partner)) ? doubted : unsure

  for (const each of near) {
    if (each.partner === null) {
      byHand.push(fitting(each))
    } else if (isNamed(each) || (isMeant(each) && !namesOther(each))) {
      if (!theirs(each, meant)) {
        ;(isOpenToo(each) ? doubted : several).push(
          proposed(each, ', aber die Rechnungsnummer gibt es mehrfach, bitte prüfen', false),
        )
      } else if (isAskedForToo(each)) {
        several.push(
          proposed(
            each,
            `${fits(each)}, aber zur Mahnung ist noch eine passende Rechnung offen, bitte prüfen`,
            false,
          ),
        )
      } else {
        put(each)
      }
    } else if (each.numbers.length > 0 && whose.size > 0) {
      // Paid another invoice than the one the bank names, open with this amount or not.
      beside(each).push(proposed(each, ' für eine andere Rechnung, bitte prüfen', false))
    } else if (whose.size > 0 && !whose.has(each.partner)) {
      // A payment on account says of no invoice, and this money is for one of somebody else.
      beside(each).push(
        proposed(
          each,
          ', aber die Bank nennt eine Rechnung von jemand anderem, bitte prüfen',
          false,
        ),
      )
    } else if (sure.has(each.partner) || (named.has(each.partner) && named.size === 1)) {
      put(each)
    } else if (named.has(each.partner)) {
      doubted.push(proposed(each, ', aber der Name passt zu mehreren, bitte prüfen', false))
    } else if (called.has(each.partner)) {
      doubted.push(
        proposed(
          each,
          `${each.numbers.length > 0 ? ' für eine andere' : ', aber ohne'} Rechnung, bitte prüfen`,
          false,
        ),
      )
    } else {
      unsure.push(
        proposed(
          each,
          onItsDay(each, transaction.bookedOn)
            ? ', nur Betrag und Tag passen, bitte prüfen'
            : ', durch ein Storno neu erfasst, nur der Betrag passt, bitte prüfen',
          false,
        ),
      )
    }
  }

  return { certain, several, doubted, byHand, unsure }
}

export function bankProposals(
  transaction: BankTransaction,
  known: {
    readonly receivables: readonly OpenReceivable[]
    readonly payables: readonly OpenPayable[]
    readonly recorded: readonly RecordedOnBank[]
    /**
     * Every number that may stand in the text, whatever became of its
     * document: a refund is mostly for an invoice paid and settled long ago.
     */
    readonly everyNumber: readonly NumberOfPartner[]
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
  const claimOf = (each: RecordedOnBank, fits: boolean): Claim => ({
    numbers: knownBy(each),
    partner: each.partner,
    byName: each.partnerName !== null && sameName(transaction.name, each.partnerName),
    fits,
  })
  // Only where the number may stand in the text: to compare the name of each for
  // every transaction of a page would take long where thousands are booked.
  const text = transaction.purpose
  const run = letters(text)
  const paid = known.recorded.filter((each) =>
    knownBy(each).some((number) => run.includes(letters(number))),
  )
  const everyNumber: readonly NumberOfPartner[] = [
    ...known.receivables.map(({ number, customerId }) => ({
      number,
      own: true,
      partner: customerId,
    })),
    ...known.payables.map(({ number, supplierId }) => ({
      number,
      own: false,
      partner: supplierId,
    })),
    ...known.everyNumber,
  ]
  // Of customers and suppliers alike, open or paid: "RE-7001-B" of the one is not "RE-7001" of the other.
  const numbers: readonly Numbered[] = [...everyNumber, ...known.recorded.flatMap(numbersOf)]
  /**
   * Of all there is the text may mean one of either side: "RE 2026-0042" is an
   * invoice of the business as well as the 2026-0042 of a supplier. Only among
   * what fits the money the longer one goes first.
   */
  const meantOfEither = (wanted: readonly Numbered[]) =>
    new Set(
      [true, false].flatMap((side) => [
        ...meantIn(
          text,
          wanted.filter(({ own }) => own === side),
          numbers,
        ),
      ]),
    )
  const paidFor = meantOfEither(paid.flatMap(numbersOf))
  const heard = everyNumber.filter(({ number }) => run.includes(letters(number)))
  const said = meantOfEither(heard)
  const saidOf = new Set(
    heard.flatMap(({ number, partner }) => (said.has(number) ? [partner] : [])),
  )
  const isPaidFor = (each: RecordedOnBank) => knownBy(each).some((number) => paidFor.has(number))
  const reminders = new Set([
    ...known.receivables.flatMap((item) => (item.reminder === true ? [item.number] : [])),
    ...[...known.receivables, ...paid].flatMap(({ remindedBy = [] }) => remindedBy),
    ...known.everyNumber.flatMap(({ number, kind }) => (kind === 'reminder' ? [number] : [])),
  ])
  // A supplier may number an invoice as the business does a reminder.
  const isReminder = (each: RecordedOnBank, number: string) =>
    each.kind !== 'incoming_payment' && reminders.has(number)
  // The invoices the bank names, also one whose payment has its transaction already.
  const told = meantOfEither(
    [
      ...known.receivables.map((item) => item.number),
      ...paid.flatMap((each) => (each.kind === 'incoming_payment' ? [] : each.numbers)),
      ...known.everyNumber.flatMap(({ number, kind }) => (kind === 'invoice' ? [number] : [])),
    ]
      .filter((number) => run.includes(letters(number)) && !reminders.has(number))
      .map((number) => ({ number, own: true })),
  )
  const isNamedItself = (each: RecordedOnBank) =>
    each.numbers.some((number) => paidFor.has(number) && !isReminder(each, number))
  const isReminded = (each: RecordedOnBank) => isPaidFor(each) && !isNamedItself(each)
  /**
   * Whether beside a payment the bank names only the reminder of there are more
   * smaller ones for it than are put together in every way: those found may be none.
   */
  const isBesideMore = (each: RecordedOnBank) =>
    isReminded(each) &&
    known.recorded.filter(
      (other) =>
        other.kind === each.kind &&
        other.partner === each.partner &&
        Math.abs(other.amountCents) < Math.abs(each.amountCents) &&
        mayBeOf(other, bookedOn) &&
        isPaidFor(other),
    ).length > mostPutTogether
  const near = [
    ...recordedNear(transaction, known.recorded).map((each) => ({
      ...each,
      isOneOfMore: isBesideMore(each),
    })),
    ...recordedTogether(
      transaction,
      known.recorded,
      isNamedItself,
      (each) => each.numbers.some((number) => paidFor.has(number)),
      isPaidFor,
      (each) =>
        isPaidFor(each) ||
        (each.partner !== null && saidOf.has(each.partner)) ||
        (each.partnerName !== null && sameName(transaction.name, each.partnerName)),
    ),
  ]
  const claims = [
    ...paid.map((each) => claimOf(each, false)),
    ...near.map((each) => claimOf(each, true)),
  ]
  const whose = new Set(
    paid.flatMap((each) => (each.partner !== null && isPaidFor(each) ? [each.partner] : [])),
  )
  const claim = (candidate: Candidate) => {
    for (const each of claimsOf(transaction, candidate)) {
      claims.push(each)
      whose.add(each.partner)
    }
  }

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
    reminder: item.reminder ?? false,
    remindedBy: item.remindedBy ?? [],
  }))

  if (inflow) {
    for (const candidate of candidates(transaction, open, true, numbers)) {
      const { spread, reason } = candidate
      const [first] = spread.items

      claim(candidate)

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
              openCents: item.openCents,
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
      reminder: false,
      remindedBy: [],
    }))

  for (const candidate of candidates(transaction, owed, false, numbers)) {
    const { spread, reason } = candidate
    const [first] = spread.items

    claim(candidate)

    // More than is open stays nobody's: a supplier has no credit here.
    if (
      first !== undefined &&
      spread.items.length <= mostPaidAtOnce &&
      spread.rest === 0 &&
      (spread.exact || !ofSeveral)
    ) {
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
            openCents: item.openCents,
            amountCents: item.paid,
            discountCents: item.discount,
          })),
          reason,
          exact: spread.exact,
        },
      })
    }
  }

  const lines = known.transitAccount === null ? [] : cashFor(transaction, known.cash)
  const [nearest] = lines

  if (known.transitAccount !== null) {
    for (const line of lines) {
      const exact = standsOut(line, lines, bookedOn)

      others.push({
        kind: 'account',
        account: known.transitAccount,
        text: inflow ? 'Einzahlung aus der Kasse' : 'Abhebung für die Kasse',
        cashEntryId: line.id,
        reason: `Kassenbuch Nr. ${String(line.number)}, Betrag und Tag passen${exact ? '' : `, ${amongSeveral}`}`,
        exact,
      })
    }
  }

  const words = `${transaction.name ?? ''} ${transaction.purpose}`.toUpperCase()

  for (const rule of known.rules) {
    if ((rule.direction === 'in') === inflow && words.includes(rule.contains.toUpperCase())) {
      // Booked in transit, it settles a line of the cash book as well, and says which.
      const line = rule.account === known.transitAccount ? nearest : undefined
      const exact = line === undefined || standsOut(line, lines, bookedOn)

      others.push({
        kind: 'account',
        account: rule.account,
        text: rule.text,
        ...(line !== undefined && { cashEntryId: line.id }),
        reason: `Regel „${rule.contains}“${
          line === undefined ? '' : `, Kassenbuch Nr. ${String(line.number)}`
        }${exact ? '' : `, ${amongSeveral}`}`,
        exact,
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
  // Only for what stands first, and never for what is certain: whichever way
  // the money goes, and paid or not, a number says whose it is.
  const called = new Set([...whose, ...saidOf])
  const looked = invoices.map((each) => {
    const doubt = !each.spread.exact
      ? null
      : !each.byNumber && (byName.length > 1 || named.size > 1)
        ? 'beides bei mehreren'
        : !claimsOf(transaction, each).every((claim) => isTheirs(claim, claims))
          ? 'aber die Nummer gibt es mehrfach'
          : // Of a reminder, and the bank names an invoice beside it that is paid.
            each.own &&
              each.byNumber &&
              told.size > 0 &&
              // Its fee is of the reminder, whatever invoice stands beside it.
              each.spread.items.some((item) => !item.reminder) &&
              !each.spread.items.some((item) => told.has(item.number))
            ? 'aber die Bank nennt eine andere Rechnung'
            : // A batch has several parts, of which one invoice is not the whole.
              // Nor are some of which it names only the reminder.
              ofSeveral &&
                (each.spread.items.filter((item) => !item.reminder).length < 2 ||
                  (each.byNumber &&
                    !each.spread.items.every((item) => each.numbers.includes(item.number))))
              ? 'aber es ist eine Sammelbuchung'
              : null

    return doubt === null
      ? { ...each, right: each.spread.exact }
      : {
          ...each,
          right: true,
          spread: { ...each.spread, exact: false },
          proposal: {
            ...each.proposal,
            reason: `${each.reason}, ${doubt}, bitte prüfen`,
            exact: false,
          },
        }
  })
  const those = (wanted: (each: Candidate & { readonly right: boolean }) => boolean) =>
    looked.filter(wanted).map(({ proposal }) => proposal)
  const recorded = recordedFor(
    transaction,
    near,
    invoices,
    numbers,
    // Only by what the bank names: a payment may be for more than that.
    (each, meant) =>
      isTheirs(
        { ...claimOf(each, true), numbers: knownBy(each).filter((number) => meant.has(number)) },
        claims,
      ),
    new Set(looked.flatMap(({ partner, spread }) => (spread.exact ? [partner] : []))),
    named,
    whose,
    called,
    told,
    isReminder,
    inflow ? open : [],
    ofSeveral,
  )

  // What the bank names by a number or by its partner, with the amount right,
  // stands before a booking by hand and before cash: beside it, an amount and
  // a day are a guess. Of that, what is booked already stands before an invoice
  // known by the name alone, also where it asks for a look: a click there books
  // nothing twice, and what stands first is what is clicked. An invoice named
  // with another amount goes behind cash, and only before what is doubted.
  const partly = those(({ byNumber, right }) => byNumber && !right)
  // The line of the cash book such a booking by hand settles, for whoever clicks to see,
  // and where several fit, that it is one of them: nobody chooses it here.
  const withLine = (each: BankProposal): BankProposal => {
    if (
      nearest === undefined ||
      each.kind !== 'recorded' ||
      !near.some(({ id, inTransit }) => inTransit === true && each.recorded.ids.includes(id))
    ) {
      return each
    }

    const unsure = each.exact && !standsOut(nearest, lines, bookedOn)
    const reason = each.reason.replace(
      /^Schon gebucht/,
      `$&, erledigt Kassenbuch Nr. ${String(nearest.number)}`,
    )

    return {
      ...each,
      recorded: { ...each.recorded, cashEntryId: nearest.id },
      reason: unsure ? `${reason}, ${amongSeveral}` : reason,
      exact: each.exact && !unsure,
    }
  }
  const isDoubted = recorded.doubted.length > 0

  return [
    ...recorded.certain,
    ...recorded.several,
    ...those(({ spread, byNumber }) => spread.exact && byNumber),
    ...those(({ spread, byNumber, right }) => !spread.exact && byNumber && right),
    ...(isDoubted ? partly : []),
    ...recorded.doubted,
    ...those(({ spread, byNumber }) => spread.exact && !byNumber),
    ...recorded.byHand.map(withLine),
    ...others,
    ...(isDoubted ? [] : partly),
    ...recorded.unsure,
    ...those(({ spread, byNumber }) => !spread.exact && !byNumber),
  ]
}
