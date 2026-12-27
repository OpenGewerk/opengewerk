import { useState } from 'react'

/**
 * What a form shows, standing still while `saving`. A form that is drawn anew
 * for whatever is read would otherwise be another one in the middle of its own
 * save: open again before the answer is there, and without what was typed.
 * What was read meanwhile stands there as soon as the save is done.
 *
 * `now` has to be the same object as long as it says the same, as what comes
 * from the cache is.
 */
export function useStill<Read>(now: Read, saving: boolean): Read {
  const [shown, setShown] = useState(now)

  if (!saving && shown !== now) {
    setShown(now)
  }

  return shown
}
