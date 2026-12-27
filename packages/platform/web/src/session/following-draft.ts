import { useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'

/** A value as text to compare, with the fields of an object in one order whoever wrote them. */
const text = (value: unknown): string =>
  JSON.stringify(value, (_, each: unknown) =>
    typeof each === 'object' && each !== null && !Array.isArray(each)
      ? Object.fromEntries(Object.entries(each).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : each,
  )

/** The draft with every field that is still as it was `before` as it stands now. */
function followed<Draft extends object>(draft: Draft, before: Draft, now: Draft): Draft {
  return Object.fromEntries(
    (Object.keys({ ...now, ...draft }) as (keyof Draft)[]).flatMap((field) => {
      const from = text(draft[field]) === text(before[field]) ? now : draft

      return field in from ? [[field, from[field]]] : []
    }),
  ) as Draft
}

/**
 * The draft of a form over a record that is read again while the form is open:
 * a field nobody touched here shows what stands there by now, and what was
 * typed stays. Has somebody else set just that, the field says nothing of its
 * own any more, and goes on following. `stands` is the draft as the record gives it, and may be a new
 * object each time.
 *
 * `kept` is for the answer to a save: from the draft that was sent to what the
 * server made of it. What was typed on meanwhile stays, also where it is what
 * stood there before the save. To be called from the render the save was sent
 * in: a record read since then, before or after the save, is gone through once
 * more, or the form would go on from the answer and miss what it says.
 *
 * It gives back what to call once the record is read anew after the save. A
 * record that says the same as before the save looks as if nobody had read it
 * since; from that call on it stands, also where a colleague set the old value
 * again. An answer that goes into the cache itself needs no such call.
 *
 * `sending` is for a form that can be typed in while its save is on the way:
 * what is read meanwhile waits for the answer. Before that nobody can tell a
 * field set back to what stood there from one that was never touched.
 *
 * The last says whether the form shows what was saved here: from that answer
 * on, until something else is typed or read. Beside a value that somebody
 * else has set since, "saved" would be said of theirs.
 */
export function useFollowingDraft<Draft extends object>(
  stands: Draft,
  sending = false,
): readonly [
  Draft,
  Dispatch<SetStateAction<Draft>>,
  (sent: Draft, saved: Draft) => () => void,
  boolean,
] {
  const [draft, setDraft] = useState(stands)
  const [read, setRead] = useState(stands)
  // What the draft goes on from: what was read last, or kept since.
  const [base, setBase] = useState(stands)
  const [own, setOwn] = useState(false)
  // Something else was read while the save was on its way. It is gone through
  // after that, also where what stands by then is what stood there before.
  const [waited, setWaited] = useState(false)

  if (sending && !waited && text(read) !== text(stands)) {
    setWaited(true)
  }

  if (!sending && (waited || text(read) !== text(stands))) {
    setWaited(false)
    setRead(stands)
    setBase(stands)
    setOwn(own && text(base) === text(stands))
    setDraft(followed(draft, base, stands))
  }

  return [
    draft,
    setDraft,
    (sent, saved) => {
      setRead((current) => (text(current) === text(stands) ? current : saved))
      setBase(saved)
      setOwn(true)
      setDraft((current) => followed(current, sent, saved))

      return () => {
        setRead(saved)
      }
    },
    own && text(draft) === text(base),
  ]
}
