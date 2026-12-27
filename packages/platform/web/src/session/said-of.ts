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
 */
export function useSaidOf<Said>(
  stands: string,
): readonly [
  said: Said | null,
  say: (said: Said | null, of?: SaidOf) => void,
  settled: () => void,
] {
  const [last, setLast] = useState<{
    readonly said: Said
    /** What stood there; null until it is drawn, for whatever stands then. */
    readonly of: string | null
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
      setLast(
        said === null
          ? null
          : {
              said,
              of: of === 'sent' ? stands : null,
              change: of === 'change' ? 'awaited' : 'none',
            },
      )
    },
    () => {
      setLast((current) =>
        current?.change === 'awaited' ? { ...current, change: 'read' } : current,
      )
    },
  ]
}
