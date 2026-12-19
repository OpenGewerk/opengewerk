import { accountTurn, RequestRefused, stillTurn } from '@opengewerk/platform-web/sync'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { uuidv7 } from 'uuidv7'

/** What a form sent to write money: with a key, under which the server writes it once (#327). */
interface Keyed {
  readonly key: string
}

/** What is known of a booking besides its body, so that it goes on without the form that sent it. */
export interface Booking {
  /**
   * The kind of booking, its amount and its day, and the invoice or customer
   * it goes to, as the end of a sentence. Put together when it is sent: later
   * the invoice may be settled and in no list any more.
   */
  readonly summary: string
  /** Sends exactly the same once more. */
  readonly post: () => Promise<unknown>
  /** Reads afresh what the booking changes. */
  readonly changed: () => void
}

interface Sent extends Booking {
  readonly body: Keyed
  /** The account it was sent for; the next one on this page sees none of it. */
  readonly turn: number
  /** How many tries of it are on their way: one of a form left, one of the next. */
  readonly running: number
  /** Whether the last try to end got no answer. */
  readonly lost: boolean
  /** Whether any try ended without an answer, also while another is on its way. */
  readonly unanswered: boolean
}

/**
 * The requests no answer came for yet, by what they were for: on their way, or
 * lost. Kept past the form that sent them, since it can be left while a
 * request still runs, and entered anew the same money would be written twice.
 * In the memory of the page and nowhere else.
 */
let sent: ReadonlyMap<string, Sent> = new Map()

/**
 * What the server said no to while no form was open to say so: a booking sent
 * again from the list, or one whose form was left before the answer. Kept by
 * the key of the booking until somebody has read it.
 */
let refusals: readonly (Refusal & { readonly turn: number })[] = []
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function put(what: string, entry: Sent | null): void {
  const next = new Map(sent)

  if (entry === null) {
    next.delete(what)
  } else {
    next.set(what, entry)
  }

  sent = next
  told()
}

