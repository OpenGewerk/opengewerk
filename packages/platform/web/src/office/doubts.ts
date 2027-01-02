import { useState } from 'react'

interface Known<Name extends string> {
  /** What was read of each field since the form is open, each value as it came. */
  readonly reads: ReadonlyMap<Name, readonly string[]>
  /** The fields in doubt, with what was asked for. */
  readonly doubts: ReadonlyMap<Name, string>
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
  const names = Object.keys(stands) as Name[]
  const [known, setKnown] = useState<Known<Name>>(() => ({
    reads: new Map(names.map((name) => [name, [stands[name]]])),
    doubts: new Map(),
  }))
  const readsOf = (name: Name) => known.reads.get(name) ?? []
  const changed = names.filter((name) => readsOf(name).at(-1) !== stands[name])

  if (changed.length > 0) {
    setKnown({
      reads: new Map([
        ...known.reads,
        ...changed.map((name) => [name, [...readsOf(name), stands[name]]] as const),
      ]),
      doubts: new Map(
        [...known.doubts].filter(
          ([name, asked]) => !changed.includes(name) || stands[name] !== asked,
        ),
      ),
    })
  }

  return {
    has: (name: Name) => known.doubts.has(name),
    /**
     * To be called from the render the save was sent in, with what it asked for. What was
     * read since then may have said already that it came through, whatever was read after.
     */
    add: (asked: Partial<Readonly<Record<Name, string>>>) => {
      const fields = Object.entries(asked) as [Name, string][]

      setKnown((now) => {
        const doubts = new Map(now.doubts)

        for (const [name, value] of fields) {
          if ((now.reads.get(name) ?? []).slice(readsOf(name).length).includes(value)) {
            doubts.delete(name)
          } else {
            doubts.set(name, value)
          }
        }

        return { ...now, doubts }
      })
    },
    /** With `value` only where that was asked for: the doubt about another one stays. */
    settle: (settled: readonly string[], value?: string) => {
      setKnown((now) => ({
        ...now,
        doubts: new Map(
          [...now.doubts].filter(
            ([name, asked]) => !settled.includes(name) || (value !== undefined && asked !== value),
          ),
        ),
      }))
    },
  }
}
