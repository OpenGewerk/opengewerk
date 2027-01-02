import { useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'

import { isRefusedForGood } from '../sync/transport.js'

/** A value as text to compare, with the fields of an object in one order whoever wrote them. */
const text = (value: unknown): string =>
  JSON.stringify(value, (_, each: unknown) =>
    typeof each === 'object' && each !== null && !Array.isArray(each)
      ? Object.fromEntries(Object.entries(each).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : each,
  )

/** The draft with the fields it `follows` as they stand now, and the others as they are. */
function followed<Draft extends object>(
  draft: Draft,
  now: Draft,
  follows: (field: keyof Draft) => boolean,
): Draft {
  return Object.fromEntries(
    (Object.keys({ ...now, ...draft }) as (keyof Draft)[]).flatMap((field) => {
      const from = follows(field) ? now : draft

      return field in from ? [[field, from[field]]] : []
    }),
  ) as Draft
}

interface Followed<Draft> {
  readonly draft: Draft
  /** What was read last, and gone through. */
  readonly read: Draft
  /** What the draft goes on from: what was read last, or kept since. */
  readonly base: Draft
  readonly own: boolean
  /** The draft as it was when the save that is on its way was sent. */
  readonly sent: Draft | null
  /** That save is answered, and the form still waits for the record to be read anew. */
  readonly answered: boolean
  /** Something else was read since. It is gone through after the save. */
  readonly waited: boolean
  /**
   * Set back during a save that failed, or sent in one whose answer got lost: not
   * to be told from untouched, and typed all the same.
   */
  readonly back: readonly (keyof Draft)[]
  /**
   * Typed in, and nothing of it read since that says the same; with how often the
   * record had been read by then, which tells it from the same field typed in anew.
   */
  readonly typed: ReadonlyMap<keyof Draft, number>
  /** How often something else was read. */
  readonly reads: number
}

/**
 * The draft of a form over a record that is read again while the form is open:
 * a field nobody touched here shows what stands there by now, and what was
 * typed stays. Has somebody else set just that, the field says nothing of its
 * own any more, and goes on following. `stands` is the draft as the record
 * gives it, and may be a new object each time.
 *
 * `kept` is for the answer to a save: from the draft that was sent to what the
 * server made of it. What was typed on meanwhile stays, also where it is what
 * stood there before the save. To be called from the render the save was sent
 * in.
 *
 * It gives back what to call once the record is read anew after the save. What
 * was read before may be older than the save, and does not take the place of
 * its answer. From that call on what stands is gone through, also where it says
 * the same as before the save, as a colleague may have set the old value again.
 * An answer that goes into the cache itself needs no such call.
 *
 * `sending` is for a form that can be typed in while its save is on the way:
 * what is read meanwhile waits for the answer. What was typed since then stays
 * whatever comes of the save: before the answer nobody can tell a field set
 * back to what stood there from one that was never touched. Once the save is
 * over, what stands is gone through, so its answer has to be in the cache by then.
 *
 * The one before it says whether the form shows what was saved here: from that
 * answer on, until something else is typed or read. Beside a value that somebody
 * else has set since, "saved" would be said of theirs.
 *
 * The last but one is for a save that failed, with the draft that was sent, and like
 * `kept` from the render it was sent in. Without an answer it may have come
 * through all the same: a field that was in it stays as typed until something
 * else is read of it, also where somebody sets it back to what stood there before.
 *
 * And `follow` gives one field up: it shows what stands by the last reading or
 * the last answer to a save, and goes on following, whatever was typed or sent of it before.
 */
export function useFollowingDraft<Draft extends object>(
  stands: Draft,
  sending = false,
): readonly [
  Draft,
  Dispatch<SetStateAction<Draft>>,
  (sent: Draft, saved: Draft) => () => void,
  boolean,
  (error: unknown, sent: Draft) => void,
  (field: keyof Draft) => void,
] {
  const [state, setState] = useState<Followed<Draft>>(() => ({
    draft: stands,
    read: stands,
    base: stands,
    own: false,
    sent: null,
    answered: false,
    waited: false,
    back: [],
    typed: new Map<keyof Draft, number>(),
    reads: 0,
  }))
  const { draft, base, own, sent, answered, waited, back, typed } = state
  const moved = text(state.read) !== text(stands)
  const untouched = (field: keyof Draft) => text(draft[field]) === text(base[field])
  // Once a save is answered, what stood there before it is known: a field that says
  // what was saved is untouched, whatever was typed into it in between.
  const fields = new Set([...back, ...(Object.keys({ ...draft, ...sent }) as (keyof Draft)[])])
  const setBack = [...fields].filter(
    (field) =>
      back.includes(field) ||
      (sent !== null && !answered && untouched(field) && text(draft[field]) !== text(sent[field])),
  )

  if (sending) {
    if (sent === null || (moved && !waited)) {
      setState({ ...state, sent: sent ?? draft, waited: waited || moved })
    }
  } else if (moved || waited) {
    const now = followed(draft, stands, (field) => untouched(field) && !setBack.includes(field))
    const same = (field: keyof Draft) => text(base[field]) === text(stands[field])

    setState({
      draft: now,
      read: stands,
      base: stands,
      own: own && text(base) === text(stands),
      sent: null,
      answered: false,
      waited: false,
      // Where this still says what stood there, the next one may not: the save may
      // have come through all the same.
      back: setBack.filter(same),
      typed: new Map(
        [...typed].filter(([field]) => same(field) || text(now[field]) !== text(stands[field])),
      ),
      reads: state.reads + 1,
    })
  } else if (sent !== null || answered) {
    setState({ ...state, sent: null, answered: false, back: setBack })
  }

  return [
    draft,
    (next) => {
      setState((current) => {
        const now = typeof next === 'function' ? next(current.draft) : next
        const changed = (Object.keys({ ...current.draft, ...now }) as (keyof Draft)[]).filter(
          (field) => text(current.draft[field]) !== text(now[field]),
        )

        return {
          ...current,
          draft: now,
          typed: new Map([
            ...changed.map((field) => [field, current.reads] as const),
            ...current.typed,
          ]),
        }
      })
    },
    (sentDraft, saved) => {
      setState((current) => ({
        ...current,
        draft: followed(current.draft, saved, (field) => {
          const shown = text(current.draft[field])

          return (
            shown === text(sentDraft[field]) ||
            // Followed something read since it was sent, and not typed.
            (shown === text(current.base[field]) && shown !== text(base[field]))
          )
        }),
        base: saved,
        own: true,
        sent: null,
        answered: true,
        back: [],
      }))

      return () => {
        setState((current) => ({ ...current, read: saved }))
      }
    },
    own && text(draft) === text(base),
    (error, sentDraft) => {
      if (isRefusedForGood(error)) {
        return
      }

      setState((current) => {
        // Not what was read as sent since then: that is known to have come through,
        // also where the field was typed in again after it.
        const unsure = [...current.typed]
          .filter(
            ([field, since]) =>
              typed.get(field) === since && text(sentDraft[field]) !== text(base[field]),
          )
          .map(([field]) => field)

        return { ...current, back: [...new Set([...current.back, ...unsure])] }
      })
    },
    (field) => {
      setState((current) => ({
        ...current,
        draft: { ...current.draft, [field]: current.base[field] },
        sent: current.sent && { ...current.sent, [field]: current.base[field] },
        back: current.back.filter((each) => each !== field),
        typed: new Map([...current.typed].filter(([each]) => each !== field)),
      }))
    },
  ]
}
