import { useState } from 'react'

/**
 * What a word is said of:
 *
 * - `now`: of what stands when it is shown, as that a save was refused.
 * - `change`: the same, and what it says changed that, which is still to be read.
 * - `sent`: of what stood when it was asked, as how a check went. Is something
 *   else there by the time of the answer, it is not said at all.
 */
export type SaidOf = 'now' | 'change' | 'sent'

/**
 * What a form said last: "saved", or how a check went. `stands` tells one state
 * from another. Where somebody else changes it later, the word goes: beside
 * their values it would be said of those.
 *
 * `settled` says that one's own change is read, also where it changed nothing.
 * Where what is read is not `own`, as somebody else has saved since, the word
 * goes. How often that was is part of the key of a form that begins with what
 * stands: it is drawn anew then, also where somebody else has set back what
 * stood there before, which looks as if nothing had been read.
 */
export function useSaidOf<Said>(
  stands: string,
): readonly [
  said: Said | null,
  say: (said: Said | null, of?: SaidOf) => void,
  settled: (own?: boolean) => void,
  rounds: number,
] {
  const [rounds, setRounds] = useState(0)
  const [last, setLast] = useState<{
    readonly said: Said
    /** What stood there; null until it is drawn, for whatever stands then. */
    readonly of: string | null
    /** What stood there when it was said. */
    readonly by: string
    readonly change: 'none' | 'awaited' | 'read'
  } | null>(null)

  if (last !== null) {
    if (last.of === null) {
      setLast({ ...last, of: stands })
    } else if (last.change === 'read') {
      setLast({ ...last, of: stands, change: 'none' })
    } else if (last.of !== stands) {
      setLast(last.change === 'awaited' ? { ...last, of: stands, change: 'none' } : null)
    }
  }

  return [
    last?.said ?? null,
    (said, of = 'now') => {
      setLast((current) => {
        if (said === null) {
          return null
        }

        // Too late: something is said by now of what has come since.
        if (of === 'sent' && current !== null && (current.of ?? current.by) !== stands) {
          return current
        }

        return {
          said,
          of: of === 'sent' ? stands : null,
          by: stands,
          change: of === 'change' ? 'awaited' : 'none',
        }
      })
    },
    (own = true) => {
      setRounds((before) => before + 1)
      setLast((current) =>
        !own ? null : current?.change === 'awaited' ? { ...current, change: 'read' } : current,
      )
    },
    rounds,
  ]
}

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
