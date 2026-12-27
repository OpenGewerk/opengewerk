import { useState } from 'react'

/**
 * What a form shows, standing still while `saving`. A form that is drawn anew
 * for whatever is read would otherwise be another one in the middle of its own
 * save: open again before the answer is there, and without what was typed.
 * What was read meanwhile stands there as soon as the save is done.
 *
 * The form has to be held for as long as `saving` says so, and not by what it
 * knows of its own save: whoever leaves the page and comes back meets another
 * form, which knows of none, over a state that is not the last one read.
 *
 * `now` has to be the same object as long as it says the same, as what comes
 * from the cache is. `rounds`, as `useSaidOf` counts them, stands still with it.
 */
export function useStill<Read>(
  now: Read,
  saving: boolean,
  rounds: number,
): readonly [Read, number] {
  const [shown, setShown] = useState<readonly [Read, number]>([now, rounds])

  if (!saving && (shown[0] !== now || shown[1] !== rounds)) {
    setShown([now, rounds])
  }

  return shown
}
