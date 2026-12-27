import { useState } from 'react'

/**
 * What a form said last, of what stood there then: "saved", or how a check
 * went. `stands` tells one state from another. Where somebody else changes it
 * later, the word goes: beside their values it would be said of those.
 *
 * A save changes the state itself. So `say` takes that its own change is still
 * to be read, and `settled` that it is, also where it changed nothing.
 */
export function useSaidOf<Said>(
  stands: string,
): readonly [
  said: Said | null,
  say: (said: Said | null, changes?: boolean) => void,
  settled: () => void,
] {
  const [last, setLast] = useState<{
    readonly said: Said
    readonly of: string
    readonly changes: boolean
  } | null>(null)

  if (last !== null && last.of !== stands) {
    setLast(last.changes ? { ...last, of: stands, changes: false } : null)
  }

  return [
    last?.said ?? null,
    (said, changes = false) => {
      setLast(said === null ? null : { said, of: stands, changes })
    },
    () => {
      setLast((current) => current && { ...current, changes: false })
    },
  ]
}
