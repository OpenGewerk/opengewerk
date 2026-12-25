import { useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'

const text = (value: unknown): string => JSON.stringify(value)

/** The draft with every field that is still as it was `before` as it stands now. */
export function followed<Draft extends object>(draft: Draft, before: Draft, now: Draft): Draft {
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
 */
export function useFollowingDraft<Draft extends object>(
  stands: Draft,
): readonly [Draft, Dispatch<SetStateAction<Draft>>] {
  const [draft, setDraft] = useState(stands)
  const [base, setBase] = useState(stands)

  if (text(base) !== text(stands)) {
    setBase(stands)
    setDraft(followed(draft, base, stands))
  }

  return [draft, setDraft]
}