function told(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Keeps the no to a booking for the list, unless another account has the page by now. */
function refuse(entry: Sent, error: unknown): void {
  if (stillTurn(entry.turn)) {
    refusals = [
      ...refusals,
      {
        key: entry.body.key,
        summary: entry.summary,
        reason: problemOf(error),
        turn: entry.turn,
      },
    ]
    told()
  }
}

/** The request kept, if it is this one: a late answer speaks of no other. */
function kept(what: string, body: Keyed): Sent | null {
  const found = sent.get(what)

  return found !== undefined && found.body.key === body.key ? found : null
}

function begin(what: string, body: Keyed, booking: Booking): void {
  const before = kept(what, body)

  put(what, {
    body,
    ...booking,
    // In the words of the first time: by now its invoice may be in no list.
    summary: before?.summary ?? booking.summary,
    turn: accountTurn(),
    running: (before?.running ?? 0) + 1,
    lost: false,
    unanswered: before?.unanswered ?? false,
  })
}

/**
 * What a try that ended without being written leaves behind. Answers whether
 * it was still open: settled meanwhile by another try, or set aside, there is
 * nothing left to tell anybody.
 */
function end(what: string, body: Keyed, error: unknown): boolean {
  const found = kept(what, body)

  if (found === null) {
    return false
  }

  const running = found.running - 1

  if (!answeredNo(error)) {
    put(what, { ...found, running, lost: true, unanswered: true })
  } else {
    // A no to one try settles it only where no other is on its way, or lost.
    put(what, running > 0 || found.lost ? { ...found, running } : null)
  }

  return true
}

/**
 * One form's write of money. It draws a key of its own, and where a form
 * before it sent something for the same that nobody answered, it says what
 * that was (`earlier`) and asks, rather than taking the key over unseen: sent
 * again it is the same booking, and a second one with the same amount is
 * another.
 */
export function useMoneyRequest<Body extends Keyed>(
  what: string,
): {
  readonly key: string
  readonly earlier: Earlier<Body> | null
  /** Before it goes out, so that a form left while it runs leaves it behind. */
  readonly sending: (body: Body, booking: Booking) => void
  /** The server wrote it, with whichever try: it is settled. */
  readonly written: (body: Body) => void
  /**
   * A try ended with a no, or without an answer. False where nothing was open
   * any more: then the form has nothing to say about it.
   */
  readonly failed: (body: Body, error: unknown) => boolean
  /** Somebody looked and begins another booking. */
  readonly forget: () => void
} {
  const [key, setKey] = useState(uuidv7)
  const entry = useSyncExternalStore(subscribe, () => sent.get(what))
  // Left before its answer, a form says nothing any more.
  const left = useRef(false)

  useEffect(() => {
    left.current = false

    return () => {
      left.current = true
    }
  }, [])

  const renew = (body: Body) => {
    setKey((before) => (before === body.key ? uuidv7() : before))
  }

  return {
    key,
    earlier:
      entry !== undefined && entry.body.key !== key && stillTurn(entry.turn)
        ? { body: entry.body as Body, booking: entry, running: entry.running > 0 }
        : null,
    sending: (body, booking) => {
      begin(what, body, booking)
    },
    written: (body) => {
      if (kept(what, body) !== null) {
        put(what, null)
      }

      renew(body)
    },
    failed: (body, error) => {
      const before = kept(what, body)
      const wasOpen = end(what, body, error)

      if (before !== null && left.current && kept(what, body) === null) {
        refuse(before, error)
      }

      if (!wasOpen || answeredNo(error)) {
        renew(body)
      }

      return wasOpen
    },
    forget: () => {
      put(what, null)
    },
  }
}

/** A request of a form before this one. */
export interface Earlier<Body> {
  readonly body: Body
  readonly booking: Booking
  /** Whether a try of it is still on its way. */
  readonly running: boolean
}

/** A booking the server refused, with its reason. */
export interface Refusal {
  readonly key: string
  readonly summary: string
  readonly reason: string
}

/** A booking a try of which ended without an answer, for a list of its own. */
export interface Unanswered {
  readonly what: string
  readonly key: string
  readonly summary: string
  readonly running: boolean
}

/**
 * Every booking whose answer was lost, whatever form it came from. The line
 * somebody would open that form at may be gone with the booking: a credit
 * used up, a claim covered.
 */
export function useUnanswered(): readonly Unanswered[] {
  const all = useSyncExternalStore(subscribe, () => sent)

  return [...all].flatMap(([what, entry]) =>
    entry.unanswered && stillTurn(entry.turn)
      ? [{ what, key: entry.body.key, summary: entry.summary, running: entry.running > 0 }]
      : [],
  )
}

/** The ones that were refused while no form was open to say so: nothing of them is booked. */
export function useRefusals(): readonly Refusal[] {
  return useSyncExternalStore(subscribe, () => refusals).filter((each) => stillTurn(each.turn))
}

/** Somebody read that a booking was refused. */
export function readRefusal(key: string): void {
  refusals = refusals.filter((each) => each.key !== key)
  told()
}

/**
 * Sends one of them again, exactly as it was. Answers what to say at its line
 * while it stays open, or null once it is settled: booked, or refused, which
 * `useRefusals` then says.
 */
export async function sendAgain(what: string): Promise<string | null> {
  const entry = sent.get(what)

  if (entry === undefined || !stillTurn(entry.turn)) {
    return null
  }

  begin(what, entry.body, entry)

  try {
    await entry.post()
  } catch (error) {
    if (!end(what, entry.body, error)) {
      return null
    }

    if (!answeredNo(error) || kept(what, entry.body) !== null) {
      return sentenceFor(error)
    }

    refuse(entry, error)
    // Refused, the items are not as the page shows them.
    entry.changed()

    return null
  }

  if (kept(what, entry.body) !== null) {
    put(what, null)
  }

  entry.changed()

  return null
}

/** Somebody looked what became of it. */
export function setAside(what: string): void {
  put(what, null)
}

/**
 * Whether the server answered no, so that nothing was written. Anything else,
 * no connection or an error on the way, leaves open whether it was: then the
 * form sends exactly the same again, with its key (#327).
 */
export function answeredNo(error: unknown): boolean {
  // The answers the server gives once it looked at the request: refused as
  // it stands (400, 422) or for something not there (404). Not signed in,
  // not allowed, another account or too many requests say nothing about
  // whether the request before this one arrived.
  return error instanceof RequestRefused && [400, 404, 422].includes(error.status)
}

export const lostAnswer =
  'Ob die Anfrage angekommen ist, ist offen. „Noch einmal senden“ schickt genau dieselbe noch einmal; doppelt gebucht wird dabei nichts.'

/** What a form says when it cannot tell whether its request arrived. */
export function unclearSentence(error: unknown): string {
  return error instanceof RequestRefused && error.message !== ''
    ? `${error.message} ${lostAnswer}`
    : lostAnswer
}

/** What went wrong, in a sentence somebody can act on. */
export function problemOf(error: unknown): string {
  return error instanceof RequestRefused || error instanceof Error
    ? error.message
    : 'Das hat nicht geklappt.'
}

/** What to say about a try that failed: the no of the server, or that it is open. */
export const sentenceFor = (error: unknown): string =>
  answeredNo(error) ? problemOf(error) : unclearSentence(error)

/** Every request is forgotten: between two tests, which share this module as two pages never do. */
export function clearMoneyRequests(): void {
  sent = new Map()
  refusals = []
}
