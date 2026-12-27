import { useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'

const text = (value: unknown): string => JSON.stringify(value)

/** The draft with every field that is still as it was `before` as it stands now. */
function followed<Draft extends object>(draft: Draft, before: Draft, now: Draft): Draft {
  return Object.fromEntries(
    (Object.keys(now) as (keyof Draft)[]).map((field) => [
      field,
      (text(draft[field]) === text(before[field]) ? now : draft)[field],
    ]),
  ) as Draft
}

/**
 * The draft of a form over a record that is read again while the form is open:
 * a field nobody touched here shows what stands there by now, and what was
 * typed stays. `stands` is the draft as the record gives it, and may be a new
 * object each time.
 *
 * `kept` is for the answer to a save: from the draft that was sent to what the
 * server made of it. What was typed on meanwhile stays, also where it is what
 * stood there before the save. To be called from the render the save was sent
 * in: a record read since then, before or after the save, is gone through once
 * more, or the form would go on from the answer and miss what it says.
 */
export function useFollowingDraft<Draft extends object>(
  stands: Draft,
): readonly [Draft, Dispatch<SetStateAction<Draft>>, (sent: Draft, saved: Draft) => void] {
  const [draft, setDraft] = useState(stands)
  const [read, setRead] = useState(stands)
  // What the draft goes on from: what was read last, or kept since.
  const [base, setBase] = useState(stands)

  if (text(read) !== text(stands)) {
    setRead(stands)
    setBase(stands)
    setDraft(followed(draft, base, stands))
  }

  return [
    draft,
    setDraft,
    (sent, saved) => {
      setRead((current) => (text(current) === text(stands) ? current : saved))
      setBase(saved)
      setDraft((current) => followed(current, sent, saved))
    },
  ]
}
