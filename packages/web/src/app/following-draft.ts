import { useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'

const text = (value: unknown): string => JSON.stringify(value)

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
    const follows = (field: keyof Draft) => text(draft[field]) === text(base[field])

    setBase(stands)
    setDraft(
      Object.fromEntries(
        (Object.keys(stands) as (keyof Draft)[]).map((field) => [
          field,
          (follows(field) ? stands : draft)[field],
        ]),
      ) as Draft,
    )
  }

  return [draft, setDraft]
}
