import { useRef } from 'react'

import { isRefusedForGood } from '../sync/transport.js'
import { changedSince } from './from-before.js'

/** What goes out of a form, and what is known of it once that failed. */
interface Changes<Fields extends object> {
  /** What of the fields has to go out, nothing where the server has all of it. */
  readonly of: (fields: Fields) => Partial<Fields> | null
  /** That a save failed: without an answer it may have come through all the same. */
  readonly failed: (error: unknown, sent: Partial<Fields> | null) => void
}

/**
 * What has to go out of a form that sends only what is another than `before`,
 * as it stood when the form opened.
 *
 * A save whose answer got lost says nothing of what the server has now. A field
 * that was in it goes out again, also where it was set back to what stood
 * before: left out, the server would keep what nobody wants any more.
 */
export function useChanges<Fields extends object>(before: object): Changes<Fields> {
  const unsure = useRef(new Set<string>())

  return {
    of: (fields) => {
      const changed = changedSince(before, fields)
      const again = Object.entries(fields).filter(([field]) => unsure.current.has(field))

      return changed === null && again.length === 0
        ? null
        : ({ ...changed, ...Object.fromEntries(again) } as Partial<Fields>)
    },
    failed: (error, sent) => {
      if (sent !== null && !isRefusedForGood(error)) {
        Object.keys(sent).forEach((field) => unsure.current.add(field))
      }
    },
  }
}
