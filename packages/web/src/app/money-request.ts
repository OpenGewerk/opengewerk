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
  /** What it is for, by which the next form for the same finds it. */
  readonly what: string
  /**
   * Whether somebody began another booking for the same while it was still on
   * its way: no form asks about it any more, and its answer goes to the list.
   */
  readonly aside: boolean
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
 * The requests no answer came for yet, by their keys: on their way, or lost.
 * Two of them may be for the same thing. Kept past the form that sent them,
 * since it can be left while a request still runs, and entered anew the same
 * money would be written twice. In the memory of the page and nowhere else.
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

function put(key: string, entry: Sent | null): void {
  const next = new Map(sent)

  if (entry === null) {
    next.delete(key)
  } else {
    next.set(key, entry)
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

/** The request of a form before this one that a form for the same asks about. */
function earlierFor(what: string, key: string): Sent | undefined {
  return [...sent.values()].find(
    (entry) =>
      entry.what === what && entry.body.key !== key && !entry.aside && stillTurn(entry.turn),
  )
}

function begin(what: string, body: Keyed, booking: Booking): void {
  const before = sent.get(body.key)

  put(body.key, {
    body,
    what,
    aside: before?.aside ?? false,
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
function end({ key }: Keyed, error: unknown): boolean {
  const found = sent.get(key)

  if (found === undefined) {
    return false
  }

  const running = found.running - 1

  if (!answeredNo(error)) {
    put(key, { ...found, running, lost: true, unanswered: true })
  } else {
    // A no to one try settles it only where no other is on its way, or lost.
    put(key, running > 0 || found.lost ? { ...found, running } : null)
  }

  return true
}

/**
 * One form's write of money. It draws a key of its own, and where a form
 * before it sent something for the same that nobody answered, it says what
 * that was (`earlier`) and asks, rather than taking the key over unseen: sent
 * again it is the same booking, and a second one with the same amount is
 * another.
 *
 * `onSettled` is told when the booking this form shows, its own or the one
 * before it asks about, got its answer somewhere else: from the list under the
 * open items, or from a try of the form before. Then it has nothing left to
 * send, and somebody who still saw it would book the same once more.
 */
export function useMoneyRequest<Body extends Keyed>(
  what: string,
  onSettled: () => void,
): {
  readonly key: string
  readonly earlier: Earlier<Body> | null
  /** Before it goes out, so that a form left while it runs leaves it behind. */
  readonly sending: (body: Body, booking: Booking) => void
  /**
   * The server wrote it, with whichever try: it is settled. Answers whether
   * the form has to close, or to empty, for it. Not where it was left before,
   * or told by `onSettled`: by now there may be another one open, or the next
   * booking typed in.
   */
  readonly written: (body: Body) => boolean
  /**
   * A try ended with a no, or without an answer. False where nothing was open
   * any more: then the form has nothing to say about it.
   */
  readonly failed: (body: Body, error: unknown) => boolean
  /** Somebody looked what became of the earlier one and begins another booking. */
  readonly forget: () => void
} {
  const [key, setKey] = useState(uuidv7)
  const entry = useSyncExternalStore(subscribe, () => earlierFor(what, key))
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

  // While the form itself says what came of it, it needs no telling.
  const answering = useRef(false)
  const settled = useRef(onSettled)

  useEffect(() => {
    settled.current = onSettled
  })

  // What was settled elsewhere: an answer that still comes says nothing here.
  const elsewhere = useRef(new Set<string>())

  useEffect(() => {
    const shown = () => (sent.has(key) ? key : (earlierFor(what, key)?.body.key ?? null))
    let watched = shown()

    return subscribe(() => {
      const gone = watched !== null && !sent.has(watched) ? watched : null

      watched = shown()

      // With another one before it to ask about, the form goes on with that.
      if (gone !== null && !answering.current && (gone === key || watched === null)) {
        elsewhere.current.add(gone)
        setKey((before) => (before === gone ? uuidv7() : before))
        settled.current()
      }
    })
  }, [key, what])

  function itself<Result>(answer: () => Result): Result {
    answering.current = true

    try {
      return answer()
    } finally {
      answering.current = false
    }
  }

  return {
    key,
    earlier:
      entry === undefined
        ? null
        : { body: entry.body as Body, booking: entry, running: entry.running > 0 },
    sending: (body, booking) => {
      begin(what, body, booking)
    },
    written: (body) => {
      itself(() => {
        put(body.key, null)
      })
      renew(body)

      return !left.current && !elsewhere.current.has(body.key)
    },
    failed: (body, error) => {
      const before = sent.get(body.key)
      const wasOpen = itself(() => end(body, error))

      if (before !== undefined && left.current && !sent.has(body.key)) {
        refuse(before, error)
      }

      if (!wasOpen || answeredNo(error)) {
        renew(body)
      }

      return wasOpen
    },
    forget: () => {
      const before = earlierFor(what, key)

      if (before !== undefined) {
        itself(() => {
          // On its way it may still be refused, or lost: its answer is waited for.
          put(before.body.key, before.running > 0 ? { ...before, aside: true } : null)
        })
      }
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

  return [...all].flatMap(([key, entry]) =>
    entry.unanswered && stillTurn(entry.turn)
      ? [{ key, summary: entry.summary, running: entry.running > 0 }]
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
export async function sendAgain(key: string): Promise<string | null> {
  const entry = sent.get(key)

  if (entry === undefined || !stillTurn(entry.turn)) {
    return null
  }

  begin(entry.what, entry.body, entry)

  try {
    await entry.post()
  } catch (error) {
    if (!end(entry.body, error)) {
      return null
    }

    if (!answeredNo(error) || sent.has(key)) {
      return sentenceFor(error)
    }

    refuse(entry, error)
    // Refused, the items are not as the page shows them.
    entry.changed()

    return null
  }

  put(key, null)
  entry.changed()

  return null
}

/** Somebody looked what became of it. */
export function setAside(key: string): void {
  put(key, null)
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
