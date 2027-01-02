import { useState } from 'react'

interface Doubt {
  readonly asked: string
  readonly over: string
}

/**
 * The fields a form asked to change without getting an answer: the change may
 * have come through, and a field set back to what is shown would then look as
 * if nothing had changed (opengewerk#1522). A field in doubt goes out again.
 *
 * `stands` is what was read last of each field. Once that changes to what was
 * asked for, the change did come through, and the doubt is over: somebody else
 * may set the field from then on, and no save from here takes it back.
 */
export function useDoubts<Name extends string>(stands: Readonly<Record<Name, string>>) {
  const [doubts, setDoubts] = useState<ReadonlyMap<Name, Doubt>>(new Map<Name, Doubt>())

  if ([...doubts].some(([name, { over }]) => stands[name] !== over)) {
    setDoubts(
      new Map(
        [...doubts]
          .filter(([name, { asked, over }]) => stands[name] === over || stands[name] !== asked)
          .map(([name, { asked }]) => [name, { asked, over: stands[name] }]),
      ),
    )
  }

  return {
    has: (name: Name) => doubts.has(name),
    /** To be called from the render the save was sent in, with what it asked for. */
    add: (asked: Partial<Readonly<Record<Name, string>>>) => {
      const added = (Object.entries(asked) as [Name, string][]).map(
        ([name, value]) => [name, { asked: value, over: stands[name] }] as const,
      )

      setDoubts((before) => new Map([...before, ...added]))
    },
    settle: (names: readonly string[]) => {
      setDoubts((before) => new Map([...before].filter(([name]) => !names.includes(name))))
    },
  }
}
